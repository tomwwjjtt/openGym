import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useUI } from '../store/useUI.js'
import { useStore } from '../store/useStore.js'
import { effectiveLang } from '../lib/default-lang.js'
import { t, baseLang } from '../lib/i18n.js'
import { capFirst, fmtNum } from '../lib/format.ts'
import { decodeImage } from '../lib/media-ingest.js'
import {
  EQUIPMENT_CATEGORIES,
  EQUIPMENT_BODY_PARTS,
  recognizeEquipmentImages,
  createEquipment,
  equipmentImageUrl,
  seedEquipmentCatalog,
  getCachedCatalog,
  loadEquipmentCatalog,
} from '../lib/equipment-api.js'
import { selectedLibraryIdsOf, addGymEquipmentItems } from '../lib/gym-equipment.js'
import { switchGym } from '../lib/gym-inventory.ts'
import Icon from './Icon.jsx'
import { Button } from './ui.jsx'

export const MAX_SCAN_IMAGES = 6
const MAX_SINGLE_BYTES = 450 * 1024
const MAX_RAW_FILE_BYTES = 25 * 1024 * 1024
const MAX_SINGLE_ITEM_IMAGE_BYTES = 2 * 1024 * 1024
const ACCEPTED_SCAN_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])
const ALLOWED_ITEM_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'])

const fallbackCatLabel = id => {
  switch (id) {
    case 'core': return t('Core equipment')
    case 'machine': return t('Fixed machines')
    case 'accessory': return t('Benches & racks')
    case 'attachment': return t('Cable attachments')
    case 'specialty': return t('Specialty & props')
    case 'extension': return t('Gym extensions')
    default: return t('Other')
  }
}

const fallbackDisplay = (item, isZh) => (isZh ? (item.name || item.enName) : (item.enName || item.name))
const fallbackSecondary = (item, isZh) => {
  const main = fallbackDisplay(item, isZh)
  const alt = isZh ? item.enName : item.name
  return alt && alt !== main ? alt : ''
}

function DefaultBodyPartPicker({ value = [], onChange }) {
  const toggle = id => {
    onChange(prev => {
      const set = new Set(prev)
      if (set.has(id)) set.delete(id)
      else set.add(id)
      return EQUIPMENT_BODY_PARTS.filter(b => set.has(b))
    })
  }
  return (
    <fieldset className="eq-fieldset">
      <legend className="small muted">{t('Body part')}</legend>
      <div className="chips wrap" style={{ marginTop: 4 }}>
        {EQUIPMENT_BODY_PARTS.map(id => {
          const on = value.includes(id)
          return (
            <button
              key={id}
              type="button"
              className={'chip' + (on ? ' on' : '')}
              aria-pressed={on}
              onClick={() => toggle(id)}
            >
              {capFirst(t(id))}
            </button>
          )
        })}
      </div>
    </fieldset>
  )
}

function dataUrlByteLen(url) {
  const idx = url.indexOf(',')
  if (idx < 0) return url.length
  const b64 = url.slice(idx + 1)
  return Math.floor((b64.length * 3) / 4)
}

/** Compress a picked photo into a stripped JPEG data URL (≤1280px, ≤450KB preferred). */
export async function compressScanFile(file, deps = {}) {
  const mime = String(file?.type || '').toLowerCase()
  if (mime && !ACCEPTED_SCAN_MIMES.has(mime)) {
    throw Object.assign(new Error(t('Unsupported image type')), { code: 'type' })
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw Object.assign(new Error(t('Image must be 2 MB or smaller')), { code: 'too-large' })
  }
  const decode = deps.decodeImage || decodeImage
  const doc = deps.doc || globalThis.document
  const pic = await decode(file, mime || 'image/jpeg', { doc })
  try {
    const steps = [[1280, 0.8], [1024, 0.7], [800, 0.65]]
    let last = ''
    for (const [edge, q] of steps) {
      const scale = Math.min(1, edge / Math.max(pic.width, pic.height))
      const w = Math.max(1, Math.round(pic.width * scale))
      const h = Math.max(1, Math.round(pic.height * scale))
      const canvas = doc.createElement('canvas')
      canvas.width = w
      canvas.height = h
      try {
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('canvas unavailable')
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, w, h)
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(pic.source, 0, 0, w, h)
        last = canvas.toDataURL('image/jpeg', q)
      } finally {
        canvas.width = 0
        canvas.height = 0
      }
      const size = dataUrlByteLen(last)
      if (size <= MAX_SINGLE_BYTES) {
        return { mime: 'image/jpeg', data: last, preview: last, size }
      }
    }
    return { mime: 'image/jpeg', data: last, preview: last, size: dataUrlByteLen(last) }
  } finally {
    pic.close()
  }
}

