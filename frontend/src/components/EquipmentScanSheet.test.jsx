// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { clearEquipmentCatalogCache } from '../lib/equipment-api.js'
import EquipmentScanSheet from './EquipmentScanSheet.jsx'

const apiMock = vi.hoisted(() => vi.fn())

vi.mock('../lib/api.js', async importOriginal => ({
  ...await importOriginal(),
  api: apiMock,
}))

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root, originalS, originalConfig

const DUMBBELL = {
  id: 'bi_dumbbell',
  name: '哑铃',
  enName: 'dumbbell',
  category: 'core',
  bodyParts: ['chest', 'back'],
  catalogueKey: 'dumbbell',
  matchType: 'eq',
  exerciseIds: [],
  exerciseCount: 757,
  description: '',
  aliases: [],
  image: null,
  builtin: true,
}

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
const fakeCompress = async () => ({ mime: 'image/jpeg', data: 'data:image/jpeg;base64,/9j/4AAQ', preview: 'data:image/jpeg;base64,/9j/4AAQ', size: 120 })

beforeEach(() => {
  apiMock.mockReset()
  clearEquipmentCatalogCache()
  originalS = useStore.getState().S
  originalConfig = useStore.getState().config
  useStore.setState({ S: structuredClone(DEF), config: { coach: { enabled: true } } })
  useUI.setState({ sheets: [] })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useStore.setState({ S: originalS, config: originalConfig })
})

describe('EquipmentScanSheet', () => {
  it('uploads multiple photos, splits matched/unmatched results, adds matched to My gym, and creates shared unmatched item', async () => {
    const onLibraryChanged = vi.fn()
    apiMock.mockImplementation((url, opts) => {
      if (url === '/api/equipment/recognize') {
        return Promise.resolve({
          provider: 'openai',
          model: 'gpt-4o-mini',
          imageCount: 2,
          matched: [{ equipment: DUMBBELL, confidence: 'high', imageIndexes: [0, 1] }],
          unmatched: [{
            name: '钟摆深蹲机',
            enName: 'pendulum squat machine',
            category: 'machine',
            bodyParts: ['upper legs'],
            aliases: ['钟摆蹲'],
            description: '腿部训练器械',
            confidence: 'medium',
            imageIndexes: [1],
          }],
          notes: 'Clear lighting.',
          quota: { used: 1, limit: 20, remaining: 19, resetAt: '2026-12-30T10:00:00.000Z' },
        })
      }
      if (url === '/api/equipment' && opts?.method === 'POST') {
        const body = JSON.parse(opts.body)
        return Promise.resolve({
          item: {
            id: 'eq_aaaaaaaaaaaaaaaa',
            name: body.name,
            enName: body.enName,
            category: body.category,
            bodyParts: body.bodyParts,
            catalogueKey: '',
            matchType: 'ids',
            exerciseIds: [],
            exerciseCount: 0,
            description: body.description,
            aliases: ['钟摆蹲'],
            image: null,
            builtin: false,
          },
        })
      }
      return Promise.resolve({ items: [DUMBBELL] })
    })

    act(() => { root.render(<EquipmentScanSheet close={vi.fn()} onLibraryChanged={onLibraryChanged} compress={fakeCompress} />) })
    await flush()

    const fileInput = host.querySelector('input[type="file"]')
    const f1 = new File(['a'], '1.jpg', { type: 'image/jpeg' })
    const f2 = new File(['b'], '2.jpg', { type: 'image/jpeg' })
    Object.defineProperty(fileInput, 'files', { value: [f1, f2], configurable: true })
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })) })
    await flush()
    expect(host.textContent).toContain('2 / 6 photos')

    await act(async () => { host.querySelector('[data-eq-scan-submit]').click() })
    await flush()

    expect(host.textContent).toContain('19/20')
    expect(host.querySelector('[data-eq-scan-matched]')).toBeTruthy()
    expect(host.querySelector('[data-eq-scan-unmatched]')).toBeTruthy()

    await act(async () => { host.querySelector('[data-eq-scan-add-matched]').click() })
    await flush()
    expect(useStore.getState().S.equipProfiles[0].libraryIds).toContain('bi_dumbbell')

    await act(async () => { host.querySelector('[data-eq-scan-create-one="u_0"]').click() })
    await flush()
    expect(onLibraryChanged).toHaveBeenCalled()
    expect(useStore.getState().S.equipProfiles[0].libraryIds).toContain('eq_aaaaaaaaaaaaaaaa')
  })

  it('shows friendly message on 429 rate-limited response and warns when AI is disabled', async () => {
    useStore.setState({ config: { coach: null } })
    act(() => { root.render(<EquipmentScanSheet close={vi.fn()} compress={fakeCompress} />) })
    await flush()
    expect(host.querySelector('[role="alert"]').textContent).toContain('AI provider is not configured')
    expect(host.querySelector('[data-eq-scan-submit]').disabled).toBe(true)

    useStore.setState({ config: { coach: { enabled: true } } })
    apiMock.mockRejectedValue(Object.assign(new Error('limit'), {
      status: 429,
      data: { code: 'rate-limited', used: 20, limit: 20, retryAfter: 120 },
    }))
    act(() => { root.render(<EquipmentScanSheet close={vi.fn()} compress={fakeCompress} />) })
    const fileInput = host.querySelector('input[type="file"]')
    Object.defineProperty(fileInput, 'files', { value: [new File(['a'], '1.jpg', { type: 'image/jpeg' })], configurable: true })
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })) })
    await flush()
    await act(async () => { host.querySelector('[data-eq-scan-submit]').click() })
    await flush()
    expect(host.querySelector('[role="alert"]').textContent).toContain('20/20')
  })
})
