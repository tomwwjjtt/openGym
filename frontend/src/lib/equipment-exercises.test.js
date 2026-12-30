import { describe, expect, it } from 'vitest'
import { exercisesForEquipment } from './equipment-exercises.js'
import { machineKindOf } from './machine-kinds.js'
import { accessoriesOf } from './equipment.js'

describe('exercisesForEquipment', () => {
  it('matches core equipment dynamically and includes user custom exercises', () => {
    const S = {
      customEx: [{ id: 'cx_1', n: 'My Dumbbell Curl', bp: 'upper arms', tg: 'biceps', eq: 'dumbbell', custom: true }],
    }
    const list = exercisesForEquipment({
      id: 'bi_dumbbell',
      matchType: 'eq',
      catalogueKey: 'dumbbell',
      builtin: true,
    }, S)
    expect(list.length).toBeGreaterThan(750)
    expect(list.every(e => e.eq === 'dumbbell')).toBe(true)
    expect(list.some(e => e.id === 'cx_1')).toBe(true)
  })

  it('matches fixed machineKind across main equipment labels', () => {
    const list = exercisesForEquipment({
      id: 'bi_mk-leg-press',
      matchType: 'mk',
      catalogueKey: 'leg-press',
      builtin: true,
    }, {})
    expect(list.length).toBe(29)
    expect(list.every(e => machineKindOf(e) === 'leg-press')).toBe(true)
  })

  it('matches required accessories (bench)', () => {
    const list = exercisesForEquipment({
      id: 'bi_acc-bench',
      matchType: 'acc',
      catalogueKey: 'bench',
      builtin: true,
    }, {})
    expect(list.length).toBeGreaterThan(400)
    expect(list.every(e => accessoriesOf(e).includes('bench'))).toBe(true)
  })

  it('matches implicit exerciseIds without duplicates', () => {
    const list = exercisesForEquipment({
      id: 'bi_miss-safety-squat-bar',
      matchType: 'ids',
      exerciseIds: ['4218', '4219', '4218'],
      builtin: true,
    }, {})
    expect(list.map(e => e.id).sort()).toEqual(['4218', '4219'])
  })

  it('matches custom equipment by linked IDs and kit tags', () => {
    const S = {
      customEx: [{ id: 'cx_swiss', n: 'Swiss Press', bp: 'chest', tg: 'pectorals', eq: 'barbell', kit: ['Swiss Bar'], custom: true }],
    }
    const list = exercisesForEquipment({
      id: 'eq_0123456789abcdef',
      name: 'Swiss Bar',
      enName: 'Football Bar',
      aliases: [],
      matchType: 'ids',
      exerciseIds: ['0025'],
      builtin: false,
    }, S)
    expect(list.map(e => e.id).sort()).toEqual(['0025', 'cx_swiss'])
  })
})
