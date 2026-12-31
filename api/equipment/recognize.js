/* Multi-image AI equipment recognition against the server-wide equipment library.
 * Images stay in memory for the single HTTP call and are never written to disk. */
import { extractJSON } from '../coach/core/parse.js';
import {
  EQUIPMENT_CATEGORIES,
  EQUIPMENT_BODY_PARTS,
  isValidJpeg,
  isValidPng,
  isValidWebp,
  normalizeEqName,
} from './store.js';

export const MAX_SCAN_IMAGES = 6;
export const MAX_SINGLE_IMAGE_BYTES = Math.floor(1.5 * 1024 * 1024);
export const MAX_TOTAL_IMAGE_BYTES = Math.floor(3.5 * 1024 * 1024);
const MAX_CONCURRENT_SCANS = 2;
const DEFAULT_TIMEOUT_MS = 120000;

const ALLOWED_SCAN_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const CONF_RANK = { low: 1, medium: 2, high: 3 };
const VISION_REFUSAL_RE = /image_url|vision|multimodal|does not support image|image input|cannot read image|not supported.*image|unsupported.*image/i;
const BALANCE_RE = /^402\b|insufficient balance|insufficient_quota|credit balance|out of quota|billing/i;
const AUTH_RE = /^(?:401|403)\b|invalid api key|authorized_error|authentication|unauthorized/i;
const TRUNCATED_RE = /cut off at the output limit/i;

const BODY_PART_ZH_MAP = [
  [/小腿|腓肠|比目鱼|胫骨|腳踝|小腿/, 'lower legs'],
  [/大腿|股四|腘绳|膕繩|臀|腿部|腿/, 'upper legs'],
  [/前臂|小臂|手腕|握力/, 'lower arms'],
  [/上臂|二头|二頭|三头|三頭|手臂|胳膊/, 'upper arms'],
  [/胸/, 'chest'],
  [/背|斜方|竖脊|豎脊|背阔|背闊/, 'back'],
  [/肩|三角肌/, 'shoulders'],
  [/腹|腰|核心|腹肌/, 'waist'],
  [/颈|頸|脖子/, 'neck'],
  [/全身/, 'full body'],
  [/有氧|心肺/, 'cardio'],
];

