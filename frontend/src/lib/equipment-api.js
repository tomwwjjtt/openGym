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

export function fetchEquipment({ q = '', category = '', source = 'all', signal } = {}) {
  const params = new URLSearchParams()
  const qv = String(q || '').trim()
  if (qv) params.set('q', qv)
  if (category && category !== 'all') params.set('category', category)
  if (source && source !== 'all') params.set('source', source)
  const qs = params.toString()
  return api('/api/equipment' + (qs ? `?${qs}` : ''), { signal })
}

export function fetchEquipmentItem(id, { signal } = {}) {
  return api('/api/equipment/' + encodeURIComponent(id), { signal })
}

export function createEquipment(payload) {
  return api('/api/equipment', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function updateEquipment(id, payload) {
  return api('/api/equipment/' + encodeURIComponent(id), {
    method: 'PATCH',
    body: JSON.stringify(payload),
  })
}

export function deleteEquipment(id) {
  return api('/api/equipment/' + encodeURIComponent(id), {
    method: 'DELETE',
  })
}

export function equipmentImageUrl(p) {
  if (!p) return ''
  return appBase().replace(/\/$/, '') + p
}
