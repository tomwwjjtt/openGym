import test from 'node:test';
import assert from 'node:assert/strict';
import { tempData, sampleState } from './helpers.mjs';

tempData();
const payload = await import('../coach/core/payload.js');
const { validatePlan } = await import('../coach/core/validate.js');
const { gymOf } = await import('../coach/core/context.js');
const {
  LIBRARY,
  needsPullUpBar,
  hasPullUpBar,
  pullUpBarAllows,
  benchNeedOf,
} = await import('../coach/core/library.js');
const { handleFor } = await import('../coach/handle.js');

const PULL_UP = LIBRARY.find(e => e.eq === 'body weight' && /\bpull-?up\b/i.test(e.n) && !/assisted/i.test(e.n))?.id;
const INCLINE_DB = LIBRARY.find(e => e.eq === 'dumbbell' && benchNeedOf(e.id) === 'adjustable')?.id;
const FLAT_DB = LIBRARY.find(e => e.eq === 'dumbbell' && benchNeedOf(e.id) === 'flat')?.id;
const LEG_EXT = LIBRARY.find(e => e.mk === 'leg-extension')?.id;
const LEG_PRESS = LIBRARY.find(e => e.mk === 'leg-press')?.id;
const BARBELL_BENCH = LIBRARY.find(e => e.eq === 'barbell' && /bench press/i.test(e.n))?.id;

test('pull-up bar helpers honor accV legacy compatibility', () => {
  assert.ok(PULL_UP, 'catalogue has a pull-up exercise');
  assert.equal(needsPullUpBar(PULL_UP), true);
  assert.equal(pullUpBarAllows(false, PULL_UP), false);
  assert.equal(pullUpBarAllows(true, PULL_UP), true);
  assert.equal(hasPullUpBar({}), true);
  assert.equal(hasPullUpBar({
    equipFilterOn: true,
    activeEquipId: 'legacy',
    equipProfiles: [{ id: 'legacy', name: 'Old', equipment: ['dumbbell'] }],
  }), true, 'profiles saved before accV keep pull-up bar');
  assert.equal(hasPullUpBar({
    equipFilterOn: true,
    activeEquipId: 'g1',
    equipProfiles: [{ id: 'g1', name: 'Home', accV: 3, equipment: ['dumbbell'] }],
  }), false);
  assert.equal(hasPullUpBar({
    equipFilterOn: true,
    activeEquipId: 'g1',
    equipProfiles: [{ id: 'g1', name: 'Home', accV: 3, equipment: ['dumbbell', 'pull-up bar'] }],
  }), true);
});

test('validatePlan rejects unavailable bench and pull-up bar exercises', () => {
  assert.ok(INCLINE_DB && FLAT_DB && PULL_UP);
  const inclinePlan = { routines: [{ name: 'Push', ex: [{ id: INCLINE_DB, sets: 3, reps: 10 }] }] };
  assert.equal(validatePlan(inclinePlan, { equipment: ['dumbbell'], offered: new Set(), bench: 'flat' }).ok, false);
  assert.equal(validatePlan(inclinePlan, { equipment: ['dumbbell'], offered: new Set(), bench: 'adjustable' }).ok, true);

  const flatPlan = { routines: [{ name: 'Push', ex: [{ id: FLAT_DB, sets: 3, reps: 10 }] }] };
  assert.equal(validatePlan(flatPlan, { equipment: ['dumbbell'], offered: new Set(), bench: 'none' }).ok, false);
  assert.equal(validatePlan(flatPlan, { equipment: ['dumbbell'], offered: new Set(), bench: 'flat' }).ok, true);

  const pullPlan = { routines: [{ name: 'Pull', ex: [{ id: PULL_UP, sets: 3, reps: 8 }] }] };
  assert.equal(validatePlan(pullPlan, { equipment: ['dumbbell'], offered: new Set(), noPullUpBar: true }).ok, false);
  assert.equal(validatePlan(pullPlan, { equipment: ['dumbbell'], offered: new Set(), noPullUpBar: false }).ok, true);
});

