/* Persistent rolling hourly quota (20/h per user) and aggregate usage stats for AI equipment recognition.
 * Stored atomically in DATA_DIR/equipment-scan-stats.json (with .bak fallback).
 * Metadata and counts only — uploaded photos and recognized equipment text are never stored. */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../durable.js';

export const SCAN_HOURLY_LIMIT = 20;
const HOUR_MS = 3600000;
const RECENT_MAX = 200;
const SUMMARY_RECENT = 50;

const emptyTotals = () => ({ requests: 0, success: 0, failed: 0, images: 0, matched: 0, unmatched: 0 });
const emptyData = () => ({ totals: emptyTotals(), byUser: {}, recent: [] });

function normalizeData(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyData();
  const t = raw.totals && typeof raw.totals === 'object' ? raw.totals : {};
  const totals = {
    requests: Math.max(0, Number(t.requests) || 0),
    success: Math.max(0, Number(t.success) || 0),
    failed: Math.max(0, Number(t.failed) || 0),
    images: Math.max(0, Number(t.images) || 0),
    matched: Math.max(0, Number(t.matched) || 0),
    unmatched: Math.max(0, Number(t.unmatched) || 0),
  };
  const byUser = raw.byUser && typeof raw.byUser === 'object' && !Array.isArray(raw.byUser) ? raw.byUser : {};
  const recent = Array.isArray(raw.recent) ? raw.recent.slice(-RECENT_MAX) : [];
  return { totals, byUser, recent };
}

