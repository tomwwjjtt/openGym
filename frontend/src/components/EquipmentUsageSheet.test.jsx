// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _setLangState } from '../lib/i18n-core.ts'
import EquipmentUsageSheet from './EquipmentUsageSheet.jsx'

const apiMock = vi.hoisted(() => vi.fn())

vi.mock('../lib/api.js', async importOriginal => ({
  ...await importOriginal(),
  api: apiMock,
}))

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

beforeEach(() => {
  apiMock.mockReset()
  _setLangState('en', {}, null, null)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  _setLangState('en', {}, null, null)
})

describe('EquipmentUsageSheet', () => {
  it('renders totals, per-user table with 20/h quota, and recent scan metadata', async () => {
    apiMock.mockResolvedValue({
      hourlyLimit: 20,
      totals: { requests: 12, success: 11, failed: 1, images: 34, matched: 50, unmatched: 6 },
      lastHour: { requests: 4, images: 10 },
      today: { requests: 7, images: 18 },
      byUser: [{
        uid: 'u1',
        name: 'Alice',
        lastHourUsed: 20,
        hourlyLimit: 20,
        todayRequests: 20,
        totalRequests: 20,
        totalSuccess: 19,
        totalFailed: 1,
        totalImages: 40,
        lastAt: new Date().toISOString(),
      }],
      recent: [{
        at: new Date().toISOString(),
        uid: 'u1',
        userName: 'Alice',
        imageCount: 3,
        matchedCount: 5,
        unmatchedCount: 1,
        provider: 'openai',
        model: 'gpt-4o-mini',
        ms: 3000,
        outcome: 'ok',
        errorClass: null,
      }],
    })

    act(() => { root.render(<EquipmentUsageSheet close={vi.fn()} />) })
    await flush()

    expect(apiMock).toHaveBeenCalledWith('/api/admin/equipment/usage', expect.any(Object))
    expect(host.textContent).toContain('Equipment recognition usage')
    expect(host.textContent).toContain('Alice')
    expect(host.textContent).toContain('20 / 20')
    expect(host.querySelector('table caption')).toBeTruthy()
    expect(host.querySelector('table thead th[scope="col"]')).toBeTruthy()
    expect(host.querySelector('.adm-pill.bad')).toBeTruthy()
    expect(host.textContent).toContain('gpt-4o-mini')
  })
})