test('gymOf and payload.build carry gymLibrary items/exerciseIds without leaking gym name and isolate users', () => {
  const userA = sampleState({
    routines: [],
    workouts: [],
    equipFilterOn: true,
    activeEquipId: 'ga',
    equipProfiles: [{
      id: 'ga',
      name: 'Secret Home Gym A',
      accV: 3,
      equipment: ['dumbbell'],
      libraryIds: ['bi_dumbbell', 'bi_custom_station'],
    }],
    coach: { profile: { goal: 'muscle', daysPerWeek: 3, equipment: [] } },
  });
  const gymLibA = { items: ['Custom Station', 'Custom Station'], exerciseIds: [LEG_PRESS] };
  const gA = gymOf(userA, gymLibA);
  assert.deepEqual(gA.items, ['Custom Station']);
  assert.equal(gA.bench, 'none');
  assert.equal(gA.noPullUpBar, true);
  assert.ok(!JSON.stringify(gA).includes('Secret Home Gym A'));

  const pA = payload.build(userA, {
    handle: handleFor('user-a'),
    kind: 'create',
    gymLibrary: gymLibA,
  });
  assert.deepEqual(pA.gym.items, ['Custom Station']);
  assert.ok(pA.library.some(e => e.id === LEG_PRESS), 'extraExIds from selected gym library item are offered');
  assert.ok(!pA.library.some(e => e.id === BARBELL_BENCH), 'unavailable barbell lift excluded for user A');
  assert.ok(!pA.library.some(e => e.id === PULL_UP), 'pull-up excluded without pull-up bar');
  assert.ok(!pA.library.some(e => e.id === FLAT_DB), 'bench press excluded with bench: none');

  const userB = sampleState({
    routines: [],
    workouts: [],
    equipFilterOn: true,
    activeEquipId: 'gb',
    equipProfiles: [{
      id: 'gb',
      name: 'Commercial Gym B',
      accV: 3,
      equipment: ['barbell', 'leverage machine', 'sled machine', 'bench', 'adjustable bench', 'pull-up bar'],
      machines: ['leg-press'],
      libraryIds: ['bi_barbell', 'bi_mk-leg-press', 'bi_acc-adjustable-bench', 'bi_acc-pull-up-bar'],
    }],
    coach: { profile: { goal: 'strength', daysPerWeek: 3, equipment: [] } },
  });
  const pB = payload.build(userB, { handle: handleFor('user-b'), kind: 'create' });
  assert.ok(pB.library.some(e => LIBRARY.find(x => x.id === e.id)?.eq === 'barbell'), 'barbell lifts available for user B');
  assert.ok(!pB.library.some(e => e.id === LEG_EXT), 'unselected machine excluded for user B');
  assert.equal(pB.gym.bench, undefined, 'adjustable bench is default and omitted');
  assert.equal(pB.gym.noPullUpBar, undefined);
});

test('ids-only gym library selection falls back to body weight instead of whole catalogue', () => {
  const S = sampleState({
    routines: [],
    workouts: [],
    equipFilterOn: true,
    activeEquipId: 'g-ids',
    equipProfiles: [{
      id: 'g-ids',
      name: 'Minimal',
      accV: 3,
      equipment: [],
      libraryIds: ['bi_ext-tib-bar'],
    }],
    coach: { profile: { goal: 'general', daysPerWeek: 3, equipment: [] } },
  });
  const p = payload.build(S, { handle: handleFor('u-ids'), kind: 'create', gymLibrary: { items: ['Tib Bar'], exerciseIds: [] } });
  assert.deepEqual(p.coachProfile.equipment, ['body weight']);
  assert.ok(!p.library.some(e => LIBRARY.find(x => x.id === e.id)?.eq === 'barbell'));
});
