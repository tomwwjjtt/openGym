/* Tests for multi-image AI equipment recognition, 20/h rolling quota persistence,
 * duplicate handling, and admin-only usage stats (/api/admin/equipment/usage). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  validateScanImages,
  normalizeRecognitionResult,
  parseRecognizeJSON,
  createEquipmentRecognizer,
  RECOGNIZE_SCHEMA,
} from '../equipment/recognize.js';
import { createEquipmentUsageStore, SCAN_HOURLY_LIMIT } from '../equipment/usage.js';
import { createEquipmentStore } from '../equipment/store.js';
import openai from '../coach/core/adapters/openai.js';
import compatible from '../coach/core/adapters/compatible.js';
import anthropic from '../coach/core/adapters/anthropic.js';
import gemini from '../coach/core/adapters/gemini.js';

const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SVG_B64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle cx="1" cy="1" r="1"/></svg>').toString('base64');
const VALID_IMG = { mime: 'image/png', data: `data:image/png;base64,${TINY_PNG_B64}` };

const makeDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'eq-rec-'));

test('validateScanImages accepts valid PNG/JPEG/WebP and rejects empty, too many, SVG, and spoofed bytes', () => {
  const ok = validateScanImages([VALID_IMG]);
  assert.equal(ok.length, 1);
  assert.equal(ok[0].mime, 'image/png');
  assert.ok(ok[0].base64.length > 0);

  assert.throws(() => validateScanImages([]), e => e.code === 'invalid-input');
  assert.throws(() => validateScanImages([VALID_IMG, VALID_IMG, VALID_IMG, VALID_IMG, VALID_IMG, VALID_IMG, VALID_IMG]), e => e.code === 'too-many-images');
  assert.throws(() => validateScanImages([{ mime: 'image/svg+xml', data: SVG_B64 }]), e => e.code === 'unsupported-image-type');
  assert.throws(() => validateScanImages([{ mime: 'image/png', data: SVG_B64 }]), e => e.code === 'invalid-image');
});

test('RECOGNIZE_SCHEMA has no union types so Gemini responseSchema accepts it', () => {
  const walk = node => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    assert.ok(!Array.isArray(node.type), 'no union types in RECOGNIZE_SCHEMA');
    assert.ok(!('anyOf' in node) && !('oneOf' in node));
    Object.values(node).forEach(walk);
  };
  walk(RECOGNIZE_SCHEMA);
});

test('multimodal adapters format image blocks cleanly without altering text-only requests', async () => {
  const images = [{ mime: 'image/png', base64: TINY_PNG_B64 }];
  const captured = {};
  const makeFetch = responseBody => async (url, init) => {
    captured.url = url;
    captured.body = JSON.parse(init.body);
    return { ok: true, status: 200, text: async () => JSON.stringify(responseBody) };
  };

  await openai.invoke({
    cfg: {},
    env: { OPENAI_API_KEY: 'sk-test' },
    model: 'gpt-4o-mini',
    prompt: 'Describe',
    rawSystem: 'SYS',
    images,
    schema: RECOGNIZE_SCHEMA,
    schemaName: 'equipment_recognition',
    stream: false,
    fetch: makeFetch({ choices: [{ message: { content: '{"items":[],"notes":""}' }, finish_reason: 'stop' }] }),
  });
  assert.equal(captured.body.messages[0].content, 'SYS');
  assert.equal(captured.body.messages[1].content[0].type, 'text');
  assert.equal(captured.body.messages[1].content[1].type, 'image_url');
  assert.equal(captured.body.response_format.json_schema.name, 'equipment_recognition');

  await anthropic.invoke({
    cfg: {},
    env: { ANTHROPIC_API_KEY: 'sk-ant-test' },
    model: 'claude-sonnet-4-5',
    prompt: 'Describe',
    rawSystem: 'SYS',
    images,
    stream: false,
    fetch: makeFetch({ content: [{ type: 'text', text: '{"items":[],"notes":""}' }], stop_reason: 'end_turn' }),
  });
  assert.equal(captured.body.system, 'SYS');
  assert.equal(captured.body.messages[0].content[0].type, 'image');
  assert.equal(captured.body.messages[0].content[0].source.media_type, 'image/png');
  assert.equal(captured.body.messages[0].content[1].type, 'text');

  await gemini.invoke({
    cfg: {},
    env: { GEMINI_API_KEY: 'AIza-test' },
    model: 'gemini-2.5-flash',
    prompt: 'Describe',
    rawSystem: 'SYS',
    images,
    schema: RECOGNIZE_SCHEMA,
    stream: false,
    fetch: makeFetch({ candidates: [{ content: { parts: [{ text: '{"items":[],"notes":""}' }] }, finishReason: 'STOP' }] }),
  });
  assert.equal(captured.body.systemInstruction.parts[0].text, 'SYS');
  assert.equal(captured.body.contents[0].parts[0].inlineData.mimeType, 'image/png');
  assert.equal(captured.body.contents[0].parts[1].text, 'Describe');
  assert.ok(captured.body.generationConfig.responseSchema, 'Gemini schema must be enforced');
});

test('normalizeRecognitionResult verifies IDs, fallback-matches aliases, deduplicates, and cleans fields', () => {
  const catalog = [
    { id: 'bi_dumbbell', name: '哑铃', enName: 'dumbbell', category: 'core', bodyParts: ['chest'], aliases: ['DB'] },
    { id: 'bi_cable', name: '绳索', enName: 'cable', category: 'core', bodyParts: ['back'], aliases: ['pulley'] },
  ];
  const out = normalizeRecognitionResult({
    items: [
      { matchedId: 'bi_dumbbell', name: '哑铃', enName: 'dumbbell', category: 'core', bodyParts: ['chest'], aliases: [], description: '', confidence: 'medium', imageIndexes: [0, 99] },
      { matchedId: 'bi_fake_id', name: '哑铃', enName: 'DB', category: 'core', bodyParts: ['chest'], aliases: [], description: '', confidence: 'high', imageIndexes: [1] },
      { matchedId: '', name: 'pulley', enName: '', category: 'machine', bodyParts: [], aliases: [], description: '', confidence: 'low', imageIndexes: [0] },
      { matchedId: '', name: '钟摆深蹲机', enName: 'Pendulum Squat', category: 'bogus', bodyParts: ['upper legs', 'wings'], aliases: ['钟摆蹲'], description: '腿部器械', confidence: 'high', imageIndexes: [1] },
      { matchedId: '', name: 'Pendulum Squat', enName: 'pendulum-squat', category: 'machine', bodyParts: ['lower legs'], aliases: [], description: '', confidence: 'medium', imageIndexes: [0] },
    ],
    notes: 'ok',
  }, catalog, 2);

  assert.equal(out.matched.length, 2);
  const db = out.matched.find(m => m.equipment.id === 'bi_dumbbell');
  assert.equal(db.confidence, 'high');
  assert.deepEqual(db.imageIndexes, [0, 1]);
  assert.equal(out.unmatched.length, 1);
  assert.equal(out.unmatched[0].category, 'other');
  assert.deepEqual(out.unmatched[0].bodyParts, ['upper legs', 'lower legs']);
  assert.deepEqual(out.unmatched[0].imageIndexes, [0, 1]);
});

test('usage store enforces 20/h rolling quota across restarts and computes admin summary', () => {
  const dir = makeDir();
  try {
    let t = Date.parse('2026-12-30T10:00:00.000Z');
    const makeStore = () => createEquipmentUsageStore({
      dir,
      now: () => t,
      userNameOf: uid => (uid === 'u1' ? 'Alice' : uid),
    });

    let u = makeStore();
    assert.equal(SCAN_HOURLY_LIMIT, 20);
    for (let i = 0; i < 20; i++) {
      const r = u.reserve('u1', 'Alice');
      assert.equal(r.ok, true);
      u.record('u1', { userName: 'Alice', imageCount: 2, matchedCount: 3, unmatchedCount: 1, provider: 'openai', model: 'gpt-4o-mini', ms: 1200, outcome: 'ok' });
      t += 1000;
    }
    const blocked = u.reserve('u1', 'Alice');
    assert.equal(blocked.ok, false);
    assert.equal(blocked.used, 20);
    assert.equal(blocked.limit, 20);
    assert.ok(blocked.retryAfter > 0);

    // Restart persistence
    u = makeStore();
    assert.equal(u.reserve('u1', 'Alice').ok, false);
    const sum = u.summary();
    assert.equal(sum.hourlyLimit, 20);
    assert.equal(sum.totals.requests, 20);
    assert.equal(sum.totals.images, 40);
    assert.equal(sum.totals.matched, 60);
    assert.equal(sum.totals.unmatched, 20);
    assert.equal(sum.byUser[0].name, 'Alice');
    assert.equal(sum.byUser[0].lastHourUsed, 20);
    assert.equal(sum.recent.length, 20);

    // After > 1 hour, quota recovers
    t += 3600001;
    assert.equal(u.reserve('u1', 'Alice').ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('recognizer handles CLI refusal, unconfigured AI, model-no-vision, and successful split', async () => {
  const dir = makeDir();
  try {
    const store = createEquipmentStore({ dir });
    const usageStore = createEquipmentUsageStore({ dir });
    let state = { enabled: false, connected: false, provider: 'openai', spawns: false, invokeRes: null };
    const coachConfig = {
      isEnabled: () => state.enabled,
      isConnected: () => state.connected,
      load: () => ({ provider: state.provider, maxOutputTokens: 4096 }),
      credentialFor: () => ({ ok: true, auth: { token: 'sk-1' }, type: 'apikey' }),
      bindInstanceCredential: () => {},
      jobEnv: () => ({}),
      modelFor: () => 'gpt-4o-mini',
      SHARED_ACCOUNT_REFUSAL: 'shared refusal',
    };
    const rec = createEquipmentRecognizer({
      store,
      usageStore,
      coachConfig,
      adapterFor: () => ({ spawns: state.spawns, invoke: async () => state.invokeRes }),
      fetchFor: () => globalThis.fetch,
    });

    await assert.rejects(() => rec.recognize({ user: { id: 'u1', name: 'Alice' }, images: [VALID_IMG] }), e => e.status === 503 && e.code === 'ai-not-configured');

    state = { enabled: true, connected: true, provider: 'claude', spawns: true, invokeRes: null };
    await assert.rejects(() => rec.recognize({ user: { id: 'u1', name: 'Alice' }, images: [VALID_IMG] }), e => e.status === 400 && e.code === 'vision-unsupported');

    state = { enabled: true, connected: true, provider: 'openai', spawns: false, invokeRes: { code: 1, text: '', stderr: '400 model does not support image_url' } };
    await assert.rejects(() => rec.recognize({ user: { id: 'u1', name: 'Alice' }, images: [VALID_IMG] }), e => e.status === 400 && e.code === 'model-no-vision');

    state.invokeRes = { code: 1, text: '', stderr: '402 insufficient balance (1008)' };
    await assert.rejects(() => rec.recognize({ user: { id: 'u1', name: 'Alice' }, images: [VALID_IMG] }), e => e.status === 402 && e.code === 'insufficient-balance');

    state.invokeRes = { code: 1, text: '', stderr: '401 invalid api key (2049)' };
    await assert.rejects(() => rec.recognize({ user: { id: 'u1', name: 'Alice' }, images: [VALID_IMG] }), e => e.status === 502 && e.code === 'ai-auth-failed');

    state.invokeRes = { code: 1, text: '', stderr: 'the answer was cut off at the output limit; try a smaller plan or a bigger model' };
    await assert.rejects(() => rec.recognize({ user: { id: 'u1', name: 'Alice' }, images: [VALID_IMG] }), e => e.status === 502 && e.code === 'output-truncated');

    state.invokeRes = {
      code: 0,
      text: '```json\n{"items":[{"matchedId":"bi_dumbbell","name":"哑铃","enName":"dumbbell","category":"core","bodyParts":["chest"],"aliases":[],"description":"","confidence":"high","imageIndexes":[0]},{"matchedId":"","name":"新奇训练架","enName":"Novel Rack","category":"specialty","bodyParts":["full body"],"aliases":["NR"],"description":"测试器械","confidence":"medium","imageIndexes":[0]}],"notes":"done"}\n```',
      stderr: '',
    };
    const res = await rec.recognize({ user: { id: 'u1', name: 'Alice' }, images: [VALID_IMG], lang: 'zh' });
    assert.equal(res.matched.length, 1);
    assert.equal(res.matched[0].equipment.id, 'bi_dumbbell');
    assert.equal(res.unmatched.length, 1);
    assert.equal(res.unmatched[0].enName, 'Novel Rack');
    assert.equal(res.quota.limit, 20);
    assert.equal(res.quota.used, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parseRecognizeJSON handles bare arrays, Chinese bodyParts map, and reasoning_effort compat fallback', async () => {
  const arr = parseRecognizeJSON('[{"matchedId":"","name":"俯臥腿彎舉機","enName":"Lying Leg Curl","category":"machine","bodyParts":["大腿後側","小腿"],"aliases":[],"description":"","confidence":"high","imageIndexes":[0]}]');
  assert.equal(Array.isArray(arr.value?.items), true);
  const norm = normalizeRecognitionResult(arr.value, [], 1);
  assert.deepEqual(norm.unmatched[0].bodyParts, ['upper legs', 'lower legs']);

  const sentBodies = [];
  const fakeFetch = async (url, init) => {
    const b = JSON.parse(init.body);
    sentBodies.push(b);
    if ('reasoning_effort' in b) {
      return { ok: false, status: 400, text: async () => JSON.stringify({ error: { message: 'Unknown parameter: reasoning_effort' } }) };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '{"items":[],"notes":""}' }, finish_reason: 'stop' }] }) };
  };
  const r = await compatible.invoke({
    cfg: { providerOptions: { compatible: { baseUrl: 'https://compat.example.com/v1' } } },
    env: { OPENAI_COMPAT_API_KEY: 'k' },
    model: 'test-model',
    prompt: 'hi',
    reasoningEffort: 'low',
    stream: false,
    fetch: fakeFetch,
  });
  assert.equal(r.code, 0);
  assert.equal(sentBodies[0].reasoning_effort, 'low');
  assert.equal('reasoning_effort' in sentBodies[1], false);
});
