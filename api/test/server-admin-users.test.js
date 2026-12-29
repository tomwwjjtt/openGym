/* End-to-end verification of the new authentication system:
   1. First user on an empty instance is admin/owner (default, no env flags needed).
   2. Public self-registration & guest mode are closed after the first user exists.
   3. Password rule requires 10+ chars with digits, upper/lower letters, and punctuation.
   4. Admin creates users with a 10-char random password, renames them, and resets passwords;
      users can change their own password anytime; ordinary users are strictly isolated. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundPort } from './helpers.mjs';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = crypto.randomBytes(32).toString('hex');
const ORIGIN = 'http://localhost:8080';

async function startDefaultServer(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-adm-'));
  fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 });
  const env = { ...process.env };
  delete env.FIRST_USER_ADMIN;
  delete env.PASSWORD_LOGIN;
  delete env.ALLOW_GUEST;
  delete env.PUBLIC_SIGNUP;
  delete env.INVITE_ONLY;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, PORT: '0', DATA_DIR: dataDir, ORIGIN, RP_ID: 'localhost', TRUST_PROXY: '1', AUDIT_LOG: '1' }
  });
  const h = { api: '', log: '', dataDir };
  child.stdout.on('data', d => h.log += d);
  child.stderr.on('data', d => h.log += d);
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dataDir, { recursive: true, force: true }); });
  h.api = `http://127.0.0.1:${await boundPort(child, () => h.log)}`;
  h.req = async (method, p, { body, cookie, ip = '198.51.100.1' } = {}) => {
    const r = await fetch(`${h.api}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', 'X-Forwarded-For': ip, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const setCookie = r.headers.getSetCookie().find(c => c.startsWith('gymsid=') && !c.startsWith('gymsid=;'));
    return { status: r.status, body: await r.json(), cookie: setCookie ? setCookie.split(';')[0] : null };
  };
  return h;
}

const assertStrong10 = pw => {
  assert.equal(pw.length, 10, `expected 10 chars, got ${pw}`);
  assert.match(pw, /[0-9]/);
  assert.match(pw, /[a-z]/);
  assert.match(pw, /[A-Z]/);
  assert.match(pw, /[\p{P}\p{S}]/u);
};

test('first user is admin, public signup & guest close, admin manages users, and data is isolated', async t => {
  const h = await startDefaultServer(t);

  // 1. Empty instance defaults: guest off, password login on, registration open solely for user #1.
  const cfg0 = await h.req('GET', '/api/config');
  assert.equal(cfg0.body.allow_guest, false);
  assert.equal(cfg0.body.password_login, true);
  assert.equal(cfg0.body.registration_closed, undefined);

  // Weak password rejected even on user #1.
  const weak1 = await h.req('POST', '/api/register/password', { body: { name: 'owner', password: 'alllowercase1!' }, ip: '198.51.100.2' });
  assert.equal(weak1.status, 400);
  assert.equal(weak1.body.code, 'weak-password');

  const first = await h.req('POST', '/api/register/password', { body: { name: 'owner', password: 'Own3r!PassWord' }, ip: '198.51.100.3' });
  assert.equal(first.status, 200);
  assert.equal(first.body.user.admin, true);
  assert.equal(first.body.user.owner, true);
  const adminCookie = first.cookie;

  // 2. Public registration closes immediately after user #1 exists.
  const cfg1 = await h.req('GET', '/api/config');
  assert.equal(cfg1.body.allow_guest, false);
  assert.equal(cfg1.body.registration_closed, true);

  const blockedPw = await h.req('POST', '/api/register/password', { body: { name: 'intruder', password: 'Str0ng!Pass1' }, ip: '198.51.100.4' });
  assert.equal(blockedPw.status, 403);
  assert.equal(blockedPw.body.code, 'registration-closed');

  const blockedPk = await h.req('POST', '/api/register/options', { body: { name: 'intruder' }, ip: '198.51.100.5' });
  assert.equal(blockedPk.status, 403);
  assert.equal(blockedPk.body.code, 'registration-closed');

  // 3. Admin creates alice (default random 10-char password) and bob.
  const mkAlice = await h.req('POST', '/api/admin/users/new', { body: { name: 'alice' }, cookie: adminCookie });
  assert.equal(mkAlice.status, 200);
  assert.equal(mkAlice.body.user.admin, false);
  assertStrong10(mkAlice.body.password);

  const mkBob = await h.req('POST', '/api/admin/users/new', { body: { name: 'bob' }, cookie: adminCookie });
  assert.equal(mkBob.status, 200);
  assertStrong10(mkBob.body.password);

  // 4. Alice logs in with her initial 10-char random password, cannot access admin routes.
  const aliceLogin = await h.req('POST', '/api/login/password', { body: { name: 'alice', password: mkAlice.body.password }, ip: '198.51.100.6' });
  assert.equal(aliceLogin.status, 200);
  assert.equal((await h.req('GET', '/api/admin/users', { cookie: aliceLogin.cookie })).status, 403);
  assert.equal((await h.req('POST', '/api/admin/users/new', { body: { name: 'mallory' }, cookie: aliceLogin.cookie })).status, 403);

  // 5. Alice changes her password: weak passwords fail, valid password succeeds.
  const badChange1 = await h.req('POST', '/api/account/password', {
    body: { current: mkAlice.body.password, next: 'nouppercase1!' }, cookie: aliceLogin.cookie, ip: '198.51.100.6'
  });
  assert.equal(badChange1.status, 400);
  assert.equal(badChange1.body.code, 'weak-password');

  const badChange2 = await h.req('POST', '/api/account/password', {
    body: { current: mkAlice.body.password, next: 'NoPunctHere123' }, cookie: aliceLogin.cookie, ip: '198.51.100.6'
  });
  assert.equal(badChange2.status, 400);
  assert.equal(badChange2.body.code, 'weak-password');

  const okChange = await h.req('POST', '/api/account/password', {
    body: { current: mkAlice.body.password, next: 'Al1ce!NewPass' }, cookie: aliceLogin.cookie, ip: '198.51.100.6'
  });
  assert.equal(okChange.status, 200);
  const aliceCookie = okChange.cookie;

  // 6. Admin directly resets bob to a new 10-char random password and renames bob -> bobby.
  const resetBob = await h.req('POST', '/api/admin/user/password-reset', {
    body: { id: mkBob.body.user.id, direct: true }, cookie: adminCookie
  });
  assert.equal(resetBob.status, 200);
  assertStrong10(resetBob.body.password);

  const renameBob = await h.req('POST', '/api/admin/user/rename', {
    body: { id: mkBob.body.user.id, name: 'bobby' }, cookie: adminCookie
  });
  assert.equal(renameBob.status, 200);
  assert.equal(renameBob.body.name, 'bobby');

  const oldBobLogin = await h.req('POST', '/api/login/password', { body: { name: 'bobby', password: mkBob.body.password }, ip: '198.51.100.7' });
  assert.equal(oldBobLogin.status, 401);
  const bobLogin = await h.req('POST', '/api/login/password', { body: { name: 'bobby', password: resetBob.body.password }, ip: '198.51.100.8' });
  assert.equal(bobLogin.status, 200);
  const bobCookie = bobLogin.cookie;

  // 7. Data isolation between ordinary users.
  assert.equal((await h.req('PUT', '/api/data', {
    cookie: aliceCookie, body: { state: { workouts: [{ id: 'wa', d: '2026-12-20', name: 'Alice Push' }], routines: [] }, baseRev: 0 }
  })).status, 200);
  assert.equal((await h.req('PUT', '/api/data', {
    cookie: bobCookie, body: { state: { workouts: [{ id: 'wb', d: '2026-12-21', name: 'Bob Pull' }], routines: [] }, baseRev: 0 }
  })).status, 200);

  const aliceData = await h.req('GET', '/api/data', { cookie: aliceCookie });
  const bobData = await h.req('GET', '/api/data', { cookie: bobCookie });
  assert.deepEqual(aliceData.body.state.workouts.map(w => w.name), ['Alice Push']);
  assert.deepEqual(bobData.body.state.workouts.map(w => w.name), ['Bob Pull']);
});
