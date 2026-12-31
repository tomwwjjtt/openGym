/* Tests for the server-wide equipment library API (/api/equipment).
 * - Unauthenticated requests are refused (401).
 * - All signed-in users can query 126 built-in items + shared custom items and fetch images.
 * - Only admins can add or delete custom equipment (normal users get 403).
 * - Validates uploaded PNG/SVG safety and cleans up unreferenced uploaded images on delete. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundPort } from './helpers.mjs';
import { createEquipmentStore } from '../equipment/store.js';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = crypto.randomBytes(32).toString('hex');
const ORIGIN = 'http://localhost:8080';

// Minimal valid 1x1 PNG
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const CLEAN_SVG_B64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>').toString('base64');
const EVIL_SVG_B64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
const ONLOAD_SVG_B64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><circle cx="1" cy="1" r="1"/></svg>').toString('base64');

async function startServer(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-eq-'));
  fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 });
  const env = { ...process.env };
  const child = spawn(process.execPath, ['server.js'], {
    cwd: API,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...env,
      PORT: '0',
      DATA_DIR: dataDir,
      ORIGIN,
      RP_ID: 'localhost',
      TRUST_PROXY: '1',
      FIRST_USER_ADMIN: '1',
      PASSWORD_LOGIN: '1',
      AUDIT_LOG: '1',
    },
  });
  const h = { api: '', log: '', dataDir };
  child.stdout.on('data', d => { h.log += d; });
  child.stderr.on('data', d => { h.log += d; });
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dataDir, { recursive: true, force: true }); });
  h.api = `http://127.0.0.1:${await boundPort(child, () => h.log)}`;
  h.req = async (method, p, { body, cookie, ip = '198.51.100.10' } = {}) => {
    const r = await fetch(`${h.api}${p}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        'Sec-Fetch-Site': 'same-origin',
        'X-Forwarded-For': ip,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = r.headers.getSetCookie().find(c => c.startsWith('gymsid=') && !c.startsWith('gymsid=;'));
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await r.json() : await r.text();
    return { status: r.status, body: data, headers: r.headers, cookie: setCookie ? setCookie.split(';')[0] : null };
  };
  return h;
}

test('equipment library API: auth, 126 built-ins, filters, admin-only mutations, image safety, cleanup', async t => {
  const h = await startServer(t);

  // Unauthenticated access refused
  assert.equal((await h.req('GET', '/api/equipment')).status, 401);
  assert.equal((await h.req('GET', '/api/equipment/media/dumbbell.svg')).status, 401);

  // First registered user becomes admin
  const reg = await h.req('POST', '/api/register/password', {
    body: { name: 'admin', password: 'Own3r!PassWord' },
  });
  assert.equal(reg.status, 200);
  const adminCookie = reg.cookie;

  // Admin creates a normal user
  const mkUser = await h.req('POST', '/api/admin/users/new', {
    cookie: adminCookie,
    body: { name: 'member' },
  });
  assert.equal(mkUser.status, 200);
  const loginUser = await h.req('POST', '/api/login/password', {
    body: { name: 'member', password: mkUser.body.password },
  });
  assert.equal(loginUser.status, 200);
  const userCookie = loginUser.cookie;

  // Admin and normal user both see 126 built-in items; only admin has canManage: true, both have canAdd: true
  const adminList = await h.req('GET', '/api/equipment', { cookie: adminCookie });
  assert.equal(adminList.status, 200);
  assert.equal(adminList.body.builtinCount, 126);
  assert.equal(adminList.body.customCount, 0);
  assert.equal(adminList.body.allTotal, 126);
  assert.equal(adminList.body.canManage, true);
  assert.equal(adminList.body.canAdd, true);
  assert.equal(adminList.body.bodyParts.length, 11);
  assert.ok(adminList.body.items.every(i => Array.isArray(i.bodyParts) && i.bodyParts.length > 0));

  const userList = await h.req('GET', '/api/equipment', { cookie: userCookie });
  assert.equal(userList.status, 200);
  assert.equal(userList.body.builtinCount, 126);
  assert.equal(userList.body.canManage, false);
  assert.equal(userList.body.canAdd, true);

  // Query filtering
  const zhSearch = await h.req('GET', '/api/equipment?q=' + encodeURIComponent('哑铃'), { cookie: userCookie });
  assert.equal(zhSearch.status, 200);
  assert.ok(zhSearch.body.items.some(i => i.enName === 'dumbbell'));

  const enSearch = await h.req('GET', '/api/equipment?q=dumbbell', { cookie: userCookie });
  assert.equal(enSearch.status, 200);
  assert.ok(enSearch.body.items.some(i => i.enName === 'dumbbell'));

  const machines = await h.req('GET', '/api/equipment?category=machine', { cookie: userCookie });
  assert.equal(machines.status, 200);
  assert.equal(machines.body.total, 27);
  assert.ok(machines.body.items.every(i => i.category === 'machine'));

  // Multi-body-part classification & faceted filtering
  const chestEq = await h.req('GET', '/api/equipment?bodyPart=chest', { cookie: userCookie });
  assert.equal(chestEq.status, 200);
  const chestIds = new Set(chestEq.body.items.map(i => i.id));
  assert.ok(chestIds.has('bi_dumbbell'));
  assert.ok(chestIds.has('bi_mk-chest-press'));
  assert.ok(chestIds.has('bi_mk-assisted-pullup'));
  assert.ok(chestIds.has('bi_ext-swiss-bar'));
  assert.ok(!chestIds.has('bi_mk-calf-raise'));

  const backEq = await h.req('GET', '/api/equipment?bodyPart=back', { cookie: userCookie });
  assert.equal(backEq.status, 200);
  const backIds = new Set(backEq.body.items.map(i => i.id));
  assert.ok(backIds.has('bi_dumbbell'));
  assert.ok(backIds.has('bi_mk-assisted-pullup'));

  const chestMachines = await h.req('GET', '/api/equipment?category=machine&bodyPart=chest', { cookie: userCookie });
  assert.equal(chestMachines.status, 200);
  assert.ok(chestMachines.body.items.length > 0);
  assert.ok(chestMachines.body.items.every(i => i.category === 'machine' && i.bodyParts.includes('chest')));
  const chestPress = chestMachines.body.items.find(i => i.id === 'bi_mk-chest-press');
  assert.deepEqual(chestPress.bodyParts, ['chest']);

  const tibBar = (await h.req('GET', '/api/equipment/bi_ext-tib-bar', { cookie: userCookie })).body.item;
  assert.deepEqual(tibBar.bodyParts, ['lower legs']);

  // Invalid bodyParts rejected
  assert.equal((await h.req('POST', '/api/equipment', {
    cookie: adminCookie,
    body: { name: 'BadBP1', bodyParts: 'chest' },
  })).status, 400);
  assert.equal((await h.req('POST', '/api/equipment', {
    cookie: adminCookie,
    body: { name: 'BadBP2', bodyParts: ['wings'] },
  })).status, 400);

  // Built-in media served with sandbox CSP and nosniff
  const svgRes = await h.req('GET', '/api/equipment/media/dumbbell.svg', { cookie: userCookie });
  assert.equal(svgRes.status, 200);
  assert.match(svgRes.headers.get('content-type') || '', /image\/svg\+xml/);
  assert.equal(svgRes.headers.get('x-content-type-options'), 'nosniff');
  assert.match(svgRes.headers.get('content-security-policy') || '', /sandbox/);
  assert.match(svgRes.body, /<svg/);

  // Bad / missing media paths refused
  assert.ok([400, 404].includes((await h.req('GET', '/api/equipment/media/..%2Fdb.json', { cookie: userCookie })).status));
  assert.equal((await h.req('GET', '/api/equipment/media/does-not-exist.svg', { cookie: userCookie })).status, 404);

  // Normal user can add shared equipment; duplicate name returns 409 with existing item
  const userCreated = await h.req('POST', '/api/equipment', {
    cookie: userCookie,
    body: { name: '共享钟摆架', enName: 'Shared Pendulum' },
  });
  assert.equal(userCreated.status, 201);
  const adminSeesUserItem = await h.req('GET', '/api/equipment?source=custom', { cookie: adminCookie });
  assert.ok(adminSeesUserItem.body.items.some(i => i.id === userCreated.body.item.id));
  const dupRes = await h.req('POST', '/api/equipment', {
    cookie: adminCookie,
    body: { name: 'shared pendulum' },
  });
  assert.equal(dupRes.status, 409);
  assert.equal(dupRes.body.code, 'duplicate');
  assert.equal(dupRes.body.item.id, userCreated.body.item.id);
  // Clean up so later customCount assertions stay at 3
  assert.equal((await h.req('DELETE', `/api/equipment/${userCreated.body.item.id}`, { cookie: adminCookie })).status, 200);

  // Admin usage endpoint is strictly admin-only
  assert.equal((await h.req('GET', '/api/admin/equipment/usage')).status, 401);
  assert.equal((await h.req('GET', '/api/admin/equipment/usage', { cookie: userCookie })).status, 403);
  const usageRes = await h.req('GET', '/api/admin/equipment/usage', { cookie: adminCookie });
  assert.equal(usageRes.status, 200);
  assert.equal(usageRes.body.hourlyLimit, 20);
  assert.equal(usageRes.body.totals.requests, 0);

  // Malicious SVG & invalid magic bytes rejected
  assert.equal((await h.req('POST', '/api/equipment', {
    cookie: adminCookie,
    body: { name: 'Evil', image: { mime: 'image/svg+xml', data: EVIL_SVG_B64 } },
  })).status, 400);
  assert.equal((await h.req('POST', '/api/equipment', {
    cookie: adminCookie,
    body: { name: 'Evil2', image: { mime: 'image/svg+xml', data: ONLOAD_SVG_B64 } },
  })).status, 400);
  assert.equal((await h.req('POST', '/api/equipment', {
    cookie: adminCookie,
    body: { name: 'FakePng', image: { mime: 'image/png', data: CLEAN_SVG_B64 } },
  })).status, 400);

  // Admin creates item without image (with multi bodyParts deduplicated & ordered)
  const createdNoImg = await h.req('POST', '/api/equipment', {
    cookie: adminCookie,
    body: {
      name: '自定义拉力器',
      enName: 'Custom Puller',
      category: 'other',
      bodyParts: ['upper arms', 'chest', 'chest'],
      aliases: '拉力器, Puller',
      description: '测试器械',
    },
  });
  assert.equal(createdNoImg.status, 201);
  assert.equal(createdNoImg.body.item.builtin, false);
  assert.equal(createdNoImg.body.item.image, null);
  assert.deepEqual(createdNoImg.body.item.aliases, ['拉力器', 'Puller']);
  assert.deepEqual(createdNoImg.body.item.bodyParts, ['chest', 'upper arms']);

  const customChest = await h.req('GET', '/api/equipment?bodyPart=chest', { cookie: userCookie });
  assert.ok(customChest.body.items.some(i => i.id === createdNoImg.body.item.id));
  const customArms = await h.req('GET', '/api/equipment?bodyPart=' + encodeURIComponent('upper arms'), { cookie: userCookie });
  assert.ok(customArms.body.items.some(i => i.id === createdNoImg.body.item.id));

  // Admin creates item with valid PNG
  const createdPng = await h.req('POST', '/api/equipment', {
    cookie: adminCookie,
    body: { name: '自定义哈克架', category: 'machine', image: { mime: 'image/png', data: `data:image/png;base64,${TINY_PNG_B64}` } },
  });
  assert.equal(createdPng.status, 201);
  assert.ok(createdPng.body.item.image?.endsWith('.png'));

  // Admin creates item with valid clean SVG
  const createdSvg = await h.req('POST', '/api/equipment', {
    cookie: adminCookie,
    body: { name: '自定义平衡环', category: 'specialty', image: { mime: 'image/svg+xml', data: CLEAN_SVG_B64 } },
  });
  assert.equal(createdSvg.status, 201);
  assert.ok(createdSvg.body.item.image?.endsWith('.svg'));

  // Both PNG & SVG images served
  const pngGet = await h.req('GET', createdPng.body.item.image, { cookie: userCookie });
  assert.equal(pngGet.status, 200);
  assert.match(pngGet.headers.get('content-type') || '', /image\/png/);

  const customSvgGet = await h.req('GET', createdSvg.body.item.image, { cookie: userCookie });
  assert.equal(customSvgGet.status, 200);
  assert.match(customSvgGet.headers.get('content-type') || '', /image\/svg\+xml/);

  // Normal user sees all 3 shared custom items via source=custom
  const customOnly = await h.req('GET', '/api/equipment?source=custom', { cookie: userCookie });
  assert.equal(customOnly.status, 200);
  assert.equal(customOnly.body.total, 3);
  assert.equal(customOnly.body.customCount, 3);

  // Single-item GET for built-in eq, built-in ids, and missing id
  const dbItem = await h.req('GET', '/api/equipment/bi_dumbbell', { cookie: userCookie });
  assert.equal(dbItem.status, 200);
  assert.equal(dbItem.body.item.matchType, 'eq');
  assert.equal(dbItem.body.item.catalogueKey, 'dumbbell');
  assert.equal(dbItem.body.item.exerciseCount, 757);
  assert.equal(dbItem.body.canManage, false);

  const ropeItem = await h.req('GET', '/api/equipment/bi_att-triceps-rope', { cookie: userCookie });
  assert.equal(ropeItem.status, 200);
  assert.equal(ropeItem.body.item.matchType, 'ids');
  assert.ok(ropeItem.body.item.exerciseIds.length > 0);
  assert.equal(ropeItem.body.item.exerciseCount, ropeItem.body.item.exerciseIds.length);

  // Regression checks for audited equipment -> exercise mappings
  const ezItem = (await h.req('GET', '/api/equipment/bi_att-ez-attachment', { cookie: userCookie })).body.item;
  assert.equal(ezItem.exerciseCount, 7);
  assert.ok(ezItem.exerciseIds.includes('9492'));
  assert.ok(!ezItem.exerciseIds.includes('0241'));
  assert.ok(!ezItem.exerciseIds.includes('2954'));

  const headItem = (await h.req('GET', '/api/equipment/bi_sub-head-harness', { cookie: userCookie })).body.item;
  assert.equal(headItem.exerciseCount, 7);
  assert.ok(!headItem.exerciseIds.includes('3860'));
  assert.ok(!headItem.exerciseIds.includes('6072'));

  const chainsItem = (await h.req('GET', '/api/equipment/bi_miss-chains', { cookie: userCookie })).body.item;
  assert.ok(!chainsItem.exerciseIds.includes('6793'));

  const stoneItem = (await h.req('GET', '/api/equipment/bi_sub-atlas-stone', { cookie: userCookie })).body.item;
  assert.ok(stoneItem.exerciseIds.includes('2724'));
  assert.ok(stoneItem.exerciseIds.includes('2722'));

  const rackItem = (await h.req('GET', '/api/equipment/bi_st-power-rack', { cookie: userCookie })).body.item;
  assert.ok(!rackItem.exerciseIds.includes('1165'));

  const slantItem = (await h.req('GET', '/api/equipment/bi_miss-slant-board', { cookie: userCookie })).body.item;
  assert.ok(!slantItem.exerciseIds.includes('4581'));

  const ladderItem = (await h.req('GET', '/api/equipment/bi_ext-agility-ladder', { cookie: userCookie })).body.item;
  assert.ok(ladderItem.exerciseIds.includes('5972'));
  assert.ok(ladderItem.exerciseIds.includes('5973'));

  const camberedItem = (await h.req('GET', '/api/equipment/bi_ext-cambered-bar', { cookie: userCookie })).body.item;
  assert.ok(camberedItem.exerciseIds.includes('0248'));

  const vikingItem = (await h.req('GET', '/api/equipment/bi_ext-viking-press', { cookie: userCookie })).body.item;
  assert.ok(vikingItem.exerciseIds.includes('2719'));

  const slamItem = (await h.req('GET', '/api/equipment/bi_ext-slam-ball', { cookie: userCookie })).body.item;
  assert.ok(!slamItem.exerciseIds.includes('0255'));
  assert.ok(slamItem.exerciseIds.includes('2458'));
  assert.ok(slamItem.exerciseIds.includes('1354'));

  assert.equal((await h.req('GET', '/api/equipment/bi_unknown', { cookie: userCookie })).status, 404);
  assert.equal((await h.req('GET', '/api/equipment/bi_dumbbell')).status, 401);

  // Admin PATCH exerciseIds on custom item; normal user & built-in refused
  assert.equal((await h.req('PATCH', `/api/equipment/${createdNoImg.body.item.id}`, {
    cookie: userCookie,
    body: { exerciseIds: ['0025'] },
  })).status, 403);
  assert.equal((await h.req('PATCH', '/api/equipment/bi_dumbbell', {
    cookie: adminCookie,
    body: { exerciseIds: ['0025'] },
  })).status, 404);

  const patched = await h.req('PATCH', `/api/equipment/${createdNoImg.body.item.id}`, {
    cookie: adminCookie,
    body: { exerciseIds: ['0025', '0043', '0025'], bodyParts: ['back', 'shoulders'] },
  });
  assert.equal(patched.status, 200);
  assert.deepEqual(patched.body.item.exerciseIds, ['0025', '0043']);
  assert.equal(patched.body.item.exerciseCount, 2);
  assert.deepEqual(patched.body.item.bodyParts, ['back', 'shoulders']);

  // Persistence check with fresh store instance
  const reloadedStore = createEquipmentStore({ dir: h.dataDir });
  const reloaded = reloadedStore.list({ source: 'custom' });
  assert.equal(reloaded.total, 3);
  assert.deepEqual(reloadedStore.get(createdNoImg.body.item.id)?.exerciseIds, ['0025', '0043']);
  assert.deepEqual(reloadedStore.get(createdNoImg.body.item.id)?.bodyParts, ['back', 'shoulders']);

  // Normal user cannot delete; built-in cannot be deleted
  assert.equal((await h.req('DELETE', `/api/equipment/${createdPng.body.item.id}`, { cookie: userCookie })).status, 403);
  assert.equal((await h.req('DELETE', '/api/equipment/bi_dumbbell', { cookie: adminCookie })).status, 404);

  // Admin deletes PNG item and its image file is cleaned up
  const pngFile = path.basename(createdPng.body.item.image);
  const pngPath = path.join(h.dataDir, 'equipment-media', pngFile);
  assert.equal(fs.existsSync(pngPath), true);

  const delRes = await h.req('DELETE', `/api/equipment/${createdPng.body.item.id}`, { cookie: adminCookie });
  assert.equal(delRes.status, 200);
  assert.equal(fs.existsSync(pngPath), false);

  const afterDel = await h.req('GET', '/api/equipment?source=custom', { cookie: adminCookie });
  assert.equal(afterDel.body.total, 2);
});
