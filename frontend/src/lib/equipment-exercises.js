// Resolves all exercises associated with an equipment library item.
// Built-in core/machine/accessory items resolve dynamically from allExercises(S) so user
// custom exercises are included automatically; implicit/custom items match by stored IDs
// plus kit/equipment name matching where applicable.
import { allExercises } from './exercises.ts'
import { accessoriesOf, kitOf } from './equipment.js'
import { machineKindOf } from './machine-kinds.js'
import { sortFavouritesFirst } from './favourites.js'

const norm = s => String(s || '').trim().toLowerCase()

export function exercisesForEquipment(item, S) {
  if (!item || typeof item !== 'object') return []
  const all = allExercises(S || {})
  const byId = new Map()
  const add = ex => { if (ex && ex.id && !byId.has(ex.id)) byId.set(ex.id, ex) }

  const key = item.catalogueKey
  if (item.matchType === 'eq' && key) {
    for (const ex of all) if (ex.eq === key) add(ex)
  } else if (item.matchType === 'mk' && key) {
    for (const ex of all) if (machineKindOf(ex) === key) add(ex)
  } else if (item.matchType === 'acc' && key) {
    for (const ex of all) if (accessoriesOf(ex).includes(key)) add(ex)
  }

  if (Array.isArray(item.exerciseIds) && item.exerciseIds.length) {
    const idSet = new Set(item.exerciseIds)
    for (const ex of all) if (idSet.has(ex.id)) add(ex)
  }

  if (!item.builtin || item.category === 'extension') {
    const names = new Set([
      norm(item.name),
      norm(item.enName),
      ...(Array.isArray(item.aliases) ? item.aliases.map(norm) : []),
    ].filter(Boolean))
    if (names.size) {
      for (const ex of all) {
        if (ex.eq && names.has(norm(ex.eq))) { add(ex); continue }
        const kits = kitOf(ex)
        if (kits.some(k => names.has(norm(k)))) add(ex)
      }
    }
  }

  return sortFavouritesFirst([...byId.values()], S || {})
}
