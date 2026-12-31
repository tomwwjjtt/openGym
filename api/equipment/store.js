/* Server-wide equipment library store: 126 built-in items + admin-managed custom items.
 * Custom records persist atomically in DATA_DIR/equipment.json (with .bak fallback),
 * and uploaded images live in DATA_DIR/equipment-media/. Built-in SVGs are packaged in
 * api/equipment/assets/ so the API image carries everything it serves. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWrite } from '../durable.js';

export const EQUIPMENT_CATEGORIES = ['core', 'machine', 'accessory', 'attachment', 'specialty', 'extension', 'other'];
export const EQUIPMENT_BODY_PARTS = [
  'chest', 'back', 'shoulders', 'upper arms', 'lower arms',
  'waist', 'upper legs', 'lower legs', 'neck', 'full body', 'cardio',
];
export const EQ_ID_RE = /^eq_[0-9a-f]{16}$/;
export const ANY_EQ_ID_RE = /^(?:bi_[a-z0-9-]+|eq_[0-9a-f]{16})$/;
export const MEDIA_FILE_RE = /^[a-z0-9][a-z0-9._-]{0,80}\.(svg|png|jpg|webp)$/;

const MAX_CUSTOM_ITEMS = 500;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_ALIASES = 10;
const MAX_ALIAS_LEN = 40;
const MAX_EXERCISE_IDS = 500;
const MAX_EXERCISE_ID_LEN = 64;
const EX_ID_RE = /^[A-Za-z0-9_-]+$/;
const MAX_NAME_LEN = 80;
const MAX_DESC_LEN = 500;

const EXT_OF_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};
const MIME_OF_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUILTIN_FILE = path.join(HERE, 'builtin.json');
const BUILTIN_ASSETS = path.join(HERE, 'assets');

export class EquipmentError extends Error {
  constructor(status, code, message, extra = null) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const normalizeEqName = s => String(s || '').trim().toLowerCase().replace(/[\s_-]+/g, '');

function cleanStr(v, maxLen) {
  if (v == null) return '';
  if (typeof v !== 'string') throw new EquipmentError(400, 'invalid-input', 'expected text field');
  return v.trim().slice(0, maxLen);
}

function cleanAliases(raw) {
  if (raw == null || raw === '') return [];
  const parts = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,，、;\n]/) : null;
  if (!parts) throw new EquipmentError(400, 'invalid-aliases', 'aliases must be text or a list');
  const out = [];
  const seen = new Set();
  for (const p of parts) {
    if (typeof p !== 'string') continue;
    const s = p.trim().slice(0, MAX_ALIAS_LEN);
    if (!s) continue;
    const k = s.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
    if (out.length >= MAX_ALIASES) break;
  }
  return out;
}

function cleanBodyParts(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new EquipmentError(400, 'invalid-body-parts', 'bodyParts must be a list');
  const set = new Set();
  for (const v of raw) {
    if (typeof v !== 'string') throw new EquipmentError(400, 'invalid-body-parts', 'unknown body part');
    const s = v.trim().toLowerCase();
    if (!EQUIPMENT_BODY_PARTS.includes(s)) {
      throw new EquipmentError(400, 'invalid-body-parts', 'unknown body part');
    }
    set.add(s);
  }
  return EQUIPMENT_BODY_PARTS.filter(b => set.has(b));
}

function cleanExerciseIds(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new EquipmentError(400, 'invalid-exercise-ids', 'exerciseIds must be a list');
  const out = [];
  const seen = new Set();
  for (const v of raw) {
    if (typeof v !== 'string') continue;
    const s = v.trim();
    if (!s || s.length > MAX_EXERCISE_ID_LEN || !EX_ID_RE.test(s) || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= MAX_EXERCISE_IDS) break;
  }
  return out;
}

export function isValidPng(buf) {
  return buf.length >= 8
    && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
}

export function isValidJpeg(buf) {
  return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

export function isValidWebp(buf) {
  return buf.length >= 12
    && buf.toString('ascii', 0, 4) === 'RIFF'
    && buf.toString('ascii', 8, 12) === 'WEBP';
}

function isSafeSvg(buf) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return false;
  }
  if (!/<svg[\s>]/i.test(text)) return false;
  // Reject executable markup, entity expansion, inline event handlers, and external fetches.
  const forbidden = [
    /<\s*(script|foreignObject|iframe|object|embed|audio|video|link|meta)\b/i,
    /<!\s*(ENTITY|DOCTYPE)/i,
    /\bon[a-z]+\s*=/i,
    /\b(javascript|vbscript)\s*:/i,
    /data\s*:\s*text\/html/i,
    /(?:\b(?:xlink:)?href\s*=\s*["']?\s*(?:https?:|\/\/))/i,
    /url\s*\(\s*["']?\s*(?:https?:|\/\/)/i,
  ];
  return !forbidden.some(re => re.test(text));
}

function decodeImage(image) {
  if (image == null) return null;
  if (typeof image !== 'object' || Array.isArray(image)) {
    throw new EquipmentError(400, 'invalid-image', 'invalid image payload');
  }
  let mime = typeof image.mime === 'string' ? image.mime.trim().toLowerCase() : '';
  let rawData = typeof image.data === 'string' ? image.data.trim() : '';
  if (!rawData) throw new EquipmentError(400, 'invalid-image', 'image data is empty');
  const dataUrl = /^data:([^;,]+);base64,(.+)$/is.exec(rawData);
  if (dataUrl) {
    if (!mime) mime = dataUrl[1].trim().toLowerCase();
    rawData = dataUrl[2].replace(/\s+/g, '');
  } else {
    rawData = rawData.replace(/\s+/g, '');
  }
  const ext = EXT_OF_MIME[mime];
  if (!ext) throw new EquipmentError(400, 'unsupported-image-type', 'only PNG, JPEG, WebP, and SVG images are allowed');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(rawData)) {
    throw new EquipmentError(400, 'invalid-image', 'image data must be valid base64');
  }
  const buf = Buffer.from(rawData, 'base64');
  if (!buf.length) throw new EquipmentError(400, 'invalid-image', 'image data is empty');
  if (buf.length > MAX_IMAGE_BYTES) {
    throw new EquipmentError(400, 'image-too-large', 'image must be 2 MB or smaller');
  }
  const valid = ext === 'png' ? isValidPng(buf)
    : ext === 'jpg' ? isValidJpeg(buf)
      : ext === 'webp' ? isValidWebp(buf)
        : isSafeSvg(buf);
  if (!valid) {
    throw new EquipmentError(400, 'invalid-image', ext === 'svg' ? 'SVG image is invalid or contains unsafe content' : 'image content does not match its declared type');
  }
  const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 32);
  return { buf, ext, file: `${hash}.${ext}` };
}

function project(it) {
  const exerciseIds = Array.isArray(it.exerciseIds) ? it.exerciseIds : [];
  return {
    id: it.id,
    name: it.name,
    enName: it.enName || '',
    category: it.category,
    subGroup: it.subGroup || '',
    bodyParts: Array.isArray(it.bodyParts) ? it.bodyParts : [],
    catalogueKey: it.catalogueKey || '',
    matchType: it.matchType || 'ids',
    exerciseIds,
    exerciseCount: it.builtin ? (it.exerciseCount || 0) : exerciseIds.length,
    description: it.description || '',
    aliases: Array.isArray(it.aliases) ? it.aliases : [],
    image: it.imageFile ? `/api/equipment/media/${it.imageFile}` : null,
    builtin: !!it.builtin,
    ...(it.createdAt ? { createdAt: it.createdAt } : {}),
  };
}

export function createEquipmentStore({ dir }) {
  const dataFile = path.join(dir, 'equipment.json');
  const mediaDir = path.join(dir, 'equipment-media');
  const builtinItems = JSON.parse(fs.readFileSync(BUILTIN_FILE, 'utf8'));
  const builtinAssetSet = new Set(
    fs.existsSync(BUILTIN_ASSETS)
      ? fs.readdirSync(BUILTIN_ASSETS).filter(f => MEDIA_FILE_RE.test(f))
      : []
  );

  function loadCustom() {
    let raw;
    try {
      raw = fs.readFileSync(dataFile, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
    const parse = text => {
      const v = JSON.parse(text);
      if (!v || typeof v !== 'object' || !Array.isArray(v.items)) throw new Error('invalid equipment.json');
      return v.items;
    };
    try {
      return parse(raw);
    } catch {
      try {
        return parse(fs.readFileSync(`${dataFile}.bak`, 'utf8'));
      } catch {
        return [];
      }
    }
  }

  let customItems = loadCustom();

  function saveCustom() {
    fs.mkdirSync(dir, { recursive: true });
    const text = JSON.stringify({ items: customItems }, null, 2);
    atomicWrite(dataFile, text, 0o600);
    try { atomicWrite(`${dataFile}.bak`, text, 0o600); } catch { /* best-effort backup */ }
  }

  function list({ q = '', category = '', bodyPart = '', source = 'all' } = {}) {
    const src = source === 'builtin' || source === 'custom' ? source : 'all';
    const sortedCustom = [...customItems].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const pool = src === 'builtin' ? builtinItems
      : src === 'custom' ? sortedCustom
        : [...sortedCustom, ...builtinItems];

    const needle = String(q || '').trim().toLowerCase();
    const matched = needle
      ? pool.filter(it => {
          const hay = [
            it.id, it.name, it.enName, it.catalogueKey, it.description,
            ...(Array.isArray(it.bodyParts) ? it.bodyParts : []),
            ...(Array.isArray(it.aliases) ? it.aliases : []),
          ].filter(Boolean).join(' ').toLowerCase();
          return hay.includes(needle);
        })
      : pool;

    const cat = String(category || '').trim().toLowerCase();
    const bp = String(bodyPart || '').trim().toLowerCase();
    const hasBp = (it, target) => Array.isArray(it.bodyParts) && it.bodyParts.includes(target);

    const forCats = bp && bp !== 'all' ? matched.filter(it => hasBp(it, bp)) : matched;
    const catCounts = new Map(EQUIPMENT_CATEGORIES.map(c => [c, 0]));
    for (const it of forCats) {
      const c = EQUIPMENT_CATEGORIES.includes(it.category) ? it.category : 'other';
      catCounts.set(c, (catCounts.get(c) || 0) + 1);
    }
    const categories = EQUIPMENT_CATEGORIES.map(id => ({ id, count: catCounts.get(id) || 0 }));

    const forBps = cat && cat !== 'all' ? matched.filter(it => it.category === cat) : matched;
    const bpCounts = new Map(EQUIPMENT_BODY_PARTS.map(b => [b, 0]));
    for (const it of forBps) {
      if (!Array.isArray(it.bodyParts)) continue;
      for (const b of it.bodyParts) {
        if (bpCounts.has(b)) bpCounts.set(b, bpCounts.get(b) + 1);
      }
    }
    const bodyParts = EQUIPMENT_BODY_PARTS.map(id => ({ id, count: bpCounts.get(id) || 0 }));

    const filtered = bp && bp !== 'all' ? forBps.filter(it => hasBp(it, bp)) : forBps;

    return {
      items: filtered.map(project),
      total: filtered.length,
      allTotal: customItems.length + builtinItems.length,
      builtinCount: builtinItems.length,
      customCount: customItems.length,
      categories,
      bodyParts,
    };
  }

  function findDuplicate(name, enName) {
    const keys = new Set([normalizeEqName(name), normalizeEqName(enName)].filter(Boolean));
    if (!keys.size) return null;
    for (const it of [...customItems, ...builtinItems]) {
      const n = normalizeEqName(it.name);
      const en = normalizeEqName(it.enName);
      if ((n && keys.has(n)) || (en && keys.has(en))) return project(it);
    }
    return null;
  }

  function add(input, user) {
    if (!input || typeof input !== 'object') {
      throw new EquipmentError(400, 'invalid-input', 'expected JSON object');
    }
    if (customItems.length >= MAX_CUSTOM_ITEMS) {
      throw new EquipmentError(400, 'limit-reached', `at most ${MAX_CUSTOM_ITEMS} custom equipment items are allowed`);
    }
    const name = cleanStr(input.name, MAX_NAME_LEN);
    if (!name) throw new EquipmentError(400, 'name-required', 'equipment name is required');
    const enName = cleanStr(input.enName, MAX_NAME_LEN);
    const dup = findDuplicate(name, enName);
    if (dup) throw new EquipmentError(409, 'duplicate', 'equipment already exists', { item: dup });
    const categoryRaw = input.category == null || input.category === '' ? 'other' : String(input.category).trim().toLowerCase();
    if (!EQUIPMENT_CATEGORIES.includes(categoryRaw)) {
      throw new EquipmentError(400, 'invalid-category', 'unknown equipment category');
    }
    const description = cleanStr(input.description, MAX_DESC_LEN);
    const aliases = cleanAliases(input.aliases);
    const bodyParts = cleanBodyParts(input.bodyParts);
    const exerciseIds = cleanExerciseIds(input.exerciseIds);
    const decoded = decodeImage(input.image);

    if (decoded) {
      fs.mkdirSync(mediaDir, { recursive: true });
      const target = path.join(mediaDir, decoded.file);
      if (!fs.existsSync(target)) atomicWrite(target, decoded.buf, 0o644);
    }

    const item = {
      id: 'eq_' + crypto.randomBytes(8).toString('hex'),
      name,
      enName,
      category: categoryRaw,
      subGroup: 'custom',
      bodyParts,
      catalogueKey: '',
      matchType: 'ids',
      exerciseIds,
      exerciseCount: exerciseIds.length,
      description,
      aliases,
      imageFile: decoded ? decoded.file : null,
      builtin: false,
      createdAt: Date.now(),
      createdBy: user?.id || null,
    };
    customItems = [item, ...customItems];
    saveCustom();
    return project(item);
  }

  function get(id) {
    if (typeof id !== 'string' || !ANY_EQ_ID_RE.test(id)) return null;
    const found = customItems.find(it => it.id === id) || builtinItems.find(it => it.id === id);
    return found ? project(found) : null;
  }

  function update(id, input) {
    if (typeof id !== 'string' || !EQ_ID_RE.test(id)) {
      throw new EquipmentError(404, 'not-found', 'equipment item not found');
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new EquipmentError(400, 'invalid-input', 'expected JSON object');
    }
    const idx = customItems.findIndex(it => it.id === id);
    if (idx < 0) throw new EquipmentError(404, 'not-found', 'equipment item not found');
    const cur = customItems[idx];
    const next = { ...cur };
    if ('name' in input) {
      const name = cleanStr(input.name, MAX_NAME_LEN);
      if (!name) throw new EquipmentError(400, 'name-required', 'equipment name is required');
      next.name = name;
    }
    if ('enName' in input) next.enName = cleanStr(input.enName, MAX_NAME_LEN);
    if ('category' in input) {
      const cat = String(input.category || 'other').trim().toLowerCase();
      if (!EQUIPMENT_CATEGORIES.includes(cat)) {
        throw new EquipmentError(400, 'invalid-category', 'unknown equipment category');
      }
      next.category = cat;
    }
    if ('description' in input) next.description = cleanStr(input.description, MAX_DESC_LEN);
    if ('aliases' in input) next.aliases = cleanAliases(input.aliases);
    if ('bodyParts' in input) next.bodyParts = cleanBodyParts(input.bodyParts);
    if ('exerciseIds' in input) {
      const ids = cleanExerciseIds(input.exerciseIds);
      next.exerciseIds = ids;
      next.exerciseCount = ids.length;
    }
    customItems = [...customItems.slice(0, idx), next, ...customItems.slice(idx + 1)];
    saveCustom();
    return project(next);
  }

  function remove(id) {
    if (typeof id !== 'string' || !EQ_ID_RE.test(id)) {
      throw new EquipmentError(404, 'not-found', 'equipment item not found');
    }
    const idx = customItems.findIndex(it => it.id === id);
    if (idx < 0) throw new EquipmentError(404, 'not-found', 'equipment item not found');
    const [removed] = customItems.splice(idx, 1);
    saveCustom();
    if (removed.imageFile && !customItems.some(it => it.imageFile === removed.imageFile)) {
      try { fs.unlinkSync(path.join(mediaDir, removed.imageFile)); } catch { /* already gone */ }
    }
    return project(removed);
  }

  function getMedia(file) {
    if (typeof file !== 'string' || !MEDIA_FILE_RE.test(file)) return null;
    const ext = file.slice(file.lastIndexOf('.') + 1);
    const mime = MIME_OF_EXT[ext];
    if (!mime) return null;
    if (builtinAssetSet.has(file)) {
      return { path: path.join(BUILTIN_ASSETS, file), mime, file };
    }
    const customPath = path.join(mediaDir, file);
    if (fs.existsSync(customPath)) {
      return { path: customPath, mime, file };
    }
    return null;
  }

  return { list, get, findDuplicate, add, update, remove, getMedia };
}
