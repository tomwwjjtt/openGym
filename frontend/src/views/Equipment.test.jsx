// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import Modals from '../components/Modals.jsx'
import Equipment from './Equipment.jsx'

const navMock = vi.hoisted(() => vi.fn())
const apiMock = vi.hoisted(() => vi.fn())

vi.mock('react-router-dom', () => ({
  useNavigate: () => navMock,
}))

vi.mock('../lib/api.js', async importOriginal => ({
  ...await importOriginal(),
  api: apiMock,
}))

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root, originalS

import { EQUIPMENT_BODY_PARTS, clearEquipmentCatalogCache } from '../lib/equipment-api.js'

const makeList = (items, { canManage = false, customCount = 0 } = {}) => ({
  items,
  total: items.length,
  allTotal: 126 + customCount,
  builtinCount: 126,
  customCount,
  categories: [
    { id: 'core', count: items.filter(i => i.category === 'core').length },
    { id: 'machine', count: items.filter(i => i.category === 'machine').length },
    { id: 'accessory', count: 0 },
    { id: 'attachment', count: 0 },
    { id: 'specialty', count: 0 },
    { id: 'extension', count: 0 },
    { id: 'other', count: items.filter(i => i.category === 'other').length },
  ],
  bodyParts: EQUIPMENT_BODY_PARTS.map(id => ({
    id,
    count: items.filter(i => (i.bodyParts || []).includes(id)).length,
  })),
  canManage,
})

const DUMBBELL = {
  id: 'bi_dumbbell',
  name: '哑铃',
  enName: 'dumbbell',
  category: 'core',
  bodyParts: ['chest', 'back', 'shoulders', 'upper arms'],
  catalogueKey: 'dumbbell',
  matchType: 'eq',
  exerciseIds: [],
  exerciseCount: 757,
  description: 'Free weights',
  aliases: [],
  image: '/api/equipment/media/dumbbell.svg',
  builtin: true,
}

const CUSTOM_EQ = {
  id: 'eq_0123456789abcdef',
  name: 'Custom Cable Tower',
  enName: 'Cable Tower',
  category: 'machine',
  bodyParts: ['chest', 'back'],
  catalogueKey: '',
  matchType: 'ids',
  exerciseIds: [],
  exerciseCount: 0,
  description: 'Added by admin',
  aliases: ['Tower'],
  image: null,
  builtin: false,
}

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

beforeEach(() => {
  apiMock.mockReset()
  navMock.mockReset()
  clearEquipmentCatalogCache()
  originalS = useStore.getState().S
  useStore.setState({ S: structuredClone(DEF) })
  useUI.setState({ sheets: [] })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  vi.useRealTimers()
  act(() => root.unmount())
  host.remove()
  useStore.setState({ S: originalS })
  useUI.setState({ sheets: [] })
})

