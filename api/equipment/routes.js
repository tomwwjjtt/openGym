/* Server-wide equipment library routes (/api/equipment).
 * Signed-in users can query items/images, run AI photo recognition (20/h quota), and add
 * shared custom equipment (for missing recognized items). Only admins can edit/delete items
 * or view instance-wide recognition usage stats. */
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createWindow } from '../rate-limit.js';
import { EquipmentError } from './store.js';
import { RecognizeError } from './recognize.js';

export function equipmentRoutes({
  json,
  readBody,
  readSession,
  requireAdmin,
  isAdmin,
  audit,
  store,
  recognizer = null,
  usageStore = null,
  addRateLimit = createWindow({ max: 30, windowMs: 3600000 }),
}) {
  return {
    'GET /api/equipment': async (req, res) => {
      const user = readSession(req);
      if (!user) return json(res, 401, { error: 'not signed in' });
      const url = new URL(req.url, 'http://x');
      const q = url.searchParams.get('q') || '';
      const category = url.searchParams.get('category') || '';
      const bodyPart = url.searchParams.get('bodyPart') || '';
      const source = url.searchParams.get('source') || 'all';
      return json(res, 200, { ...store.list({ q, category, bodyPart, source }), canManage: isAdmin(user), canAdd: true });
    },

    'POST /api/equipment': async (req, res) => {
      const user = readSession(req);
      if (!user) return json(res, 401, { error: 'not signed in' });
      const wait = addRateLimit.take(user.id);
      if (wait) return json(res, 429, { error: 'too many requests', code: 'rate-limited', retryAfter: wait });
      const body = await readBody(req);
      try {
        const item = store.add(body, user);
        audit(req, 'equipment.add', { user, msg: item.name });
        return json(res, 201, { item });
      } catch (e) {
        if (e instanceof EquipmentError) return json(res, e.status, { error: e.message, code: e.code, ...(e.extra || {}) });
        throw e;
      }
    },

    'POST /api/equipment/recognize': async (req, res) => {
      const user = readSession(req);
      if (!user) return json(res, 401, { error: 'not signed in' });
      if (!recognizer) return json(res, 503, { error: 'recognition unavailable', code: 'ai-not-configured' });
      const body = await readBody(req);
      const ctl = new AbortController();
      const onClose = () => { if (!res.writableEnded) ctl.abort(); };
      req.once('close', onClose);
      try {
        const result = await recognizer.recognize({
          user,
          images: body.images,
          lang: body.lang,
          signal: ctl.signal,
        });
        audit(req, 'equipment.recognize', { user, msg: `${result.imageCount} img` });
        return json(res, 200, result);
      } catch (e) {
        if (e instanceof RecognizeError) return json(res, e.status, { error: e.message, code: e.code, ...(e.extra || {}) });
        throw e;
      } finally {
        req.off('close', onClose);
      }
    },

    'GET /api/admin/equipment/usage': async (req, res) => {
      if (!requireAdmin(req, res)) return;
      if (!usageStore) return json(res, 503, { error: 'usage stats unavailable' });
      return json(res, 200, usageStore.summary());
    },

    'GET /api/equipment/{id}': async (req, res) => {
      const user = readSession(req);
      if (!user) return json(res, 401, { error: 'not signed in' });
      const item = store.get(req.equipmentId);
      if (!item) return json(res, 404, { error: 'equipment item not found', code: 'not-found' });
      return json(res, 200, { item, canManage: isAdmin(user) });
    },

    'PATCH /api/equipment/{id}': async (req, res) => {
      const user = requireAdmin(req, res);
      if (!user) return;
      const body = await readBody(req);
      try {
        const item = store.update(req.equipmentId, body);
        audit(req, 'equipment.update', { user, msg: item.name });
        return json(res, 200, { item });
      } catch (e) {
        if (e instanceof EquipmentError) return json(res, e.status, { error: e.message, code: e.code });
        throw e;
      }
    },

    'DELETE /api/equipment/{id}': async (req, res) => {
      const user = requireAdmin(req, res);
      if (!user) return;
      try {
        const removed = store.remove(req.equipmentId);
        audit(req, 'equipment.delete', { user, msg: removed.name });
        return json(res, 200, { ok: true, id: removed.id });
      } catch (e) {
        if (e instanceof EquipmentError) return json(res, e.status, { error: e.message, code: e.code });
        throw e;
      }
    },

    'GET /api/equipment/media/{file}': async (req, res) => {
      const user = readSession(req);
      if (!user) return json(res, 401, { error: 'not signed in' });
      const f = store.getMedia(req.equipmentMediaFile);
      if (!f) return json(res, 404, { error: 'not found' });
      let fd;
      try {
        fd = fs.openSync(f.path, 'r');
      } catch {
        return json(res, 404, { error: 'not found' });
      }
      const size = fs.fstatSync(fd).size;
      res.writeHead(200, {
        'Content-Type': f.mime,
        'Content-Length': String(size),
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        'Cross-Origin-Resource-Policy': 'same-origin',
      });
      try {
        await pipeline(fs.createReadStream(null, { fd }), res);
      } catch {
        res.destroy();
      }
    },
  };
}
