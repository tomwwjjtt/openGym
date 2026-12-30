import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { effectiveLang } from '../lib/default-lang.js'
import { t, baseLang, exerciseNameFor, exerciseNameClass } from '../lib/i18n.js'
import { fmtNum, exerciseNameText, capFirst } from '../lib/format.ts'
import { said } from '../lib/a11y-name.js'
import { BODYPARTS, allExercises } from '../lib/exercises.ts'
import { searchWithBrands } from '../lib/brand-search.js'
import { MUSCLE_NAME } from '../lib/muscles.ts'
import { bestWeightFor } from '../lib/history.ts'
import { isFav } from '../lib/favourites.js'
import { useAutoMore } from '../lib/use-auto-more.js'
import {
  fetchEquipmentItem,
  updateEquipment,
  deleteEquipment,
  equipmentImageUrl,
  getCachedCatalog,
  loadEquipmentCatalog,
} from '../lib/equipment-api.js'
import { isItemSelectedInProfile, toggleGymEquipment } from '../lib/gym-equipment.js'
import { exercisesForEquipment } from '../lib/equipment-exercises.js'
import { categoryLabel, displayName, secondaryName, BodyPartPicker } from './Equipment.jsx'
import { exerciseDetailSheet, addToRoutineSheet, confirmSheet } from '../sheets.jsx'
import { Thumb } from '../components/Media.jsx'
import ExerciseViewToggle from '../components/ExerciseViewToggle.jsx'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'

