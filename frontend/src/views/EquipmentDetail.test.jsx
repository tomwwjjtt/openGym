// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import Modals from '../components/Modals.jsx'
import { clearEquipmentCatalogCache } from '../lib/equipment-api.js'
import EquipmentDetail from './EquipmentDetail.jsx'

const apiMock = vi.hoisted(() => vi.fn())
const detailSheetMock = vi.hoisted(() => vi.fn())

vi.mock('../lib/api.js', async importOriginal => ({
  ...await importOriginal(),
  api: apiMock,
}))

vi.mock('../sheets.jsx', async importOriginal => ({
  ...await importOriginal(),
  exerciseDetailSheet: detailSheetMock,
}))

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root, router, originalS

const CUSTOM_EQ = {
  id: 'eq_0123456789abcdef',
  name: 'Custom Station',
  enName: 'Custom Station',
  category: 'other',
  bodyParts: ['chest'],
  catalogueKey: '',
  matchType: 'ids',
  exerciseIds: ['0025'],
  exerciseCount: 1,
  description: 'Admin custom station',
  aliases: [],
  image: null,
  builtin: false,
}

const DUMBBELL_EQ = {
  id: 'bi_dumbbell',
  name: '哑铃',
  enName: 'dumbbell',
  category: 'core',
  bodyParts: ['chest', 'back', 'shoulders'],
  catalogueKey: 'dumbbell',
  matchType: 'eq',
  exerciseIds: [],
  exerciseCount: 757,
  description: 'Free weights',
  aliases: [],
  image: '/api/equipment/media/dumbbell.svg',
  builtin: true,
}

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })

const mount = initialEntry => {
  router = createMemoryRouter([
    { path: '/equipment', element: <div>EQUIPMENT_LIST</div> },
    { path: '/equipment/:id', element: <><EquipmentDetail /><Modals /></> },
  ], { initialEntries: [initialEntry] })
  act(() => root.render(<RouterProvider router={router} />))
}

beforeEach(() => {
  apiMock.mockReset()
  detailSheetMock.mockReset()
  clearEquipmentCatalogCache()
  originalS = useStore.getState().S
  useStore.setState({ S: structuredClone(DEF) })
  useUI.setState({ sheets: [] })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  router?.dispose()
  host.remove()
  useStore.setState({ S: originalS })
  useUI.setState({ sheets: [] })
})

