// Client helpers for the server-wide equipment library API (/api/equipment).
import { api, appBase } from './api.js'

export const EQUIPMENT_CATEGORIES = [
  'core',
  'machine',
  'accessory',
  'attachment',
  'specialty',
  'extension',
  'other',
]

export const EQUIPMENT_BODY_PARTS = [
  'chest',
  'back',
  'shoulders',
  'upper arms',
  'lower arms',
  'waist',
  'upper legs',
  'lower legs',
  'neck',
  'full body',
  'cardio',
]

let catalogCache = null
let catalogComplete = false
let catalogPromise = null

export function getCachedCatalog() {
  return catalogCache ? new Map(catalogCache) : new Map()
}

export function seedEquipmentCatalog(items, { complete = false } = {}) {
  if (!Array.isArray(items)) return getCachedCatalog()
  const next = catalogCache ? new Map(catalogCache) : new Map()
  for (const it of items) {
    if (it && it.id) next.set(it.id, it)
  }
  catalogCache = next
  if (complete) catalogComplete = true
  return new Map(next)
}

export function clearEquipmentCatalogCache() {
  catalogCache = null
  catalogComplete = false
  catalogPromise = null
}

export function loadEquipmentCatalog({ signal } = {}) {
  if (catalogComplete && catalogCache) return Promise.resolve(new Map(catalogCache))
  if (!signal && catalogPromise) return catalogPromise.then(m => new Map(m))
  const p = fetchEquipment({ signal }).then(res => seedEquipmentCatalog(res?.items || [], { complete: true }))
  if (!signal) {
    catalogPromise = p
    p.finally(() => { if (catalogPromise === p) catalogPromise = null })
  }
  return p
}

export function fetchEquipment({ q = '', category = '', bodyPart = '', source = 'all', signal } = {}) {
  const params = new URLSearchParams()
  const qv = String(q || '').trim()
  if (qv) params.set('q', qv)
  if (category && category !== 'all') params.set('category', category)
  if (bodyPart && bodyPart !== 'all') params.set('bodyPart', bodyPart)
  if (source && source !== 'all') params.set('source', source)
  const qs = params.toString()
  return api('/api/equipment' + (qs ? `?${qs}` : ''), { signal })
}

export function fetchEquipmentItem(id, { signal } = {}) {
  return api('/api/equipment/' + encodeURIComponent(id), { signal })
}

export async function createEquipment(payload) {
  const res = await api('/api/equipment', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  clearEquipmentCatalogCache()
  return res
}

export async function updateEquipment(id, payload) {
  const res = await api('/api/equipment/' + encodeURIComponent(id), {
    method: 'PATCH',
    body: JSON.stringify(payload),
  })
  clearEquipmentCatalogCache()
  return res
}

export async function deleteEquipment(id) {
  const res = await api('/api/equipment/' + encodeURIComponent(id), {
    method: 'DELETE',
  })
  clearEquipmentCatalogCache()
  return res
}

export function equipmentImageUrl(p) {
  if (!p) return ''
  return appBase().replace(/\/$/, '') + p
}

export function recognizeEquipmentImages({ images, lang, signal } = {}) {
  return api('/api/equipment/recognize', {
    method: 'POST',
    body: JSON.stringify({ images, ...(lang ? { lang } : {}) }),
    timeout: 180000,
    signal,
  })
}

export function fetchEquipmentUsage({ signal } = {}) {
  return api('/api/admin/equipment/usage', { signal })
}