// Strictly no union types so Gemini's responseSchema subset enforces it cleanly.
export const RECOGNIZE_SCHEMA = Object.freeze({
  type: 'object',
  required: ['items', 'notes'],
  properties: {
    items: {
      type: 'array',
      maxItems: 40,
      items: {
        type: 'object',
        required: [
          'matchedId',
          'name',
          'enName',
          'category',
          'bodyParts',
          'aliases',
          'description',
          'confidence',
          'imageIndexes',
        ],
        properties: {
          matchedId: {
            type: 'string',
            description: 'Exact id from the provided catalog, or empty string if not present.',
          },
          name: { type: 'string' },
          enName: { type: 'string' },
          category: { type: 'string', enum: EQUIPMENT_CATEGORIES },
          bodyParts: {
            type: 'array',
            items: { type: 'string', enum: EQUIPMENT_BODY_PARTS },
          },
          aliases: {
            type: 'array',
            maxItems: 6,
            items: { type: 'string' },
          },
          description: { type: 'string' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          imageIndexes: {
            type: 'array',
            items: { type: 'integer' },
          },
        },
      },
    },
    notes: { type: 'string' },
  },
});

export class RecognizeError extends Error {
  constructor(status, code, message, extra = null) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const EXAMPLE_JSON = JSON.stringify({
  items: [{
    matchedId: 'bi_dumbbell',
    name: '哑铃',
    enName: 'dumbbell',
    category: 'core',
    bodyParts: ['chest'],
    aliases: [],
    description: '',
    confidence: 'high',
    imageIndexes: [0],
  }],
  notes: '',
});

export const RECOGNIZE_SYSTEM_PROMPT = [
  'You are a gym equipment recognition assistant.',
  'Inspect ALL supplied gym photos together and list every distinct piece of gym equipment visible.',
  'Merge duplicates across multiple photos and record their 0-based photo indices in imageIndexes.',
  'Ignore people, reflections duplicating the same machine, lockers, decorations, ordinary chairs, floors, and walls.',
  'Return ONLY a single JSON object (NOT a bare array) with this exact structure:',
  EXAMPLE_JSON,
  'Rules:',
  '- matchedId: exact id from the provided catalog if present, otherwise "".',
  `- category MUST be one of: ${EQUIPMENT_CATEGORIES.join(', ')}.`,
  `- bodyParts MUST use ONLY these exact English values: ${EQUIPMENT_BODY_PARTS.join(', ')}.`,
  '- confidence MUST be one of: high, medium, low.',
  '- For absent items, provide Chinese name, English enName, category, bodyParts, aliases, and a one-sentence Chinese description.',
  '- Keep reasoning brief and return ONLY valid JSON with no extra prose.',
].join('\n');

export function validateScanImages(rawImages) {
  if (!Array.isArray(rawImages) || !rawImages.length) {
    throw new RecognizeError(400, 'invalid-input', 'at least one image is required');
  }
  if (rawImages.length > MAX_SCAN_IMAGES) {
    throw new RecognizeError(400, 'too-many-images', `at most ${MAX_SCAN_IMAGES} images are allowed`);
  }
  const out = [];
  let totalBytes = 0;
  for (let i = 0; i < rawImages.length; i++) {
    const img = rawImages[i];
    if (!img || typeof img !== 'object' || Array.isArray(img)) {
      throw new RecognizeError(400, 'invalid-image', `image ${i + 1} is invalid`);
    }
    let mime = typeof img.mime === 'string' ? img.mime.trim().toLowerCase() : '';
    let rawData = typeof img.data === 'string' ? img.data.trim() : '';
    if (!rawData) {
      throw new RecognizeError(400, 'invalid-image', `image ${i + 1} is empty`);
    }
    const m = /^data:([^;,]+);base64,(.+)$/is.exec(rawData);
    if (m) {
      if (!mime) mime = m[1].trim().toLowerCase();
      rawData = m[2].replace(/\s+/g, '');
    } else {
      rawData = rawData.replace(/\s+/g, '');
    }
    if (mime === 'image/jpg') mime = 'image/jpeg';
    if (!ALLOWED_SCAN_MIMES.has(mime)) {
      throw new RecognizeError(400, 'unsupported-image-type', 'only JPEG, PNG, and WebP images are supported');
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(rawData)) {
      throw new RecognizeError(400, 'invalid-image', `image ${i + 1} must be valid base64`);
    }
    const buf = Buffer.from(rawData, 'base64');
    if (!buf.length) throw new RecognizeError(400, 'invalid-image', `image ${i + 1} is empty`);
    if (buf.length > MAX_SINGLE_IMAGE_BYTES) {
      throw new RecognizeError(400, 'image-too-large', 'each image must be 1.5 MB or smaller');
    }
    totalBytes += buf.length;
    if (totalBytes > MAX_TOTAL_IMAGE_BYTES) {
      throw new RecognizeError(400, 'image-too-large', 'total image size must be 3.5 MB or smaller');
    }
    const ok = mime === 'image/jpeg' ? isValidJpeg(buf)
      : mime === 'image/png' ? isValidPng(buf)
        : isValidWebp(buf);
    if (!ok) {
      throw new RecognizeError(400, 'invalid-image', `image ${i + 1} content does not match its declared type`);
    }
    out.push({ mime, base64: buf.toString('base64'), bytes: buf.length });
  }
  return out;
}

export function buildCatalogPrompt(items, imageCount, lang) {
  const lines = (Array.isArray(items) ? items : []).map(it => {
    const aliases = Array.isArray(it.aliases) && it.aliases.length ? it.aliases.slice(0, 4).join(',') : '';
    return `${it.id} | ${it.name || ''} | ${it.enName || ''} | ${it.category || 'other'} | ${aliases}`;
  });
  return [
    `Analyze the ${imageCount} attached gym photo(s) (0-indexed: 0..${Math.max(0, imageCount - 1)}).`,
    lang ? `Preferred UI language for notes/descriptions: ${String(lang).slice(0, 16)}.` : '',
    'Existing equipment catalog (format: id | name | enName | category | aliases):',
    lines.join('\n'),
    '',
    'Identify every distinct piece of gym equipment in the photos, match against the catalog above whenever possible, and return JSON matching the schema.',
  ].filter(Boolean).join('\n');
}

function cleanConfidence(c) {
  const v = String(c || '').trim().toLowerCase();
  return v === 'high' || v === 'low' ? v : 'medium';
}

function cleanImageIndexes(raw, imageCount) {
  const set = new Set();
  if (Array.isArray(raw)) {
    for (const v of raw) {
      const n = Number(v);
      if (Number.isInteger(n) && n >= 0 && n < imageCount) set.add(n);
    }
  }
  return [...set].sort((a, b) => a - b);
}

function cleanAliases(raw) {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,，、;\n]/) : [];
  const out = [];
  const seen = new Set();
  for (const a of list) {
    if (typeof a !== 'string') continue;
    const s = a.trim().slice(0, 40);
    if (!s) continue;
    const k = s.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
    if (out.length >= 10) break;
  }
  return out;
}

