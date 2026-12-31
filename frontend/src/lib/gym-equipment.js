// Maps per-user selections from the Equipment Library (/equipment) onto equipProfiles
// so AI Coach, Starter Plan Chooser, Session Builder, and Library filtering share one source of truth.
import { ACC_V, newProfile, profileEquipment } from './equipment.js'
import { MACHINE_EQ, kindsForEquipment, machineFields, profileMachines } from './machine-kinds.js'
import { t } from './i18n-core.ts'

function toItemMap(catalog) {
  if (catalog instanceof Map) return catalog
  const map = new Map()
  if (Array.isArray(catalog)) {
    for (const it of catalog) {
      if (it && it.id) map.set(it.id, it)
    }
  }
  return map
}

function dedupeIds(raw) {
  const out = []
  const seen = new Set()
  for (const id of Array.isArray(raw) ? raw : []) {
    if (typeof id !== 'string' || !id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

function legacyMatches(item, eqs, mks) {
  const key = item?.catalogueKey
  if (!key) return false
  if (item.matchType === 'eq') return !MACHINE_EQ.includes(key) && eqs.includes(key)
  if (item.matchType === 'mk') return mks.includes(key)
  if (item.matchType === 'acc') return eqs.includes(key)
  return false
}

export function selectedLibraryIdsOf(profile, catalog = []) {
  if (!profile) return []
  if (Array.isArray(profile.libraryIds)) return dedupeIds(profile.libraryIds)
  const eqs = profileEquipment(profile)
  const explicitMks = profileMachines(profile)
  const mks = explicitMks.length ? explicitMks : kindsForEquipment(eqs)
  const out = []
  for (const item of toItemMap(catalog).values()) {
    if (legacyMatches(item, eqs, mks)) out.push(item.id)
  }
  return out
}

export function isItemSelectedInProfile(profile, item, catalog = []) {
  if (!profile || !item?.id) return false
  if (Array.isArray(profile.libraryIds)) return profile.libraryIds.includes(item.id)
  const eqs = profileEquipment(profile)
  const explicitMks = profileMachines(profile)
  const mks = explicitMks.length ? explicitMks : kindsForEquipment(eqs)
  if (legacyMatches(item, eqs, mks)) return true
  if (catalog && (catalog instanceof Map ? catalog.size : catalog.length)) {
    return selectedLibraryIdsOf(profile, catalog).includes(item.id)
  }
  return false
}

export function deriveProfileFields(libraryIds, catalog = []) {
  const deduped = dedupeIds(libraryIds)
  const map = toItemMap(catalog)
  const nonMachineEq = new Set()
  const explicitMachines = new Set()
  const umbrellaMachineEq = []

  for (const id of deduped) {
    const it = map.get(id)
    if (!it) continue
    const key = it.catalogueKey
    if (it.matchType === 'eq' && key) {
      if (MACHINE_EQ.includes(key)) {
        if (!umbrellaMachineEq.includes(key)) umbrellaMachineEq.push(key)
      } else {
        nonMachineEq.add(key)
      }
    } else if (it.matchType === 'mk' && key) {
      explicitMachines.add(key)
    } else if (it.matchType === 'acc' && key) {
      nonMachineEq.add(key)
      if (key === 'adjustable bench') nonMachineEq.add('bench')
    }
  }

  let equipment
  let machines = []
  if (explicitMachines.size > 0) {
    const union = new Set([...explicitMachines, ...kindsForEquipment(umbrellaMachineEq)])
    const fields = machineFields([...nonMachineEq], [...union])
    equipment = fields.equipment
    machines = fields.machines
  } else if (umbrellaMachineEq.length > 0) {
    equipment = [...nonMachineEq, ...umbrellaMachineEq]
  } else {
    equipment = [...nonMachineEq]
  }

  // Keep ids-only selections strictly filtered instead of falling back to the whole catalogue.
  if (deduped.length > 0 && equipment.length === 0) equipment = ['body weight']

  return { equipment, machines, libraryIds: deduped, accV: ACC_V }
}

export function toggleGymEquipment(S, item, catalog = []) {
  if (!S || !item?.id) return { added: false, count: 0, gymName: '' }
  S.equipProfiles = Array.isArray(S.equipProfiles) ? S.equipProfiles : []
  let p = S.equipProfiles.find(x => x && x.id === S.activeEquipId)
  if (!p) {
    p = newProfile(t('My gym'))
    S.equipProfiles.push(p)
    S.activeEquipId = p.id
  }

  const map = new Map(toItemMap(catalog))
  map.set(item.id, item)

  const cur = selectedLibraryIdsOf(p, map)
  const had = cur.includes(item.id)
  const nextIds = had ? cur.filter(id => id !== item.id) : [...cur, item.id]

  const allKnown = nextIds.every(id => map.has(id))
  if (allKnown) {
    const fields = deriveProfileFields(nextIds, map)
    p.equipment = fields.equipment
    p.libraryIds = fields.libraryIds
    p.accV = fields.accV
    if (fields.machines.length) p.machines = fields.machines
    else delete p.machines
  } else {
    // Partial catalog fallback: preserve existing equipment/machines for unseen IDs and apply only the toggled item.
    const eqSet = new Set(profileEquipment(p))
    const mkSet = new Set(profileMachines(p))
    const key = item.catalogueKey
    if (item.matchType === 'eq' && key) {
      if (had) eqSet.delete(key)
      else eqSet.add(key)
    } else if (item.matchType === 'acc' && key) {
      if (had) eqSet.delete(key)
      else {
        eqSet.add(key)
        if (key === 'adjustable bench') eqSet.add('bench')
      }
    } else if (item.matchType === 'mk' && key) {
      if (had) mkSet.delete(key)
      else mkSet.add(key)
    }
    const nextEq = [...eqSet].filter(e => !(nextIds.length > 1 && e === 'body weight' && !nextIds.includes('bi_body-weight')))
    if (mkSet.size > 0) {
      const nonMk = nextEq.filter(e => !MACHINE_EQ.includes(e))
      const fields = machineFields(nonMk, [...mkSet])
      p.equipment = fields.equipment.length ? fields.equipment : (nextIds.length ? ['body weight'] : [])
      p.machines = fields.machines
    } else {
      p.equipment = nextEq.length ? nextEq : (nextIds.length ? ['body weight'] : [])
      delete p.machines
    }
    p.libraryIds = nextIds
    p.accV = ACC_V
  }

  S.equipFilterOn = nextIds.length > 0
  if (S.coach?.profile && Array.isArray(S.coach.profile.equipment) && S.coach.profile.equipment.length > 0) {
    S.coach.profile.equipment = []
  }

  return { added: !had, count: nextIds.length, gymName: p.name }
}

export function addGymEquipmentItems(S, items, catalog = []) {
  if (!S || !Array.isArray(items) || !items.length) return { addedCount: 0, count: 0, gymName: '' }
  const validItems = items.filter(it => it && typeof it.id === 'string' && it.id)
  if (!validItems.length) return { addedCount: 0, count: 0, gymName: '' }

  S.equipProfiles = Array.isArray(S.equipProfiles) ? S.equipProfiles : []
  let p = S.equipProfiles.find(x => x && x.id === S.activeEquipId)
  if (!p) {
    p = newProfile(t('My gym'))
    S.equipProfiles.push(p)
    S.activeEquipId = p.id
  }

  const map = new Map(toItemMap(catalog))
  for (const it of validItems) map.set(it.id, it)

  const cur = selectedLibraryIdsOf(p, map)
  const curSet = new Set(cur)
  const toAdd = []
  for (const it of validItems) {
    if (!curSet.has(it.id)) {
      curSet.add(it.id)
      toAdd.push(it.id)
    }
  }
  const nextIds = toAdd.length ? [...cur, ...toAdd] : cur

  if (toAdd.length) {
    const allKnown = nextIds.every(id => map.has(id))
    if (allKnown) {
      const fields = deriveProfileFields(nextIds, map)
      p.equipment = fields.equipment
      p.libraryIds = fields.libraryIds
      p.accV = fields.accV
      if (fields.machines.length) p.machines = fields.machines
      else delete p.machines
    } else {
      const eqSet = new Set(profileEquipment(p))
      const mkSet = new Set(profileMachines(p))
      for (const id of toAdd) {
        const it = map.get(id)
        const key = it?.catalogueKey
        if (it?.matchType === 'eq' && key) eqSet.add(key)
        else if (it?.matchType === 'acc' && key) {
          eqSet.add(key)
          if (key === 'adjustable bench') eqSet.add('bench')
        } else if (it?.matchType === 'mk' && key) {
          mkSet.add(key)
        }
      }
      const nextEq = [...eqSet].filter(e => !(nextIds.length > 1 && e === 'body weight' && !nextIds.includes('bi_body-weight')))
      if (mkSet.size > 0) {
        const nonMk = nextEq.filter(e => !MACHINE_EQ.includes(e))
        const fields = machineFields(nonMk, [...mkSet])
        p.equipment = fields.equipment.length ? fields.equipment : (nextIds.length ? ['body weight'] : [])
        p.machines = fields.machines
      } else {
        p.equipment = nextEq.length ? nextEq : (nextIds.length ? ['body weight'] : [])
        delete p.machines
      }
      p.libraryIds = nextIds
      p.accV = ACC_V
    }
  }

  S.equipFilterOn = nextIds.length > 0
  if (S.coach?.profile && Array.isArray(S.coach.profile.equipment) && S.coach.profile.equipment.length > 0) {
    S.coach.profile.equipment = []
  }

  return { addedCount: toAdd.length, count: nextIds.length, gymName: p.name }
}

export function clearGymEquipment(S) {
  if (!S) return
  const p = Array.isArray(S.equipProfiles) ? S.equipProfiles.find(x => x && x.id === S.activeEquipId) : null
  if (p) {
    p.equipment = []
    p.libraryIds = []
    delete p.machines
    p.accV = ACC_V
  }
  S.equipFilterOn = false
  if (S.coach?.profile && Array.isArray(S.coach.profile.equipment) && S.coach.profile.equipment.length > 0) {
    S.coach.profile.equipment = []
  }
}
