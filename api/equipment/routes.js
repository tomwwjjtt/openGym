/* Server-wide equipment library routes (/api/equipment).
 * Signed-in users can query items and images; only admins can add or delete custom equipment. */
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { EquipmentError } from './store.js';

export function equipmentRoutes({ json, readBody, readSession, requireAdmin, isAdmin, audit, store }) {
  return {
    'GET /api/equipment': async (req, res) => {
      const user = readSession(req);
      if (!user) return json(res, 401, { error: 'not signed in' });
      const url = new URL(req.url, 'http://x');
      const q = url.searchParams.get('q') || '';
      const category = url.searchParams.get('category') || '';
      const bodyPart = url.searchParams.get('bodyPart') || '';
      const source = url.searchParams.get('source') || 'all';
      return json(res, 200, { ...store.list({ q, category, bodyPart, source }), canManage: isAdmin(user) });
    },

    'POST /api/equipment': async (req, res) => {
      const user = requireAdmin(req, res);
      if (!user) return;
      const body = await readBody(req);
      try {
        const item = store.add(body, user);
        audit(req, 'equipment.add', { user, msg: item.name });
        return json(res, 201, { item });
      } catch (e) {
        if (e instanceof EquipmentError) return json(res, e.status, { error: e.message, code: e.code });
        throw e;
      }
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