function cleanBodyParts(raw) {
  const set = new Set();
  if (Array.isArray(raw)) {
    for (const b of raw) {
      if (typeof b !== 'string') continue;
      const v = b.trim().toLowerCase();
      if (EQUIPMENT_BODY_PARTS.includes(v)) {
        set.add(v);
        continue;
      }
      for (const [re, mapped] of BODY_PART_ZH_MAP) {
        if (re.test(b)) set.add(mapped);
      }
    }
  }
  return EQUIPMENT_BODY_PARTS.filter(b => set.has(b));
}

export function parseRecognizeJSON(text) {
  const first = extractJSON(text);
  if (!first.error) {
    if (Array.isArray(first.value)) return { value: { items: first.value, notes: '' } };
    return first;
  }
  let body = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '');
  const closing = body.lastIndexOf('</think>');
  if (closing >= 0) body = body.slice(closing + '</think>'.length);
  const raw = body.trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidates = [];
  if (fenced) candidates.push(fenced[1].trim());
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start >= 0 && end > start) candidates.push(raw.slice(start, end + 1));
  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c);
      if (Array.isArray(parsed)) return { value: { items: parsed, notes: '' } };
    } catch { /* keep trying */ }
  }
  return first;
}

function mergeIndexes(a, b) {
  return [...new Set([...a, ...b])].sort((x, y) => x - y);
}

export function normalizeRecognitionResult(parsed, catalogItems, imageCount) {
  const byId = new Map();
  const byName = new Map();
  for (const it of Array.isArray(catalogItems) ? catalogItems : []) {
    if (!it?.id) continue;
    byId.set(it.id, it);
    for (const key of [it.id, it.name, it.enName, it.catalogueKey, ...(Array.isArray(it.aliases) ? it.aliases : [])]) {
      const n = normalizeEqName(key);
      if (n && !byName.has(n)) byName.set(n, it);
    }
  }

  const rawItems = Array.isArray(parsed?.items) ? parsed.items.slice(0, 40) : [];
  const matchedMap = new Map();
  const unmatchedMap = new Map();

  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue;
    const matchedId = typeof raw.matchedId === 'string' ? raw.matchedId.trim() : '';
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : '';
    const enName = typeof raw.enName === 'string' ? raw.enName.trim().slice(0, 80) : '';
    const aliases = cleanAliases(raw.aliases);
    const confidence = cleanConfidence(raw.confidence);
    const imageIndexes = cleanImageIndexes(raw.imageIndexes, imageCount);

    let eq = matchedId && byId.has(matchedId) ? byId.get(matchedId) : null;
    if (!eq) {
      for (const cand of [name, enName, ...aliases]) {
        const key = normalizeEqName(cand);
        if (key && byName.has(key)) {
          eq = byName.get(key);
          break;
        }
      }
    }

    if (eq) {
      const prev = matchedMap.get(eq.id);
      if (prev) {
        if (CONF_RANK[confidence] > CONF_RANK[prev.confidence]) prev.confidence = confidence;
        prev.imageIndexes = mergeIndexes(prev.imageIndexes, imageIndexes);
      } else {
        matchedMap.set(eq.id, { equipment: eq, confidence, imageIndexes });
      }
      continue;
    }

    const dedupeKey = normalizeEqName(enName || name);
    if (!dedupeKey) continue;
    const catRaw = typeof raw.category === 'string' ? raw.category.trim().toLowerCase() : '';
    const category = EQUIPMENT_CATEGORIES.includes(catRaw) ? catRaw : 'other';
    const bodyParts = cleanBodyParts(raw.bodyParts);
    const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 500) : '';
    const prev = unmatchedMap.get(dedupeKey);
    if (prev) {
      if (CONF_RANK[confidence] > CONF_RANK[prev.confidence]) prev.confidence = confidence;
      prev.imageIndexes = mergeIndexes(prev.imageIndexes, imageIndexes);
      if (!prev.name && name) prev.name = name;
      if (!prev.enName && enName) prev.enName = enName;
      if (!prev.description && description) prev.description = description;
      if (bodyParts.length) {
        prev.bodyParts = EQUIPMENT_BODY_PARTS.filter(b => prev.bodyParts.includes(b) || bodyParts.includes(b));
      }
      if (aliases.length) prev.aliases = cleanAliases([...prev.aliases, ...aliases]);
    } else {
      unmatchedMap.set(dedupeKey, {
        name: name || enName,
        enName,
        category,
        bodyParts,
        aliases,
        description,
        confidence,
        imageIndexes,
      });
    }
  }

  return {
    matched: [...matchedMap.values()],
    unmatched: [...unmatchedMap.values()],
    notes: typeof parsed?.notes === 'string' ? parsed.notes.trim().slice(0, 400) : '',
  };
}