function scanErrorText(err) {
  const code = err?.data?.code || err?.code || ''
  if (code === 'ai-not-configured') return t('AI provider is not configured on this server.')
  if (code === 'vision-unsupported') return t('The current AI provider does not support image recognition.')
  if (code === 'model-no-vision') return t('The configured AI model does not support image input.')
  if (code === 'insufficient-balance' || err?.status === 402) return t('AI account has insufficient balance or quota.')
  if (code === 'ai-auth-failed') return t('AI provider rejected the API key. Check your configuration.')
  if (code === 'output-truncated') return t('AI output was cut off. Try fewer photos or a faster vision model.')
  if (code === 'ai-failed') return t('Recognition failed. Please try again.')
  if (code === 'rate-limited') {
    const used = err?.data?.used ?? 20
    const limit = err?.data?.limit ?? 20
    const mins = Math.max(1, Math.ceil((err?.data?.retryAfter || 60) / 60))
    return t('Hourly limit reached ({0}/{1}). Try again in {2} min.', fmtNum(used), fmtNum(limit), fmtNum(mins))
  }
  if (code === 'busy') return t('Another recognition is already running. Please wait.')
  if (code === 'shared') return err?.message || t('This instance uses a shared personal account.')
  if (code === 'timeout' || err?.status === 504) return t('Recognition timed out. Please try again.')
  if (code === 'parse-failed') return t('AI returned an unreadable response. Please try again.')
  if (code === 'unsupported-image-type' || code === 'invalid-image') return t('Unsupported image type')
  return err?.message || t('Recognition failed. Please try again.')
}

function confidenceLabel(conf) {
  if (conf === 'high') return t('High confidence')
  if (conf === 'low') return t('Low confidence')
  return t('Medium confidence')
}