export default function EquipmentDetail() {
  const { id } = useParams()
  const nav = useNavigate()
  const loc = useLocation()
  const S = useStore(s => s.S)
  const update = useStore(s => s.update)
  const config = useStore(s => s.config)
  const isZh = baseLang(effectiveLang(S, config)) === 'zh'

  const seeded = loc.state?.item?.id === id ? loc.state.item : null
  const [item, setItem] = useState(seeded)
  const [canManage, setCanManage] = useState(!!loc.state?.canManage)
  const [loading, setLoading] = useState(!seeded)
  const [error, setError] = useState('')
  const [q, setQ] = useState('')
  const [bp, setBp] = useState('')
  const [shown, setShown] = useState(40)
  const moreRef = useAutoMore(() => setShown(s => s + 40))
  const reqSeq = useRef(0)

  const load = useCallback(async signal => {
    const seq = ++reqSeq.current
    if (!seeded) setLoading(true)
    setError('')
    try {
      const res = await fetchEquipmentItem(id, { signal })
      if (seq !== reqSeq.current) return
      setItem(res.item)
      setCanManage(!!res.canManage)
    } catch (e) {
      if (e?.name === 'AbortError' || seq !== reqSeq.current) return
      setError(e?.status === 404 ? t('Equipment not found') : (e?.message || t('Could not load equipment library')))
    } finally {
      if (seq === reqSeq.current) setLoading(false)
    }
  }, [id, seeded])

  useEffect(() => {
    const ctl = new AbortController()
    load(ctl.signal)
    return () => ctl.abort()
  }, [load])

  const matchedAll = useMemo(() => (item ? exercisesForEquipment(item, S) : []), [item, S])
  const bpOpts = useMemo(() => {
    const have = new Set(matchedAll.map(e => e.bp).filter(Boolean))
    return BODYPARTS.filter(b => have.has(b))
  }, [matchedAll])
  const activeBp = bpOpts.includes(bp) ? bp : ''
  const filtered = useMemo(() => {
    const inPart = activeBp ? matchedAll.filter(e => e.bp === activeBp) : matchedAll
    return q.trim() ? searchWithBrands(inPart, S, q) : inPart
  }, [matchedAll, activeBp, q, S])
  const narrowed = !!(q.trim() || activeBp)

  const handleDelete = () => {
    if (!item) return
    confirmSheet({
      title: t('Delete equipment'),
      message: t('Delete this custom equipment item from the shared library?'),
      confirmText: t('Delete'),
      danger: true,
      onConfirm: async () => {
        try {
          await deleteEquipment(item.id)
          useUI.getState().toast(t('Equipment deleted'))
          nav('/equipment', { replace: true })
        } catch (e) {
          useUI.getState().toast(e?.message || t('Could not load equipment library'))
        }
      },
    })
  }

  const openBodyPartsSheet = () => {
    if (!item) return
    useUI.getState().openSheet(close => (
      <EditBodyPartsSheet
        item={item}
        close={close}
        onSaved={updated => {
          setItem(updated)
          close()
          useUI.getState().toast(t('Saved'))
        }}
      />
    ))
  }

  const openLinkSheet = () => {
    if (!item) return
    useUI.getState().openSheet(close => (
      <LinkExercisesSheet
        item={item}
        S={S}
        isZh={isZh}
        close={close}
        onSaved={updated => {
          setItem(updated)
          close()
          useUI.getState().toast(t('Linked exercises updated'))
        }}
      />
    ))
  }

  const renderRow = e => {
    const best = bestWeightFor(S, e.id)
    return (
      <div key={e.id} className="item tap-host">
        <Thumb ex={e} />
        <button type="button" className="grow item-open tap-main" aria-haspopup="dialog" onClick={() => exerciseDetailSheet(e)}>
          <span className={`tt ${exerciseNameClass(e)}`}>
            {isFav(S, e.id) && <Icon name="starFill" className="fav-star" />}
            <bdi>{exerciseNameFor(e)}</bdi>
          </span>
          <span className="ss capitalize">{t(MUSCLE_NAME[e.tg] || e.tg || e.bp)} · {t(e.eq)}</span>
        </button>
        {best > 0 && <span className="tag acc">{fmtNum(best)}</span>}
        <button
          type="button"
          className="iconbtn lib-add"
          aria-label={t('Add “{0}” to my plan', said(exerciseNameText(e)))}
          title={t('Add to my plan')}
          onClick={() => addToRoutineSheet(e)}
        >
          <Icon name="plus" />
        </button>
      </div>
    )
  }

  const title = item ? displayName(item, isZh) : t('Equipment library')
  const sub = item ? secondaryName(item, isZh) : ''
  const activeProf = (S.equipProfiles || []).find(p => p && p.id === S.activeEquipId) || null
  const inGym = item ? isItemSelectedInProfile(activeProf, item, getCachedCatalog()) : false

  const onToggleGym = async () => {
    if (!item) return
    let map = getCachedCatalog()
    if (!map.size) {
      map = await loadEquipmentCatalog().catch(() => new Map())
    }
    update(s => { toggleGymEquipment(s, item, map) })
  }

  return <>
    <div className="hdr">
      <button type="button" className="iconbtn" data-back="/equipment" onClick={() => nav('/equipment')} aria-label={t('Equipment library')}>
        <Icon name="chevronLeft" />
      </button>
      <div style={{ flex: 1, minWidth: 0, marginInlineStart: 12 }}>
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      {item && (
        <div className="row" style={{ gap: 6, flex: 'none', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <Button
            type="button"
            size="sm"
            variant={inGym ? 'primary' : 'tinted'}
            icon={inGym ? 'check' : 'plus'}
            aria-pressed={inGym}
            data-eq-gym-toggle
            onClick={onToggleGym}
          >
            {t('My gym')}
          </Button>
          {canManage && !item.builtin && <>
            <Button size="sm" variant="tinted" icon="pencil" onClick={openBodyPartsSheet} data-eq-bp>
              {t('Body part')}
            </Button>
            <Button size="sm" variant="tinted" icon="link" onClick={openLinkSheet} data-eq-link>
              {t('Link exercises')}
            </Button>
            <Button size="sm" variant="danger" icon="trash" onClick={handleDelete} data-eq-del aria-label={t('Delete equipment')} />
          </>}
        </div>
      )}
    </div>

    {error && !item && (
      <div className="empty">
        <div className="ico"><Icon name="kettlebell" /></div>
        <div style={{ marginBottom: 10 }}>{error}</div>
        <Button size="sm" variant="tinted" onClick={() => load()}>{t('Retry')}</Button>
      </div>
    )}

    {loading && !item && (
      <div className="empty">{t('Loading…')}</div>
    )}

    {item && <>
      <section className="eq-hero">
        {item.image
          ? <img className="eq-detail-img" src={equipmentImageUrl(item.image)} alt={title} width="96" height="96" />
          : <div className="eq-detail-img eq-thumb-x" aria-hidden="true"><Icon name="kettlebell" /></div>}
        <div className="eq-body">
          <div className="eq-tags">
            <span className="tag">{categoryLabel(item.category)}</span>
            <span className={'tag' + (!item.builtin ? ' acc' : '')}>
              {item.builtin ? t('Built-in') : t('Custom')}
            </span>
            {item.catalogueKey && <code>{item.catalogueKey}</code>}
          </div>
          {Array.isArray(item.bodyParts) && item.bodyParts.length > 0 && (
            <div className="eq-bps">
              {item.bodyParts.map(b => <span key={b} className="tag">{capFirst(t(b))}</span>)}
            </div>
          )}
          {Array.isArray(item.aliases) && item.aliases.length > 0 && (
            <div className="muted small">{t('Aliases')}: {item.aliases.join(', ')}</div>
          )}
          {item.description && <p className="eq-detail-desc">{item.description}</p>}
        </div>
      </section>

      <div className="eq-ex-hdr">
        <h2 className="sec">{t('Associated exercises')}</h2>
        <span className="eq-cnt">{fmtNum(matchedAll.length)}</span>
      </div>

      {matchedAll.length === 0 ? (
        <div className="empty">
          <div className="ico"><Icon name="dumbbell" /></div>
          <div style={{ marginBottom: 10 }}>{t('No associated exercises yet')}</div>
          {canManage && !item.builtin && (
            <Button size="sm" variant="tinted" icon="link" onClick={openLinkSheet}>
              {t('Link exercises')}
            </Button>
          )}
        </div>
      ) : <>
        <div className="search-row" style={{ marginBottom: 10 }}>
          <div className={'search' + (narrowed ? ' has-count' : '') + (q ? ' has-clear' : '')}>
            <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
            <input
              className="input"
              placeholder={t('Search…')}
              value={q}
              onChange={e => { setQ(e.target.value); setShown(40) }}
            />
            {narrowed && <span className="search-count" role="status">{fmtNum(filtered.length)}</span>}
            {q && <button type="button" className="clear" onClick={() => { setQ(''); setShown(40) }} aria-label={t('Clear')}><Icon name="xmark" /></button>}
          </div>
          <ExerciseViewToggle />
        </div>

        {bpOpts.length > 1 && (
          <div className="chips lib-filters">
            {bpOpts.map(b => (
              <button
                key={b}
                type="button"
                className={'chip' + (activeBp === b ? ' on ichip' : '')}
                aria-pressed={activeBp === b}
                onClick={() => { setBp(activeBp === b ? '' : b); setShown(40) }}
              >
                {capFirst(t(b))}{activeBp === b && <Icon name="xmark" />}
              </button>
            ))}
          </div>
        )}

        <div className={'list' + (S.exerciseView === 'cards' ? ' ex-grid' : '')}>
          {filtered.slice(0, shown).map(renderRow)}
          {filtered.length === 0 && (
            <div className="empty"><div className="ico"><Icon name="magnifier" /></div>{t('No match')}</div>
          )}
        </div>

        {filtered.length > shown && (
          <>
            <div style={{ height: 10 }} />
            <Button ref={moreRef} onClick={() => setShown(s => s + 40)}>{t('Show more')}</Button>
          </>
        )}
      </>}
    </>}
  </>
}

function EditBodyPartsSheet({ item, close, onSaved }) {
  const [bodyParts, setBodyParts] = useState(() => (Array.isArray(item.bodyParts) ? item.bodyParts : []))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const save = async () => {
    setBusy(true)
    setErr('')
    try {
      const res = await updateEquipment(item.id, { bodyParts })
      onSaved(res.item)
    } catch (e) {
      setErr(e?.message || t('Could not load equipment library'))
      setBusy(false)
    }
  }

  return (
    <div className="eq-form">
      <h3 style={{ marginBottom: 12 }}>{t('Body part')}</h3>
      <BodyPartPicker value={bodyParts} onChange={setBodyParts} />
      {err && <div className="small" style={{ color: 'var(--red)', margin: '8px 0' }}>{err}</div>}
      <Button variant="primary" disabled={busy} onClick={save}>{t('Save')}</Button>
      <div style={{ height: 6 }} />
      <Button variant="ghost" className="dim" onClick={close}>{t('Cancel')}</Button>
    </div>
  )
}

function LinkExercisesSheet({ item, S, close, onSaved }) {
  const [q, setQ] = useState('')
  const [selected, setSelected] = useState(() => new Set(Array.isArray(item.exerciseIds) ? item.exerciseIds : []))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const all = useMemo(() => allExercises(S), [S])
  const results = useMemo(() => {
    const base = q.trim() ? searchWithBrands(all, S, q) : all
    const picked = []
    const rest = []
    for (const e of base) {
      if (selected.has(e.id)) picked.push(e)
      else rest.push(e)
    }
    return [...picked, ...rest].slice(0, 60)
  }, [all, S, q, selected])

  const toggle = exId => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(exId)) next.delete(exId)
      else next.add(exId)
      return next
    })
  }

  const save = async () => {
    setBusy(true)
    setErr('')
    try {
      const res = await updateEquipment(item.id, { exerciseIds: [...selected] })
      onSaved(res.item)
    } catch (e) {
      setErr(e?.message || t('Could not load equipment library'))
      setBusy(false)
    }
  }

  return (
    <div className="eq-form">
      <h3 style={{ marginBottom: 4 }}>{t('Link exercises')}</h3>
      <div className="muted small" style={{ marginBottom: 10 }}>{t('{0} selected', fmtNum(selected.size))}</div>
      <div className="search" style={{ marginBottom: 10 }}>
        <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
        <input className="input" placeholder={t('Search…')} value={q} onChange={e => setQ(e.target.value)} />
        {q && <button type="button" className="clear" onClick={() => setQ('')} aria-label={t('Clear')}><Icon name="xmark" /></button>}
      </div>
      <div className="eq-pick-list">
        {results.map(e => {
          const on = selected.has(e.id)
          return (
            <label key={e.id} className={'eq-pick-row' + (on ? ' on' : '')}>
              <input type="checkbox" checked={on} onChange={() => toggle(e.id)} />
              <div className="grow" style={{ minWidth: 0 }}>
                <div className={`tt ${exerciseNameClass(e)}`}>{exerciseNameFor(e)}</div>
                <div className="ss capitalize">{t(MUSCLE_NAME[e.tg] || e.tg || e.bp)} · {t(e.eq)}</div>
              </div>
            </label>
          )
        })}
      </div>
      {err && <div className="small" style={{ color: 'var(--red)', margin: '8px 0' }}>{err}</div>}
      <div style={{ height: 12 }} />
      <Button variant="primary" disabled={busy} onClick={save}>{t('Save')}</Button>
      <div style={{ height: 6 }} />
      <Button variant="ghost" className="dim" onClick={close}>{t('Cancel')}</Button>
    </div>
  )
}
