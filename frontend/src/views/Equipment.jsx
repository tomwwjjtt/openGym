import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useUI } from '../store/useUI.js'
import { fmtNum } from '../lib/format.ts'
import { t, baseLang } from '../lib/i18n.js'
import { useStore } from '../store/useStore.js'
import { effectiveLang } from '../lib/default-lang.js'
import {
  EQUIPMENT_CATEGORIES,
  fetchEquipment,
  createEquipment,
  equipmentImageUrl,
} from '../lib/equipment-api.js'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'

const MAX_IMAGE_BYTES = 2 * 1024 * 1024
const ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'])

export const categoryLabel = id => {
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

export const displayName = (item, isZh) => {
  if (isZh) return item.name || item.enName
  return item.enName || item.name
}

export const secondaryName = (item, isZh) => {
  const main = displayName(item, isZh)
  const alt = isZh ? item.enName : item.name
  return alt && alt !== main ? alt : ''
}

export default function Equipment() {
  const nav = useNavigate()
  const S = useStore(s => s.S)
  const config = useStore(s => s.config)
  const isZh = baseLang(effectiveLang(S, config)) === 'zh'

  const [q, setQ] = useState('')
  const [debouncedQ, setDebouncedQ] = useState('')
  const [cat, setCat] = useState('all')
  const [source, setSource] = useState('all')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reloadTick, setReloadTick] = useState(0)
  const reqSeq = useRef(0)

  // Debounce free-text search while keeping chip clicks immediate.
  useEffect(() => {
    const trimmed = q.trim()
    if (!trimmed) { setDebouncedQ(''); return }
    const id = setTimeout(() => setDebouncedQ(trimmed), 150)
    return () => clearTimeout(id)
  }, [q])

  const load = useCallback(async signal => {
    const seq = ++reqSeq.current
    setLoading(true)
    setError('')
    try {
      const res = await fetchEquipment({ q: debouncedQ, category: cat, source, signal })
      if (seq !== reqSeq.current) return
      setData(res)
    } catch (e) {
      if (e?.name === 'AbortError' || seq !== reqSeq.current) return
      setError(e?.message || t('Could not load equipment library'))
    } finally {
      if (seq === reqSeq.current) setLoading(false)
    }
  }, [debouncedQ, cat, source])

  useEffect(() => {
    const ctl = new AbortController()
    load(ctl.signal)
    return () => ctl.abort()
  }, [load, reloadTick])

  const refresh = () => setReloadTick(n => n + 1)

  const items = data?.items || []
  const catMap = new Map((data?.categories || []).map(c => [c.id, c.count]))
  const canManage = !!data?.canManage
  const allTotal = data?.allTotal || 0
  const customCount = data?.customCount || 0
  const narrowed = !!(debouncedQ || cat !== 'all' || source !== 'all')

  const openDetail = item => {
    nav(`/equipment/${encodeURIComponent(item.id)}`, { state: { item, canManage } })
  }

  const openAdd = () => {
    useUI.getState().openSheet(close => (
      <AddEquipmentForm
        close={close}
        onCreated={() => {
          close()
          useUI.getState().toast(t('Added to equipment library'))
          refresh()
        }}
      />
    ))
  }

  return <>
    <div className="hdr lib-hdr">
      <div><h1>{t('Equipment library')}</h1></div>
      <div className="row lib-hdr-btns" style={{ gap: 6 }}>
        {canManage && (
          <Button size="sm" variant="primary" icon="plus" onClick={openAdd} data-eq-add>
            {t('Add equipment')}
          </Button>
        )}
      </div>
      <div className="sub lib-count">
        {data
          ? (customCount > 0
              ? t('{0} equipment items ({1} custom)', allTotal, customCount)
              : t('{0} equipment items', allTotal))
          : t('Loading…')}
      </div>
    </div>

    <div className="search-row" style={{ marginBottom: 10 }}>
      <div className={'search' + (narrowed && data ? ' has-count' : '') + (q ? ' has-clear' : '')}>
        <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
        <input
          className="input"
          placeholder={t('Search…')}
          value={q}
          onChange={e => setQ(e.target.value)}
        />
        {narrowed && data && (
          <span className="search-count" role="status">{fmtNum(items.length)}</span>
        )}
        {q && (
          <button type="button" className="clear" onClick={() => setQ('')} aria-label={t('Clear')}>
            <Icon name="xmark" />
          </button>
        )}
      </div>
    </div>

    <div className="chips lib-filters">
      <button
        type="button"
        className={'chip' + (cat === 'all' && source === 'all' ? ' on' : '')}
        aria-pressed={cat === 'all' && source === 'all'}
        onClick={() => { setCat('all'); setSource('all') }}
      >
        {t('All')}
      </button>
      {customCount > 0 && (
        <button
          type="button"
          className={'chip' + (source === 'custom' ? ' on' : '')}
          aria-pressed={source === 'custom'}
          onClick={() => setSource(s => s === 'custom' ? 'all' : 'custom')}
        >
          {t('Custom')} {fmtNum(customCount)}
        </button>
      )}
      {EQUIPMENT_CATEGORIES.map(id => {
        const count = catMap.get(id) || 0
        if (!count && cat !== id && id === 'other') return null
        return (
          <button
            key={id}
            type="button"
            className={'chip' + (cat === id ? ' on' : '')}
            aria-pressed={cat === id}
            onClick={() => setCat(c => c === id ? 'all' : id)}
          >
            {categoryLabel(id)}{data ? ` ${fmtNum(count)}` : ''}
          </button>
        )
      })}
    </div>

    {error && (
      <div className="empty">
        <div className="ico"><Icon name="kettlebell" /></div>
        <div style={{ marginBottom: 10 }}>{error}</div>
        <Button size="sm" variant="tinted" onClick={refresh}>{t('Retry')}</Button>
      </div>
    )}

    {!error && loading && !data && (
      <div className="empty">{t('Loading…')}</div>
    )}

    {!error && data && items.length === 0 && (
      <div className="empty">
        <div className="ico"><Icon name="magnifier" /></div>
        {t('No match')}
      </div>
    )}

    {!error && items.length > 0 && (
      <div className="eq-grid">
        {items.map(item => {
          const title = displayName(item, isZh)
          const sub = secondaryName(item, isZh)
          return (
            <article key={item.id} className="eq-card">
              <button
                type="button"
                className="eq-card-btn"
                onClick={() => openDetail(item)}
              >
                {item.image
                  ? <img
                      className="eq-thumb"
                      src={equipmentImageUrl(item.image)}
                      alt=""
                      width="72"
                      height="72"
                      loading="lazy"
                      decoding="async"
                    />
                  : <div className="eq-thumb eq-thumb-x" aria-hidden="true"><Icon name="kettlebell" /></div>}
                <div className="eq-body">
                  <div className="eq-title">{title}</div>
                  {sub && <div className="eq-sub">{sub}</div>}
                  <div className="eq-tags">
                    <span className="tag">{categoryLabel(item.category)}</span>
                    {!item.builtin && <span className="tag acc">{t('Custom')}</span>}
                    {item.exerciseCount > 0 && (
                      <span className="eq-cnt">{fmtNum(item.exerciseCount)}</span>
                    )}
                  </div>
                  {item.description && <p className="eq-desc">{item.description}</p>}
                </div>
              </button>
            </article>
          )
        })}
      </div>
    )}
  </>
}