describe('EquipmentDetail view', () => {
  it('loads built-in equipment, displays linked exercises, filters by body part, and opens exercise detail', async () => {
    apiMock.mockResolvedValue({ item: DUMBBELL_EQ, canManage: false })
    mount('/equipment/bi_dumbbell')
    await flush()

    expect(apiMock).toHaveBeenCalledWith('/api/equipment/bi_dumbbell', expect.any(Object))
    expect(host.querySelector('[data-eq-bp]')).toBeNull()
    expect(host.querySelector('[data-eq-link]')).toBeNull()
    expect(host.querySelector('[data-eq-del]')).toBeNull()
    expect(host.querySelector('.eq-hero .eq-bps')?.textContent).toContain('Chest')
    expect(host.querySelector('.eq-hero .eq-bps')?.textContent).toContain('Back')
    expect(host.querySelectorAll('.item').length).toBeGreaterThan(0)

    // Filter by body part
    const chestChip = [...host.querySelectorAll('.chips button')].find(b => b.textContent.toLowerCase().includes('chest'))
    expect(chestChip).toBeTruthy()
    act(() => chestChip.click())
    await flush()
    expect(host.querySelectorAll('.item').length).toBeGreaterThan(0)

    // Tap first exercise row to open detail sheet
    act(() => host.querySelector('.item .tap-main').click())
    expect(detailSheetMock).toHaveBeenCalledTimes(1)

    // Toggle into My gym from detail header
    apiMock.mockResolvedValue({ items: [DUMBBELL_EQ] })
    const gymBtn = host.querySelector('[data-eq-gym-toggle]')
    expect(gymBtn).toBeTruthy()
    expect(gymBtn.getAttribute('aria-pressed')).toBe('false')
    await act(async () => { gymBtn.click() })
    await flush()
    expect(gymBtn.getAttribute('aria-pressed')).toBe('true')
    expect(useStore.getState().S.equipFilterOn).toBe(true)
    expect(useStore.getState().S.equipProfiles[0].libraryIds).toEqual(['bi_dumbbell'])
  })

  it('lets admins edit body parts, link exercises via PATCH, and delete custom equipment via DELETE', async () => {
    apiMock.mockImplementation((url, opts) => {
      if (opts?.method === 'PATCH') {
        const body = JSON.parse(opts.body)
        return Promise.resolve({
          item: {
            ...CUSTOM_EQ,
            ...(body.bodyParts ? { bodyParts: body.bodyParts } : {}),
            ...(body.exerciseIds ? { exerciseIds: body.exerciseIds, exerciseCount: body.exerciseIds.length } : {}),
          },
        })
      }
      if (opts?.method === 'DELETE') return Promise.resolve({ ok: true, id: CUSTOM_EQ.id })
      return Promise.resolve({ item: CUSTOM_EQ, canManage: true })
    })

    mount(`/equipment/${CUSTOM_EQ.id}`)
    await flush()

    expect(host.querySelector('[data-eq-bp]')).toBeTruthy()
    expect(host.querySelector('[data-eq-link]')).toBeTruthy()
    expect(host.querySelector('[data-eq-del]')).toBeTruthy()
    expect(host.textContent).toContain('barbell bench press')

    // Edit body parts via PATCH
    act(() => host.querySelector('[data-eq-bp]').click())
    await flush()
    const bpBtn = [...host.querySelectorAll('#modal-root .eq-form fieldset button')].find(b => b.textContent === 'Back')
    expect(bpBtn).toBeTruthy()
    act(() => bpBtn.click())
    await flush()
    const bpSaveBtn = [...host.querySelectorAll('#modal-root button')].find(b => b.textContent === 'Save')
    await act(async () => bpSaveBtn.click())
    await flush()

    const bpPatch = apiMock.mock.calls.find(c => c[1]?.method === 'PATCH' && JSON.parse(c[1].body).bodyParts)
    expect(bpPatch).toBeTruthy()
    expect(bpPatch[0]).toBe(`/api/equipment/${CUSTOM_EQ.id}`)
    expect(JSON.parse(bpPatch[1].body).bodyParts).toEqual(['chest', 'back'])

    // Open link sheet and toggle another exercise
    act(() => host.querySelector('[data-eq-link]').click())
    await flush()
    const checkboxes = [...host.querySelectorAll('.eq-pick-row input[type="checkbox"]')]
    expect(checkboxes.length).toBeGreaterThan(1)
    act(() => checkboxes[1].click())
    await flush()
    const saveBtn = [...host.querySelectorAll('#modal-root button')].find(b => b.textContent === 'Save')
    await act(async () => saveBtn.click())
    await flush()

    const patchCall = apiMock.mock.calls.find(c => c[1]?.method === 'PATCH' && JSON.parse(c[1].body).exerciseIds)
    expect(patchCall).toBeTruthy()
    expect(patchCall[0]).toBe(`/api/equipment/${CUSTOM_EQ.id}`)
    expect(JSON.parse(patchCall[1].body).exerciseIds.length).toBe(2)

    // Delete custom equipment and return to /equipment
    act(() => host.querySelector('[data-eq-del]').click())
    await flush()
    const confirmBtn = [...host.querySelectorAll('#modal-root button.danger')].find(b => b.textContent === 'Delete')
    await act(async () => confirmBtn.click())
    await flush()

    const delCall = apiMock.mock.calls.find(c => c[1]?.method === 'DELETE')
    expect(delCall).toBeTruthy()
    expect(delCall[0]).toBe(`/api/equipment/${CUSTOM_EQ.id}`)
    expect(router.state.location.pathname).toBe('/equipment')
  })
})
