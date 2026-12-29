// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import HomeMuscleCard from './HomeMuscleCard.jsx'
import { DEF } from '../store/useStore.js'
import { isoOf } from '../lib/format.ts'

const nav = vi.hoisted(() => vi.fn())
vi.mock('react-router-dom', () => ({ useNavigate: () => nav }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root

beforeAll(() => import('../lib/body-paths.js'))

beforeEach(() => {
  nav.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const clone = v => JSON.parse(JSON.stringify(v))

async function mount(S) {
  await act(async () => { root.render(<HomeMuscleCard S={S} />) })
  await vi.waitFor(() => expect(host.querySelectorAll('.bm-v')).toHaveLength(2))
}

describe('HomeMuscleCard', () => {
  it('renders all muscles ready (green/l1) with the 3-color legend when untrained', async () => {
    const S = { ...clone(DEF), workouts: [], bodyweight: [] }
    await mount(S)
    const legend = host.querySelector('.hm-status-legend').textContent
    expect(legend).toContain('Ready')
    expect(legend).toContain('Recovering')
    expect(legend).toContain('Fatigued')
    expect(host.querySelector('.hm-status-empty').textContent).toContain('No muscle work in this period.')
    const chest = host.querySelector('.bm-m[aria-label="Chest"]')
    expect(chest.classList.contains('l1')).toBe(true)
    expect(host.querySelectorAll('.bm-m.l2, .bm-m.l3')).toHaveLength(0)
  })

  it('colors fatigued muscles red (l3), recovering yellow (l2), and rested green (l1)', async () => {
    const now = Date.now()
    const recent = now - 3600_000          // 1h ago: heavy bench -> chest fatigued (red)
    const mid = now - 48 * 3600_000        // 48h ago: moderate squat -> quads recovering (yellow)
    const S = {
      ...clone(DEF),
      unit: 'kg',
      bodyweight: [{ d: isoOf(new Date(now)), w: 80, t: now }],
      workouts: [
        {
          id: 'w-chest',
          d: isoOf(new Date(recent)),
          start: recent,
          entries: [{
            id: '0025',
            target: { mode: 'reps', sets: 10, reps: 8 },
            sets: Array.from({ length: 10 }, () => ({ w: 80, r: 8, rir: 1, done: true })),
          }],
        },
        {
          id: 'w-legs',
          d: isoOf(new Date(mid)),
          start: mid,
          entries: [{
            id: '0043',
            target: { mode: 'reps', sets: 8, reps: 8 },
            sets: Array.from({ length: 8 }, () => ({ w: 100, r: 8, rir: 1, done: true })),
          }],
        },
      ],
    }
    await mount(S)
    const chest = host.querySelector('.bm-m[aria-label="Chest"]')
    const biceps = host.querySelector('.bm-m[aria-label="Biceps"]')
    expect(chest.classList.contains('l3')).toBe(true)
    expect(biceps.classList.contains('l1')).toBe(true)
    expect(host.querySelectorAll('.bm-m.l2').length).toBeGreaterThan(0)
    const rows = host.querySelector('[data-home-muscle-rows]')
    expect(rows).toBeTruthy()
    expect(rows.querySelector('[data-muscle-row="chest"]')).toBeTruthy()
  })

  it('selects a muscle on tap/row click, displays details, and links to /muscles', async () => {
    const now = Date.now()
    const recent = now - 3600_000
    const S = {
      ...clone(DEF),
      unit: 'kg',
      bodyweight: [{ d: isoOf(new Date(now)), w: 80, t: now }],
      workouts: [{
        id: 'w1',
        d: isoOf(new Date(recent)),
        start: recent,
        entries: [{
          id: '0025',
          target: { mode: 'reps', sets: 10, reps: 8 },
          sets: Array.from({ length: 10 }, () => ({ w: 80, r: 8, rir: 1, done: true })),
        }],
      }],
    }
    await mount(S)
    await act(async () => { host.querySelector('[data-muscle-row="chest"]').click() })
    const sel = host.querySelector('[data-selected-muscle="chest"]')
    expect(sel).toBeTruthy()
    expect(sel.textContent).toContain('Chest')
    expect(sel.textContent).toContain('Fatigued')
    expect(sel.textContent).toContain('10 sets')
    await act(async () => { sel.querySelector('.mfind').click() })
    expect(nav).toHaveBeenCalledWith('/muscles?m=chest', { state: { from: '/home' } })
  })
})