function AddEquipmentForm({ close, onCreated }) {
  const [name, setName] = useState('')
  const [enName, setEnName] = useState('')
  const [category, setCategory] = useState('other')
  const [aliases, setAliases] = useState('')
  const [description, setDescription] = useState('')
  const [image, setImage] = useState(null) // { mime, data, preview }
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const fileRef = useRef(null)

  const onFileChange = e => {
    const file = e.target.files?.[0]
    if (!file) return
    setErr('')
    if (!ALLOWED_MIMES.has(file.type)) {
      setErr(t('Unsupported image type'))
      e.target.value = ''
      return
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setErr(t('Image must be 2 MB or smaller'))
      e.target.value = ''
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      if (!result) { setErr(t('Unsupported image type')); return }
      setImage({ mime: file.type, data: result, preview: result })
    }
    reader.onerror = () => setErr(t('Unsupported image type'))
    reader.readAsDataURL(file)
  }

  const clearImage = () => {
    setImage(null)
    if (fileRef.current) fileRef.current.value = ''
  }

  const submit = async e => {
    e.preventDefault()
    if (!name.trim()) { setErr(t('Equipment name is required')); return }
    setBusy(true)
    setErr('')
    try {
      const payload = {
        name: name.trim(),
        enName: enName.trim(),
        category,
        aliases: aliases.trim(),
        description: description.trim(),
        ...(image ? { image: { mime: image.mime, data: image.data } } : {}),
      }
      await createEquipment(payload)
      onCreated()
    } catch (ex) {
      setErr(ex?.message || t('Could not load equipment library'))
      setBusy(false)
    }
  }

  return (
    <form className="eq-form" onSubmit={submit}>
      <h3 style={{ marginBottom: 12 }}>{t('Add equipment')}</h3>

      <label className="eq-field">
        <span className="small muted">{t('Name')} *</span>
        <input
          className="input"
          value={name}
          maxLength={80}
          onChange={e => setName(e.target.value)}
          required
        />
      </label>

      <label className="eq-field">
        <span className="small muted">{t('English name')}</span>
        <input
          className="input"
          value={enName}
          maxLength={80}
          onChange={e => setEnName(e.target.value)}
        />
      </label>

      <div className="eq-field">
        <span className="small muted">{t('Category')}</span>
        <div className="chips wrap" style={{ marginTop: 4 }}>
          {EQUIPMENT_CATEGORIES.map(id => (
            <button
              key={id}
              type="button"
              className={'chip' + (category === id ? ' on' : '')}
              aria-pressed={category === id}
              onClick={() => setCategory(id)}
            >
              {categoryLabel(id)}
            </button>
          ))}
        </div>
      </div>

      <label className="eq-field">
        <span className="small muted">{t('Aliases')}</span>
        <input
          className="input"
          placeholder={t('Comma-separated')}
          value={aliases}
          onChange={e => setAliases(e.target.value)}
        />
      </label>

      <label className="eq-field">
        <span className="small muted">{t('Equipment description')}</span>
        <textarea
          className="input"
          rows={3}
          maxLength={500}
          value={description}
          onChange={e => setDescription(e.target.value)}
        />
      </label>

      <div className="eq-field">
        <span className="small muted">{t('Equipment image')}</span>
        <div className="eq-upload">
          {image
            ? <img className="eq-thumb" src={image.preview} alt="" width="72" height="72" />
            : <div className="eq-thumb eq-thumb-x" aria-hidden="true"><Icon name="kettlebell" /></div>}
          <div className="grow">
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml"
              onChange={onFileChange}
            />
            <div className="small dim" style={{ marginTop: 4 }}>
              {t('PNG, JPEG, WebP or SVG up to 2 MB')}
            </div>
          </div>
          {image && (
            <Button type="button" size="sm" variant="ghost" onClick={clearImage}>
              {t('Remove')}
            </Button>
          )}
        </div>
      </div>

      {err && <div className="small" style={{ color: 'var(--red)', marginBottom: 10 }}>{err}</div>}

      <Button type="submit" variant="primary" disabled={busy}>{t('Save')}</Button>
      <div style={{ height: 6 }} />
      <Button type="button" variant="ghost" className="dim" onClick={close}>{t('Cancel')}</Button>
    </form>
  )
}