export default function EquipmentScanSheet({
  close,
  onLibraryChanged,
  categoryLabel = fallbackCatLabel,
  displayName = fallbackDisplay,
  secondaryName = fallbackSecondary,
  BodyPartPicker = DefaultBodyPartPicker,
  compress = compressScanFile,
}) {
  const S = useStore(s => s.S)
  const update = useStore(s => s.update)
  const config = useStore(s => s.config)
  const lang = effectiveLang(S, config)
  const isZh = baseLang(lang) === 'zh'
  const fileInputId = useId()
  const gymSelectId = useId()
  const headingId = useId()

  const aiOff = config?.coach ? !config.coach.enabled : (config != null && 'coach' in config && !config.coach)

  const [photos, setPhotos] = useState([]) // [{ id, mime, data, preview, size }]
  const [compressing, setCompressing] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [stage, setStage] = useState('upload') // 'upload' | 'analyzing' | 'results'
  const [err, setErr] = useState('')
  const [result, setResult] = useState(null)
  const [quota, setQuota] = useState(null)
  const [selectedMatched, setSelectedMatched] = useState(() => new Set())
  const [addedMatchedIds, setAddedMatchedIds] = useState(() => new Set())
  const [drafts, setDrafts] = useState([]) // editable unmatched items
  const [selectedUnmatched, setSelectedUnmatched] = useState(() => new Set())
  const [expandedDraft, setExpandedDraft] = useState(() => new Set())
  const [savingBatch, setSavingBatch] = useState(false)
  const [didChangeLib, setDidChangeLib] = useState(false)

  const abortRef = useRef(null)
  const seqRef = useRef(0)

  useEffect(() => () => { abortRef.current?.abort() }, [])

  const profiles = S.equipProfiles || []
  const activeProf = profiles.find(p => p && p.id === S.activeEquipId) || null
  const currentGymIds = useMemo(
    () => new Set(selectedLibraryIdsOf(activeProf, getCachedCatalog())),
    [activeProf]
  )

  const addFiles = async fileList => {
    const incoming = [...(fileList || [])]
    if (!incoming.length) return
    setErr('')
    const room = MAX_SCAN_IMAGES - photos.length
    if (room <= 0) {
      setErr(t('You can upload up to {0} photos at once.', fmtNum(MAX_SCAN_IMAGES)))
      return
    }
    const slice = incoming.slice(0, room)
    if (incoming.length > room) {
      setErr(t('You can upload up to {0} photos at once.', fmtNum(MAX_SCAN_IMAGES)))
    }
    setCompressing(true)
    const added = []
    for (const f of slice) {
      try {
        const comp = await compress(f)
        added.push({ id: `p_${++seqRef.current}`, ...comp })
      } catch (e) {
        setErr(e?.message || t('Unsupported image type'))
      }
    }
    if (added.length) setPhotos(prev => [...prev, ...added].slice(0, MAX_SCAN_IMAGES))
    setCompressing(false)
  }

  const removePhoto = id => {
    setPhotos(prev => prev.filter(p => p.id !== id))
    setErr('')
  }

  const startScan = async () => {
    if (!photos.length || aiOff) return
    setErr('')
    setStage('analyzing')
    const ctl = new AbortController()
    abortRef.current = ctl
    try {
      const res = await recognizeEquipmentImages({
        images: photos.map(p => ({ mime: p.mime, data: p.data })),
        lang,
        signal: ctl.signal,
      })
      if (ctl.signal.aborted) return
      setResult(res)
      if (res?.quota) setQuota(res.quota)
      const matched = Array.isArray(res?.matched) ? res.matched : []
      if (matched.length) seedEquipmentCatalog(matched.map(m => m.equipment).filter(Boolean))

      const prechecked = new Set()
      for (const m of matched) {
        const eq = m?.equipment
        if (!eq?.id) continue
        if (!currentGymIds.has(eq.id) && (m.confidence === 'high' || m.confidence === 'medium')) {
          prechecked.add(eq.id)
        }
      }
      setSelectedMatched(prechecked)
      setAddedMatchedIds(new Set())

      const unmatched = Array.isArray(res?.unmatched) ? res.unmatched : []
      setDrafts(unmatched.map((u, idx) => ({
        key: `u_${idx}`,
        name: u.name || u.enName || '',
        enName: u.enName || '',
        category: EQUIPMENT_CATEGORIES.includes(u.category) ? u.category : 'other',
        bodyParts: Array.isArray(u.bodyParts) ? u.bodyParts : [],
        aliases: Array.isArray(u.aliases) ? u.aliases.join(', ') : '',
        description: u.description || '',
        confidence: u.confidence || 'medium',
        imageIndexes: Array.isArray(u.imageIndexes) ? u.imageIndexes : [],
        image: null,
        status: 'idle', // 'idle' | 'saving' | 'created' | 'duplicate'
        savedItem: null,
        error: '',
      })))
      setSelectedUnmatched(new Set())
      setExpandedDraft(new Set())
      setStage('results')
    } catch (e) {
      if (e?.name === 'AbortError' || ctl.signal.aborted) {
        setStage('upload')
        return
      }
      if (e?.data?.limit != null && e?.data?.used != null) {
        setQuota({
          used: e.data.used,
          limit: e.data.limit,
          remaining: Math.max(0, e.data.limit - e.data.used),
          resetAt: e.data.resetAt || null,
        })
      }
      setErr(scanErrorText(e))
      setStage('upload')
    } finally {
      if (abortRef.current === ctl) abortRef.current = null
    }
  }

  const cancelScan = () => {
    abortRef.current?.abort()
    abortRef.current = null
    setStage('upload')
  }

  const matchedList = result?.matched || []
  const selectableMatched = matchedList.filter(m => {
    const id = m?.equipment?.id
    return id && !currentGymIds.has(id) && !addedMatchedIds.has(id)
  })
  const allMatchedChecked = selectableMatched.length > 0 && selectableMatched.every(m => selectedMatched.has(m.equipment.id))

  const toggleMatched = id => {
    setSelectedMatched(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAllMatched = () => {
    if (allMatchedChecked) {
      setSelectedMatched(new Set())
    } else {
      setSelectedMatched(new Set(selectableMatched.map(m => m.equipment.id)))
    }
  }

  const ensureCatalog = async () => {
    let map = getCachedCatalog()
    if (!map.size) map = await loadEquipmentCatalog().catch(() => new Map())
    return map
  }

  const applySelectedMatched = async () => {
    const items = matchedList
      .map(m => m.equipment)
      .filter(eq => eq?.id && selectedMatched.has(eq.id) && !currentGymIds.has(eq.id) && !addedMatchedIds.has(eq.id))
    if (!items.length) return
    const map = await ensureCatalog()
    let addedCount = 0
    update(s => {
      const r = addGymEquipmentItems(s, items, map)
      addedCount = r.addedCount
    })
    setAddedMatchedIds(prev => new Set([...prev, ...items.map(i => i.id)]))
    setSelectedMatched(new Set())
    useUI.getState().toast(t('Added {0} items to My gym', fmtNum(addedCount || items.length)))
  }

  const patchDraft = (key, patch) => {
    setDrafts(prev => prev.map(d => (d.key === key ? { ...d, ...patch } : d)))
  }

  const toggleExpandDraft = key => {
    setExpandedDraft(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const toggleUnmatchedCheck = key => {
    setSelectedUnmatched(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const onDraftImage = (key, e) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (!ALLOWED_ITEM_MIMES.has(file.type)) {
      patchDraft(key, { error: t('Unsupported image type') })
      e.target.value = ''
      return
    }
    if (file.size > MAX_SINGLE_ITEM_IMAGE_BYTES) {
      patchDraft(key, { error: t('Image must be 2 MB or smaller') })
      e.target.value = ''
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const res = typeof reader.result === 'string' ? reader.result : ''
      if (res) patchDraft(key, { image: { mime: file.type, data: res, preview: res }, error: '' })
    }
    reader.readAsDataURL(file)
  }

  const createOneDraft = async draft => {
    if (!draft.name.trim()) {
      patchDraft(draft.key, { error: t('Equipment name is required') })
      return { ok: false }
    }
    patchDraft(draft.key, { status: 'saving', error: '' })
    try {
      const res = await createEquipment({
        name: draft.name.trim(),
        enName: draft.enName.trim(),
        category: draft.category,
        bodyParts: draft.bodyParts,
        aliases: draft.aliases.trim(),
        description: draft.description.trim(),
        ...(draft.image ? { image: { mime: draft.image.mime, data: draft.image.data } } : {}),
      })
      const created = res.item
      const map = seedEquipmentCatalog([created])
      update(s => { addGymEquipmentItems(s, [created], map) })
      patchDraft(draft.key, { status: 'created', savedItem: created, error: '' })
      setSelectedUnmatched(prev => { const next = new Set(prev); next.delete(draft.key); return next })
      setDidChangeLib(true)
      onLibraryChanged?.()
      return { ok: true, kind: 'created', item: created }
    } catch (e) {
      if (e?.status === 409 && e?.data?.code === 'duplicate' && e?.data?.item) {
        const existing = e.data.item
        const map = seedEquipmentCatalog([existing])
        update(s => { addGymEquipmentItems(s, [existing], map) })
        patchDraft(draft.key, { status: 'duplicate', savedItem: existing, error: '' })
        setSelectedUnmatched(prev => { const next = new Set(prev); next.delete(draft.key); return next })
        return { ok: true, kind: 'duplicate', item: existing }
      }
      patchDraft(draft.key, { status: 'idle', error: e?.message || t('Could not load equipment library') })
      return { ok: false }
    }
  }

  const createSelectedDrafts = async () => {
    const targets = drafts.filter(d => selectedUnmatched.has(d.key) && d.status === 'idle')
    if (!targets.length) return
    setSavingBatch(true)
    let createdCount = 0
    let dupCount = 0
    for (const d of targets) {
      const r = await createOneDraft(d)
      if (r.kind === 'created') createdCount += 1
      else if (r.kind === 'duplicate') dupCount += 1
    }
    setSavingBatch(false)
    if (createdCount > 0 || dupCount > 0) {
      useUI.getState().toast(t('Added {0} new equipment items', fmtNum(createdCount + dupCount)))
    }
  }

  const onPickGym = id => {
    if (!id || id === S.activeEquipId) return
    update(s => { switchGym(s, id) })
  }

  const finishClose = () => {
    if (didChangeLib) onLibraryChanged?.()
    close()
  }

  const onDrop = e => {
    e.preventDefault()
    setDragOver(false)
    if (stage !== 'upload' || compressing) return
    addFiles(e.dataTransfer?.files)
  }

  const photoIndexText = idxs => (Array.isArray(idxs) && idxs.length ? idxs.map(i => `#${i + 1}`).join(', ') : '')
  const idleSelectedUnmatchedCount = drafts.filter(d => d.status === 'idle' && selectedUnmatched.has(d.key)).length

  return (
    <div className="eq-scan-sheet" aria-labelledby={headingId}>
      <div className="eq-scan-head">
        <div>
          <h2 id={headingId} className="eq-scan-title">{t('Recognize equipment')}</h2>
          <div className="small muted">{t('Upload gym photos to match existing equipment and add missing ones.')}</div>
        </div>
        <button type="button" className="iconbtn" aria-label={t('Close')} onClick={finishClose}>
          <Icon name="xmark" />
        </button>
      </div>

      {quota && (
        <div className="eq-scan-quota small muted" role="status">
          {t('Hourly quota: {0}/{1} remaining', fmtNum(quota.remaining), fmtNum(quota.limit))}
        </div>
      )}

      {aiOff && (
        <div className="eq-scan-banner warn" role="alert">
          <Icon name="warning" />
          <span>{t('AI provider is not configured on this server.')}</span>
        </div>
      )}

      {err && (
        <div className="eq-scan-banner bad" role="alert">
          <Icon name="warning" />
          <span>{err}</span>
        </div>
      )}

      {stage === 'upload' && (
        <div className="eq-scan-body">
          <div
            className={'eq-scan-drop' + (dragOver ? ' over' : '')}
            onDragOver={e => { e.preventDefault(); setDragOver(true) }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
          >
            <input
              id={fileInputId}
              className="visually-hidden"
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
              disabled={compressing || photos.length >= MAX_SCAN_IMAGES}
              onChange={e => { addFiles(e.target.files); e.target.value = '' }}
            />
            <Icon name="camera" size={28} />
            <div className="eq-scan-drop-t">
              <label htmlFor={fileInputId} className="btn sm tinted eq-scan-pick-lbl">
                {compressing ? t('Compressing…') : t('Choose photos')}
              </label>
            </div>
            <div className="small dim">
              {t('Up to {0} photos (JPEG, PNG, WebP). Photos are not saved on the server.', fmtNum(MAX_SCAN_IMAGES))}
            </div>
          </div>

          <div className="row between" style={{ marginTop: 10 }}>
            <span className="small muted" role="status">
              {t('{0} / {1} photos', fmtNum(photos.length), fmtNum(MAX_SCAN_IMAGES))}
            </span>
            {photos.length > 0 && (
              <Button type="button" size="sm" variant="ghost" onClick={() => setPhotos([])}>
                {t('Clear all')}
              </Button>
            )}
          </div>

          {photos.length > 0 && (
            <ul className="eq-scan-thumbs">
              {photos.map((p, idx) => (
                <li key={p.id} className="eq-scan-thumb-item">
                  <img src={p.preview} alt="" className="eq-scan-thumb" />
                  <span className="eq-scan-thumb-idx">#{idx + 1}</span>
                  <button
                    type="button"
                    className="eq-scan-thumb-rm"
                    aria-label={`${t('Remove')} #${idx + 1}`}
                    onClick={() => removePhoto(p.id)}
                  >
                    <Icon name="xmark" size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="eq-scan-foot">
            <Button
              type="button"
              variant="primary"
              icon="sparkles"
              disabled={!photos.length || compressing || aiOff}
              data-eq-scan-submit
              onClick={startScan}
            >
              {t('Analyze photos')}
            </Button>
            <Button type="button" variant="ghost" onClick={finishClose}>{t('Cancel')}</Button>
          </div>
        </div>
      )}

      {stage === 'analyzing' && (
        <div className="eq-scan-analyzing">
          <progress aria-label={t('Analyzing photos…')} />
          <div className="eq-scan-analyzing-t">{t('Analyzing photos…')}</div>
          <div className="small muted">{t('This may take a moment depending on your AI model.')}</div>
          <div style={{ height: 12 }} />
          <Button type="button" variant="ghost" data-eq-scan-cancel onClick={cancelScan}>{t('Cancel')}</Button>
        </div>
      )}

      {stage === 'results' && result && (
        <div className="eq-scan-body">
          <div className="eq-scan-target">
            <label htmlFor={gymSelectId} className="small muted">{t('Active gym')}</label>
            {profiles.length > 1 ? (
              <select
                id={gymSelectId}
                className="eq-gym-select"
                value={activeProf?.id || ''}
                onChange={e => onPickGym(e.target.value)}
              >
                {!activeProf && <option value="">{t('My gym')}</option>}
                {profiles.map(p => (
                  <option key={p.id} value={p.id}>{p.name || t('My gym')}</option>
                ))}
              </select>
            ) : (
              <span className="eq-gym-name">{activeProf?.name || t('My gym')}</span>
            )}
          </div>

          {result.notes && (
            <div className="eq-scan-notes small muted">{result.notes}</div>
          )}

          {matchedList.length === 0 && drafts.length === 0 && (
            <div className="empty">
              <div className="ico"><Icon name="magnifier" /></div>
              <div style={{ marginBottom: 10 }}>{t('No gym equipment detected in these photos.')}</div>
              <Button type="button" size="sm" variant="tinted" onClick={() => setStage('upload')}>
                {t('Choose photos')}
              </Button>
            </div>
          )}

          {matchedList.length > 0 && (
            <section className="eq-scan-section" data-eq-scan-matched>
              <div className="row between" style={{ marginBottom: 8 }}>
                <h3 className="sec" style={{ margin: 0 }}>
                  {t('Existing in library ({0})', fmtNum(matchedList.length))}
                </h3>
                {selectableMatched.length > 0 && (
                  <Button type="button" size="sm" variant="ghost" onClick={toggleAllMatched}>
                    {allMatchedChecked ? t('Clear') : t('Select all')}
                  </Button>
                )}
              </div>

              <div className="eq-scan-list">
                {matchedList.map(m => {
                  const eq = m.equipment
                  if (!eq?.id) return null
                  const alreadyIn = currentGymIds.has(eq.id) || addedMatchedIds.has(eq.id)
                  const checked = !alreadyIn && selectedMatched.has(eq.id)
                  const cbId = `m_${eq.id}`
                  const title = displayName(eq, isZh)
                  const sub = secondaryName(eq, isZh)
                  return (
                    <div key={eq.id} className={'eq-scan-row' + (checked ? ' on' : '')}>
                      <input
                        id={cbId}
                        type="checkbox"
                        className="eq-scan-cb"
                        checked={alreadyIn || checked}
                        disabled={alreadyIn}
                        onChange={() => toggleMatched(eq.id)}
                      />
                      {eq.image
                        ? <img className="eq-thumb eq-scan-item-thumb" src={equipmentImageUrl(eq.image)} alt="" width="48" height="48" />
                        : <div className="eq-thumb eq-thumb-x eq-scan-item-thumb" aria-hidden="true"><Icon name="kettlebell" /></div>}
                      <label htmlFor={cbId} className="eq-scan-row-body">
                        <span className="eq-title">{title}</span>
                        {sub && <span className="eq-sub">{sub}</span>}
                        <span className="eq-tags">
                          <span className="tag">{categoryLabel(eq.category)}</span>
                          <span className="tag">{confidenceLabel(m.confidence)}</span>
                          {photoIndexText(m.imageIndexes) && <span className="eq-cnt">{photoIndexText(m.imageIndexes)}</span>}
                          {alreadyIn && <span className="tag acc">{t('In My gym')}</span>}
                        </span>
                      </label>
                    </div>
                  )
                })}
              </div>

              {selectableMatched.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <Button
                    type="button"
                    variant="primary"
                    icon="plus"
                    disabled={selectedMatched.size === 0}
                    data-eq-scan-add-matched
                    onClick={applySelectedMatched}
                  >
                    {t('Add selected to My gym ({0})', fmtNum(selectedMatched.size))}
                  </Button>
                </div>
              )}
            </section>
          )}

          {drafts.length > 0 && (
            <section className="eq-scan-section" data-eq-scan-unmatched>
              <div className="row between" style={{ marginBottom: 4 }}>
                <h3 className="sec" style={{ margin: 0 }}>
                  {t('Not in library yet ({0})', fmtNum(drafts.length))}
                </h3>
              </div>
              <div className="small muted" style={{ marginBottom: 8 }}>
                {t('Added items become available to all users and are added to My gym.')}
              </div>

              <div className="eq-scan-list">
                {drafts.map(d => {
                  const isOpen = expandedDraft.has(d.key)
                  const done = d.status === 'created' || d.status === 'duplicate'
                  const cbId = `u_cb_${d.key}`
                  const nameId = `u_nm_${d.key}`
                  const enId = `u_en_${d.key}`
                  const aliasId = `u_al_${d.key}`
                  const descId = `u_ds_${d.key}`
                  const imgId = `u_im_${d.key}`
                  return (
                    <div key={d.key} className={'eq-scan-draft' + (done ? ' done' : '')}>
                      <div className="eq-scan-draft-head">
                        <input
                          id={cbId}
                          type="checkbox"
                          className="eq-scan-cb"
                          checked={done || selectedUnmatched.has(d.key)}
                          disabled={done || d.status === 'saving'}
                          aria-label={d.name || d.enName}
                          onChange={() => toggleUnmatchedCheck(d.key)}
                        />
                        <div className="grow" style={{ minWidth: 0 }}>
                          <div className="eq-title">{d.name || d.enName}</div>
                          {d.enName && d.enName !== d.name && <div className="eq-sub">{d.enName}</div>}
                          <div className="eq-tags">
                            <span className="tag">{categoryLabel(d.category)}</span>
                            <span className="tag">{confidenceLabel(d.confidence)}</span>
                            {photoIndexText(d.imageIndexes) && <span className="eq-cnt">{photoIndexText(d.imageIndexes)}</span>}
                            {d.status === 'created' && <span className="tag acc">{t('Added to library')}</span>}
                            {d.status === 'duplicate' && <span className="tag acc">{t('Already in library')}</span>}
                          </div>
                        </div>
                        {!done && (
                          <div className="row" style={{ gap: 6, flex: 'none' }}>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-expanded={isOpen}
                              onClick={() => toggleExpandDraft(d.key)}
                            >
                              {t('Edit')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="tinted"
                              disabled={d.status === 'saving' || savingBatch}
                              data-eq-scan-create-one={d.key}
                              onClick={() => createOneDraft(d)}
                            >
                              {t('Add')}
                            </Button>
                          </div>
                        )}
                      </div>

                      {d.error && <div className="small" role="alert" style={{ color: 'var(--red)', marginTop: 6 }}>{d.error}</div>}

                      {isOpen && !done && (
                        <div className="eq-scan-draft-form">
                          <div className="eq-field">
                            <label htmlFor={nameId} className="small muted">{t('Name')} *</label>
                            <input
                              id={nameId}
                              className="input"
                              value={d.name}
                              maxLength={80}
                              onChange={e => patchDraft(d.key, { name: e.target.value, error: '' })}
                            />
                          </div>
                          <div className="eq-field">
                            <label htmlFor={enId} className="small muted">{t('English name')}</label>
                            <input
                              id={enId}
                              className="input"
                              value={d.enName}
                              maxLength={80}
                              onChange={e => patchDraft(d.key, { enName: e.target.value })}
                            />
                          </div>
                          <fieldset className="eq-fieldset">
                            <legend className="small muted">{t('Category')}</legend>
                            <div className="chips wrap" style={{ marginTop: 4 }}>
                              {EQUIPMENT_CATEGORIES.map(id => (
                                <button
                                  key={id}
                                  type="button"
                                  className={'chip' + (d.category === id ? ' on' : '')}
                                  aria-pressed={d.category === id}
                                  onClick={() => patchDraft(d.key, { category: id })}
                                >
                                  {categoryLabel(id)}
                                </button>
                              ))}
                            </div>
                          </fieldset>
                          <BodyPartPicker
                            value={d.bodyParts}
                            onChange={fn => {
                              const next = typeof fn === 'function' ? fn(d.bodyParts) : fn
                              patchDraft(d.key, { bodyParts: next })
                            }}
                          />
                          <div className="eq-field">
                            <label htmlFor={aliasId} className="small muted">{t('Aliases')}</label>
                            <input
                              id={aliasId}
                              className="input"
                              value={d.aliases}
                              placeholder={t('Comma-separated')}
                              onChange={e => patchDraft(d.key, { aliases: e.target.value })}
                            />
                          </div>
                          <div className="eq-field">
                            <label htmlFor={descId} className="small muted">{t('Equipment description')}</label>
                            <textarea
                              id={descId}
                              className="input"
                              rows={2}
                              maxLength={500}
                              value={d.description}
                              onChange={e => patchDraft(d.key, { description: e.target.value })}
                            />
                          </div>
                          <div className="eq-field">
                            <label htmlFor={imgId} className="small muted">{t('Equipment image')}</label>
                            <div className="eq-upload">
                              {d.image && <img className="eq-thumb eq-scan-item-thumb" src={d.image.preview} alt="" width="48" height="48" />}
                              <input
                                id={imgId}
                                type="file"
                                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                                onChange={e => onDraftImage(d.key, e)}
                              />
                              {d.image && (
                                <Button type="button" size="sm" variant="ghost" onClick={() => patchDraft(d.key, { image: null })}>
                                  {t('Remove')}
                                </Button>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>

              {idleSelectedUnmatchedCount > 0 && (
                <div style={{ marginTop: 10 }}>
                  <Button
                    type="button"
                    variant="primary"
                    icon="plus"
                    disabled={savingBatch}
                    data-eq-scan-create-batch
                    onClick={createSelectedDrafts}
                  >
                    {t('Add selected to library ({0})', fmtNum(idleSelectedUnmatchedCount))}
                  </Button>
                </div>
              )}
            </section>
          )}

          <div className="eq-scan-foot">
            <Button type="button" variant="tinted" onClick={() => setStage('upload')}>{t('Scan more')}</Button>
            <Button type="button" variant="primary" onClick={finishClose}>{t('Done')}</Button>
          </div>
        </div>
      )}
    </div>
  )
}