export function createEquipmentUsageStore({
  dir,
  limit = SCAN_HOURLY_LIMIT,
  windowMs = HOUR_MS,
  now = Date.now,
  userNameOf = null,
}) {
  const dataFile = path.join(dir, 'equipment-scan-stats.json');
  const todayISO = ts => new Date(ts).toISOString().slice(0, 10);

  function load() {
    let text;
    try {
      text = fs.readFileSync(dataFile, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return emptyData();
      throw e;
    }
    try {
      return normalizeData(JSON.parse(text));
    } catch {
      try {
        return normalizeData(JSON.parse(fs.readFileSync(`${dataFile}.bak`, 'utf8')));
      } catch {
        return emptyData();
      }
    }
  }

  let data = load();

  function save() {
    fs.mkdirSync(dir, { recursive: true });
    const text = JSON.stringify(data, null, 2);
    atomicWrite(dataFile, text, 0o600);
    try { atomicWrite(`${dataFile}.bak`, text, 0o600); } catch { /* best-effort backup */ }
  }

  function ensureUser(uid, name) {
    if (!Object.prototype.hasOwnProperty.call(data.byUser, uid)) {
      data.byUser[uid] = {
        name: name ? String(name).slice(0, 80) : '',
        totalRequests: 0,
        totalSuccess: 0,
        totalFailed: 0,
        totalImages: 0,
        lastAt: null,
        recentTs: [],
        today: { date: todayISO(now()), count: 0, images: 0 },
      };
    }
    const u = data.byUser[uid];
    if (name) u.name = String(name).slice(0, 80);
    if (!Array.isArray(u.recentTs)) u.recentTs = [];
    if (!u.today || typeof u.today !== 'object') u.today = { date: todayISO(now()), count: 0, images: 0 };
    return u;
  }

  function pruneTs(arr, t) {
    const cutoff = t - windowMs;
    return arr.filter(ts => typeof ts === 'number' && ts > cutoff && ts <= t + 60000).sort((a, b) => a - b);
  }

  function quotaFrom(timestamps, t) {
    const used = timestamps.length;
    const remaining = Math.max(0, limit - used);
    const resetAt = used > 0 ? new Date(timestamps[0] + windowMs).toISOString() : null;
    return { used, limit, remaining, resetAt };
  }

  function quotaOf(uid) {
    const t = now();
    const u = data.byUser[uid];
    const ts = u && Array.isArray(u.recentTs) ? pruneTs(u.recentTs, t) : [];
    return quotaFrom(ts, t);
  }

  function reserve(uid, userName) {
    const t = now();
    const u = ensureUser(uid, userName);
    u.recentTs = pruneTs(u.recentTs, t);
    if (u.recentTs.length >= limit) {
      const retryAfter = Math.max(1, Math.ceil((u.recentTs[0] + windowMs - t) / 1000));
      return {
        ok: false,
        retryAfter,
        used: u.recentTs.length,
        limit,
        remaining: 0,
        resetAt: new Date(u.recentTs[0] + windowMs).toISOString(),
      };
    }
    u.recentTs.push(t);
    save();
    return { ok: true, ts: t, quota: quotaFrom(u.recentTs, t) };
  }

  function record(uid, {
    userName = '',
    imageCount = 0,
    matchedCount = 0,
    unmatchedCount = 0,
    provider = '',
    model = '',
    ms = 0,
    outcome = 'ok',
    errorClass = null,
  } = {}) {
    const t = now();
    const d = todayISO(t);
    const u = ensureUser(uid, userName);
    const ok = outcome === 'ok';
    const imgs = Math.max(0, Number(imageCount) || 0);
    const matched = Math.max(0, Number(matchedCount) || 0);
    const unmatched = Math.max(0, Number(unmatchedCount) || 0);

    data.totals.requests += 1;
    if (ok) data.totals.success += 1;
    else data.totals.failed += 1;
    data.totals.images += imgs;
    data.totals.matched += matched;
    data.totals.unmatched += unmatched;

    u.totalRequests += 1;
    if (ok) u.totalSuccess += 1;
    else u.totalFailed += 1;
    u.totalImages += imgs;
    u.lastAt = new Date(t).toISOString();
    if (u.today.date === d) {
      u.today.count += 1;
      u.today.images += imgs;
    } else {
      u.today = { date: d, count: 1, images: imgs };
    }
    u.recentTs = pruneTs(u.recentTs, t);

    data.recent.push({
      at: u.lastAt,
      uid,
      userName: String(userName || u.name || (userNameOf ? userNameOf(uid) : '') || uid).slice(0, 80),
      imageCount: imgs,
      matchedCount: matched,
      unmatchedCount: unmatched,
      provider: String(provider || '').slice(0, 40),
      model: String(model || '').slice(0, 80),
      ms: Math.max(0, Math.round(Number(ms) || 0)),
      outcome: ok ? 'ok' : 'failed',
      errorClass: errorClass ? String(errorClass).slice(0, 40) : null,
    });
    if (data.recent.length > RECENT_MAX) data.recent = data.recent.slice(-RECENT_MAX);
    save();
    return quotaFrom(u.recentTs, t);
  }

  function resolveName(uid, stored) {
    const live = userNameOf ? userNameOf(uid) : null;
    return live || stored || uid;
  }

  function summary() {
    const t = now();
    const d = todayISO(t);
    const cutoff = t - windowMs;

    let lastHourRequests = 0;
    let lastHourImages = 0;
    for (const r of data.recent) {
      const ts = r && r.at ? new Date(r.at).getTime() : 0;
      if (ts > cutoff && ts <= t + 60000) {
        lastHourRequests += 1;
        lastHourImages += Math.max(0, Number(r.imageCount) || 0);
      }
    }

    let todayRequests = 0;
    let todayImages = 0;
    const byUser = [];
    for (const [uid, u] of Object.entries(data.byUser)) {
      const recentTs = pruneTs(Array.isArray(u.recentTs) ? u.recentTs : [], t);
      const td = u.today?.date === d ? u.today : { count: 0, images: 0 };
      todayRequests += Math.max(0, Number(td.count) || 0);
      todayImages += Math.max(0, Number(td.images) || 0);
      byUser.push({
        uid,
        name: resolveName(uid, u.name),
        lastHourUsed: recentTs.length,
        hourlyLimit: limit,
        todayRequests: Math.max(0, Number(td.count) || 0),
        totalRequests: Math.max(0, Number(u.totalRequests) || 0),
        totalSuccess: Math.max(0, Number(u.totalSuccess) || 0),
        totalFailed: Math.max(0, Number(u.totalFailed) || 0),
        totalImages: Math.max(0, Number(u.totalImages) || 0),
        lastAt: u.lastAt || null,
      });
    }
    byUser.sort((a, b) => (b.lastAt || '').localeCompare(a.lastAt || '') || b.totalRequests - a.totalRequests);

    const recent = data.recent.slice(-SUMMARY_RECENT).reverse().map(r => ({
      ...r,
      userName: resolveName(r.uid, r.userName),
    }));

    return {
      hourlyLimit: limit,
      totals: { ...data.totals },
      lastHour: { requests: lastHourRequests, images: lastHourImages },
      today: { requests: todayRequests, images: todayImages },
      byUser,
      recent,
    };
  }

  return { quotaOf, reserve, record, summary };
}