export function createEquipmentRecognizer({
  store,
  usageStore,
  coachConfig,
  adapterFor,
  fetchFor,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const inflightUsers = new Set();
  let inflightCount = 0;

  async function recognize({ user, images, lang = '', signal = null } = {}) {
    const validated = validateScanImages(images);

    if (inflightUsers.has(user.id) || inflightCount >= MAX_CONCURRENT_SCANS) {
      throw new RecognizeError(409, 'busy', 'another recognition request is already running');
    }

    if (!coachConfig.isEnabled() || !coachConfig.isConnected()) {
      throw new RecognizeError(503, 'ai-not-configured', 'AI provider is not configured on this instance');
    }

    const cfg = coachConfig.load();
    const adapter = adapterFor(cfg.provider);
    if (!adapter) {
      throw new RecognizeError(503, 'ai-not-configured', 'AI provider is not available');
    }
    if (cfg.provider === 'claude' || cfg.provider === 'codex' || (adapter.spawns && cfg.provider !== 'fixture')) {
      throw new RecognizeError(400, 'vision-unsupported', 'configured AI provider does not support image input; switch to an HTTPS provider');
    }

    const cred = coachConfig.credentialFor(user.id);
    if (!cred.ok) {
      if (cred.reason === 'shared-account') {
        throw new RecognizeError(409, 'shared', coachConfig.SHARED_ACCOUNT_REFUSAL);
      }
      throw new RecognizeError(503, 'ai-not-configured', 'AI provider credential is not configured');
    }

    const resv = usageStore.reserve(user.id, user.name);
    if (!resv.ok) {
      throw new RecognizeError(429, 'rate-limited', 'hourly recognition limit reached', {
        retryAfter: resv.retryAfter,
        used: resv.used,
        limit: resv.limit,
        remaining: 0,
        resetAt: resv.resetAt,
      });
    }

    coachConfig.bindInstanceCredential(user.id);

    const model = coachConfig.modelFor(cfg) || cfg.provider;
    const catalog = store.list().items || [];
    const prompt = buildCatalogPrompt(catalog, validated.length, lang);
    const start = Date.now();

    inflightUsers.add(user.id);
    inflightCount += 1;
    try {
      let r;
      if (cfg.provider === 'fixture' && adapter.spawns) {
        r = {
          code: 0,
          text: JSON.stringify({
            items: [
              {
                matchedId: catalog[0]?.id || 'bi_dumbbell',
                name: catalog[0]?.name || '哑铃',
                enName: catalog[0]?.enName || 'dumbbell',
                category: catalog[0]?.category || 'core',
                bodyParts: catalog[0]?.bodyParts?.slice(0, 2) || ['chest'],
                aliases: [],
                description: '',
                confidence: 'high',
                imageIndexes: [0],
              },
            ],
            notes: 'fixture',
          }),
          stderr: '',
          timedOut: false,
        };
      } else {
        const env = coachConfig.jobEnv(process.env.TMPDIR || '/tmp', cred);
        const fetchImpl = typeof fetchFor === 'function' ? fetchFor(timeoutMs) : globalThis.fetch;
        r = await adapter.invoke({
          cfg,
          env,
          model: coachConfig.modelFor(cfg) || undefined,
          prompt,
          rawSystem: RECOGNIZE_SYSTEM_PROMPT,
          images: validated.map(im => ({ mime: im.mime, base64: im.base64 })),
          schema: RECOGNIZE_SCHEMA,
          schemaName: 'equipment_recognition',
          reasoningEffort: 'low',
          maxTokens: Math.min(Math.max(Number(cfg.maxOutputTokens) || 16000, 16000), 65536),
          timeoutMs,
          fetch: fetchImpl,
          signal,
        });
      }

      const ms = Date.now() - start;
      if (r.timedOut || signal?.aborted) {
        usageStore.record(user.id, { userName: user.name, imageCount: validated.length, provider: cfg.provider, model, ms, outcome: 'failed', errorClass: 'timeout' });
        throw new RecognizeError(504, 'timeout', 'equipment recognition timed out');
      }
      if (r.code !== 0) {
        const errText = String(r.stderr || '');
        console.warn('equipment recognize failed:', cfg.provider, model, errText.slice(0, 240));
        if (BALANCE_RE.test(errText)) {
          usageStore.record(user.id, { userName: user.name, imageCount: validated.length, provider: cfg.provider, model, ms, outcome: 'failed', errorClass: 'insufficient-balance' });
          throw new RecognizeError(402, 'insufficient-balance', 'AI account has insufficient balance or quota');
        }
        if (AUTH_RE.test(errText)) {
          usageStore.record(user.id, { userName: user.name, imageCount: validated.length, provider: cfg.provider, model, ms, outcome: 'failed', errorClass: 'ai-auth-failed' });
          throw new RecognizeError(502, 'ai-auth-failed', 'AI provider rejected the API key');
        }
        if (TRUNCATED_RE.test(errText)) {
          usageStore.record(user.id, { userName: user.name, imageCount: validated.length, provider: cfg.provider, model, ms, outcome: 'failed', errorClass: 'output-truncated' });
          throw new RecognizeError(502, 'output-truncated', 'AI response was cut off at the output limit');
        }
        if (VISION_REFUSAL_RE.test(errText)) {
          usageStore.record(user.id, { userName: user.name, imageCount: validated.length, provider: cfg.provider, model, ms, outcome: 'failed', errorClass: 'model-no-vision' });
          throw new RecognizeError(400, 'model-no-vision', 'configured model does not support image input');
        }
        usageStore.record(user.id, { userName: user.name, imageCount: validated.length, provider: cfg.provider, model, ms, outcome: 'failed', errorClass: 'ai-failed' });
        throw new RecognizeError(502, 'ai-failed', 'AI recognition failed');
      }

      const extracted = parseRecognizeJSON(r.text);
      if (extracted.error || !extracted.value || !Array.isArray(extracted.value.items)) {
        usageStore.record(user.id, { userName: user.name, imageCount: validated.length, provider: cfg.provider, model, ms, outcome: 'failed', errorClass: 'parse-failed' });
        throw new RecognizeError(502, 'parse-failed', 'AI returned an unreadable response');
      }

      const normalized = normalizeRecognitionResult(extracted.value, catalog, validated.length);
      const quota = usageStore.record(user.id, {
        userName: user.name,
        imageCount: validated.length,
        matchedCount: normalized.matched.length,
        unmatchedCount: normalized.unmatched.length,
        provider: cfg.provider,
        model: r.model || model,
        ms,
        outcome: 'ok',
        errorClass: null,
      });

      return {
        provider: cfg.provider,
        model: r.model || model,
        imageCount: validated.length,
        ...normalized,
        quota,
      };
    } catch (e) {
      if (e instanceof RecognizeError) throw e;
      const ms = Date.now() - start;
      const isAbort = e?.name === 'AbortError' || signal?.aborted;
      usageStore.record(user.id, {
        userName: user.name,
        imageCount: validated.length,
        provider: cfg.provider,
        model,
        ms,
        outcome: 'failed',
        errorClass: isAbort ? 'timeout' : 'ai-failed',
      });
      if (isAbort) throw new RecognizeError(504, 'timeout', 'equipment recognition timed out');
      throw new RecognizeError(502, 'ai-failed', 'AI recognition failed');
    } finally {
      inflightUsers.delete(user.id);
      inflightCount = Math.max(0, inflightCount - 1);
    }
  }

  return { recognize };
}