describe('Equipment view', () => {
  it('queries /api/equipment, hides Add for regular users, sends search/category params, and navigates on card click', async () => {
    vi.useFakeTimers()
    apiMock.mockResolvedValue(makeList([DUMBBELL], { canManage: false }))

    act(() => { root.render(<><Equipment /><Modals /></>) })
    await flush()

    expect(apiMock).toHaveBeenCalledWith('/api/equipment', expect.any(Object))
    expect(host.querySelector('[data-eq-add]')).toBeNull()
    expect(host.querySelector('[data-eq-usage]')).toBeNull()
    expect(host.querySelector('[data-eq-gym-bar] [data-eq-scan]')).toBeTruthy()
    expect(host.textContent).toContain('dumbbell')
    // Card renders up to 3 body part tags + overflow count
    const bpTags = host.querySelector('.eq-card .eq-bps')
    expect(bpTags).toBeTruthy()
    expect(bpTags.querySelectorAll('.tag').length).toBe(3)
    expect(bpTags.textContent).toContain('+1')

    // Click card -> navigates to /equipment/bi_dumbbell
    act(() => host.querySelector('.eq-card-btn').click())
    expect(navMock).toHaveBeenCalledWith('/equipment/bi_dumbbell', {
      state: { item: DUMBBELL, canManage: false },
    })

    // Click body part chip -> sends bodyPart param, clicking again clears it
    const chestChip = [...host.querySelectorAll('[data-eq-bp-filters] button')].find(b => b.textContent.includes('Chest'))
    expect(chestChip).toBeTruthy()
    act(() => chestChip.click())
    await flush()
    expect(apiMock).toHaveBeenCalledWith('/api/equipment?bodyPart=chest', expect.any(Object))

    // Click category chip -> combines with bodyPart
    const machineChip = [...host.querySelectorAll('.chips button')].find(b => b.textContent.includes('Fixed machines'))
    expect(machineChip).toBeTruthy()
    act(() => machineChip.click())
    await flush()
    expect(apiMock).toHaveBeenCalledWith('/api/equipment?category=machine&bodyPart=chest', expect.any(Object))

    // Type search text and flush debounce
    const input = host.querySelector('.search input')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    act(() => {
      setter.call(input, 'dumb')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { vi.advanceTimersByTime(200) })
    await flush()
    expect(apiMock).toHaveBeenCalledWith('/api/equipment?q=dumb&category=machine&bodyPart=chest', expect.any(Object))

    // Toggle body part chip off
    act(() => chestChip.click())
    await flush()
    expect(apiMock).toHaveBeenCalledWith('/api/equipment?q=dumb&category=machine', expect.any(Object))
  })

  it('allows admins to add custom equipment with multiple body parts', async () => {
    apiMock.mockImplementation((url, opts) => {
      if (opts?.method === 'POST') return Promise.resolve({ item: CUSTOM_EQ })
      return Promise.resolve(makeList([CUSTOM_EQ, DUMBBELL], { canManage: true, customCount: 1 }))
    })

    act(() => { root.render(<><Equipment /><Modals /></>) })
    await flush()

    const addBtn = host.querySelector('[data-eq-add]')
    expect(addBtn).toBeTruthy()
    expect(host.querySelector('[data-eq-usage]')).toBeTruthy()
    expect(host.querySelector('[data-eq-gym-bar] [data-eq-scan]')).toBeTruthy()

    act(() => addBtn.click())
    await flush()
    const nameInput = host.querySelector('.eq-form input')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    act(() => {
      setter.call(nameInput, 'Custom Cable Tower')
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const formButtons = [...host.querySelectorAll('.eq-form fieldset button')]
    const pickChest = formButtons.find(b => b.textContent === 'Chest')
    const pickBack = formButtons.find(b => b.textContent === 'Back')
    expect(pickChest).toBeTruthy()
    expect(pickBack).toBeTruthy()
    act(() => { pickChest.click(); pickBack.click() })
    const form = host.querySelector('.eq-form')
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    await flush()

    const postCall = apiMock.mock.calls.find(c => c[1]?.method === 'POST')
    expect(postCall).toBeTruthy()
    expect(postCall[0]).toBe('/api/equipment')
    const posted = JSON.parse(postCall[1].body)
    expect(posted.name).toBe('Custom Cable Tower')
    expect(posted.bodyParts).toEqual(['chest', 'back'])
  })

  it('lets users toggle equipment into My gym, filter by My gym, and clear all selections', async () => {
    apiMock.mockResolvedValue(makeList([DUMBBELL, CUSTOM_EQ], { canManage: false, customCount: 1 }))

    act(() => { root.render(<><Equipment /><Modals /></>) })
    await flush()

    const bar = host.querySelector('[data-eq-gym-bar]')
    expect(bar).toBeTruthy()
    expect(bar.textContent).toContain('Not set')

    const toggleDb = host.querySelector('[data-eq-gym-toggle="bi_dumbbell"]')
    expect(toggleDb).toBeTruthy()
    expect(toggleDb.getAttribute('aria-pressed')).toBe('false')

    await act(async () => { toggleDb.click() })
    await flush()

    expect(useStore.getState().S.equipFilterOn).toBe(true)
    expect(useStore.getState().S.equipProfiles[0].libraryIds).toEqual(['bi_dumbbell'])
    expect(toggleDb.getAttribute('aria-pressed')).toBe('true')
    expect(bar.textContent).toContain('1 selected')

    const onlyGymBtn = host.querySelector('[data-eq-only-gym]')
    expect(onlyGymBtn).toBeTruthy()
    act(() => onlyGymBtn.click())
    await flush()
    expect(host.querySelectorAll('.eq-card')).toHaveLength(1)
    expect(host.querySelector('.eq-card').textContent).toContain('dumbbell')

    const clearBtn = host.querySelector('[data-eq-gym-clear]')
    expect(clearBtn).toBeTruthy()
    act(() => clearBtn.click())
    await flush()
    expect(useStore.getState().S.equipFilterOn).toBe(false)
    expect(useStore.getState().S.equipProfiles[0].libraryIds).toEqual([])
    expect(host.querySelectorAll('.eq-card')).toHaveLength(2)
  })
})
