import { describe, expect, it } from 'vitest'
import {
  selectedLibraryIdsOf,
  isItemSelectedInProfile,
  deriveProfileFields,
  toggleGymEquipment,
  addGymEquipmentItems,
  clearGymEquipment,
} from './gym-equipment.js'
import { exAvailable } from './equipment.js'
import { buildStarterPlan } from './starter.js'
import { buildSession } from './session-builder.js'
import { EXIDX } from './exercises.ts'

const CATALOG = [
  { id: 'bi_dumbbell', matchType: 'eq', catalogueKey: 'dumbbell', category: 'core', enName: 'dumbbell' },
  { id: 'bi_barbell', matchType: 'eq', catalogueKey: 'barbell', category: 'core', enName: 'barbell' },
  { id: 'bi_leverage-machine', matchType: 'eq', catalogueKey: 'leverage machine', category: 'core', enName: 'leverage machine' },
  { id: 'bi_mk-leg-press', matchType: 'mk', catalogueKey: 'leg-press', category: 'machine', enName: 'leg press' },
  { id: 'bi_mk-leg-extension', matchType: 'mk', catalogueKey: 'leg-extension', category: 'machine', enName: 'leg extension' },
  { id: 'bi_acc-bench', matchType: 'acc', catalogueKey: 'bench', category: 'accessory', enName: 'bench' },
  { id: 'bi_acc-adjustable-bench', matchType: 'acc', catalogueKey: 'adjustable bench', category: 'accessory', enName: 'adjustable bench' },
  { id: 'bi_acc-pull-up-bar', matchType: 'acc', catalogueKey: 'pull-up bar', category: 'accessory', enName: 'pull-up bar' },
  { id: 'eq_custom1', matchType: 'ids', catalogueKey: '', category: 'other', enName: 'Custom rig' },
]

describe('gym-equipment helper', () => {
  it('derives legacy profile selections from equipment and machines', () => {
    const legacy = {
      id: 'g1',
      name: 'Legacy',
      accV: 3,
      equipment: ['dumbbell', 'bench', 'leverage machine', 'sled machine'],
      machines: ['leg-press'],
    }
    const ids = selectedLibraryIdsOf(legacy, CATALOG)
    expect(ids).toContain('bi_dumbbell')
    expect(ids).toContain('bi_acc-bench')
    expect(ids).toContain('bi_mk-leg-press')
    expect(ids).not.toContain('bi_mk-leg-extension')
    expect(ids).not.toContain('bi_leverage-machine')
    expect(isItemSelectedInProfile(legacy, CATALOG[0], CATALOG)).toBe(true)
    expect(isItemSelectedInProfile(legacy, CATALOG[4], CATALOG)).toBe(false)
  })

  it('derives equipment and machine fields accurately across eq, mk, acc, umbrella machine, and ids-only', () => {
    const withAdj = deriveProfileFields(['bi_dumbbell', 'bi_acc-adjustable-bench', 'bi_mk-leg-press'], CATALOG)
    expect(withAdj.equipment).toContain('dumbbell')
    expect(withAdj.equipment).toContain('bench')
    expect(withAdj.equipment).toContain('adjustable bench')
    expect(withAdj.equipment).toContain('leverage machine')
    expect(withAdj.equipment).toContain('sled machine')
    expect(withAdj.machines).toEqual(['leg-press'])

    const umbrella = deriveProfileFields(['bi_leverage-machine'], CATALOG)
    expect(umbrella.equipment).toEqual(['leverage machine'])
    expect(umbrella.machines).toEqual([])

    const idsOnly = deriveProfileFields(['eq_custom1'], CATALOG)
    expect(idsOnly.equipment).toEqual(['body weight'])
    expect(idsOnly.machines).toEqual([])
    expect(idsOnly.libraryIds).toEqual(['eq_custom1'])
  })

  it('toggles gym equipment, auto-creates My gym, clears stale coach equipment, preserves selections, and feeds plan generators', () => {
    const S = {
      unit: 'kg',
      routines: [],
      workouts: [],
      equipProfiles: [],
      activeEquipId: null,
      equipFilterOn: false,
      coach: { profile: { goal: 'muscle', equipment: ['barbell'] } },
    }

    const r1 = toggleGymEquipment(S, CATALOG[0], CATALOG) // dumbbell
    expect(r1.added).toBe(true)
    expect(r1.count).toBe(1)
    expect(S.equipProfiles).toHaveLength(1)
    expect(S.activeEquipId).toBe(S.equipProfiles[0].id)
    expect(S.equipFilterOn).toBe(true)
    expect(S.coach.profile.equipment).toEqual([])

    // Adding another item while passing a partial catalog preserves previous selections
    toggleGymEquipment(S, CATALOG[5], [CATALOG[5]]) // bench
    const p = S.equipProfiles[0]
    expect(p.libraryIds).toEqual(['bi_dumbbell', 'bi_acc-bench'])
    expect(p.equipment).toContain('dumbbell')
    expect(p.equipment).toContain('bench')

    // exAvailable, buildStarterPlan, and buildSession all honor the active gym
    const barbellBench = EXIDX['0025'] // barbell bench press
    const dbBench = Object.values(EXIDX).find(e => e.eq === 'dumbbell' && e.n.toLowerCase() === 'dumbbell bench press')
    expect(exAvailable(S, barbellBench)).toBe(false)
    if (dbBench) expect(exAvailable(S, dbBench)).toBe(true)

    const starter = buildStarterPlan('ppl', p.equipment, p.machines)
    const starterExIds = starter.routines.flatMap(r => r.ex.map(e => e.id))
    expect(starterExIds.every(id => exAvailable(S, EXIDX[id]))).toBe(true)

    const session = buildSession(S, { terms: ['chest'], minutes: 30, seed: 1 })
    expect(session.picks.length).toBeGreaterThan(0)
    expect(session.picks.every(pick => exAvailable(S, EXIDX[pick.id]))).toBe(true)

    // clearGymEquipment turns off filtering cleanly
    clearGymEquipment(S)
    expect(S.equipFilterOn).toBe(false)
    expect(S.equipProfiles[0].libraryIds).toEqual([])
    expect(S.equipProfiles[0].equipment).toEqual([])
  })

  it('batch-adds multiple items idempotently with addGymEquipmentItems', () => {
    const S = {
      unit: 'kg',
      routines: [],
      workouts: [],
      equipProfiles: [],
      activeEquipId: null,
      equipFilterOn: false,
      coach: { profile: { goal: 'muscle', equipment: ['barbell'] } },
    }
    const r1 = addGymEquipmentItems(S, [CATALOG[0], CATALOG[5], CATALOG[0]], CATALOG)
    expect(r1.addedCount).toBe(2)
    expect(r1.count).toBe(2)
    expect(S.equipFilterOn).toBe(true)
    expect(S.equipProfiles[0].libraryIds).toEqual(['bi_dumbbell', 'bi_acc-bench'])
    expect(S.coach.profile.equipment).toEqual([])

    const r2 = addGymEquipmentItems(S, [CATALOG[0], CATALOG[8]], [CATALOG[8]])
    expect(r2.addedCount).toBe(1)
    expect(r2.count).toBe(3)
    expect(S.equipProfiles[0].libraryIds).toEqual(['bi_dumbbell', 'bi_acc-bench', 'eq_custom1'])
    expect(S.equipProfiles[0].equipment).toContain('dumbbell')
  })
})
