import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { countedS } from '../lib/counted-log.js'
import { EXIDX } from '../lib/exercises.ts'
import { workoutAt, workoutDay } from '../lib/history.ts'
import { isWarmupRow } from '../lib/workout-model.ts'
import { MUSCLES, MUSCLE_NAME, loadOfWorkouts, musclesOf } from '../lib/muscles.ts'
import { LB_TO_KG, fatigueOf } from '../lib/recovery.ts'
import { fatigueStateOf, fatigueRecoveryMs, fmtRecoveryIn, recoveryEtas, fmtRecoveryShort, fmtReadyAt } from '../lib/recovery-view.js'
import { activityStimuli } from '../lib/activities.js'
import { fmtDate, fmtNum } from '../lib/format.ts'
import { t, tn } from '../lib/i18n.js'
import BodyMap from './BodyMap.jsx'
import CardHead from './CardHead.jsx'
import Icon from './Icon.jsx'
import { Button } from './ui.jsx'

const WINDOW_DAYS = 7
const MAX_ROWS = 6
// Ordered 3 > 2 > 1 so regionLevel()'s Math.max deltoid blending prioritizes Red > Yellow > Green.
const LEVEL_OF = { ready: 1, recovering: 2, fatigued: 3 }
const LABEL_OF = { ready: 'Ready', recovering: 'Recovering', fatigued: 'Fatigued' }

function profileBodyweightKg(S) {
  const entries = S.bodyweight || []
  if (!entries.length) return null
  const last = entries.slice().sort((a, b) => String(a.d).localeCompare(String(b.d))).at(-1)
  if (!last || !(last.w > 0)) return null
  return S.unit === 'lb' ? last.w * LB_TO_KG : last.w
}

function latestMuscleDays(workouts) {
  const latest = {}
  for (const w of workouts || []) {
    const ts = workoutAt(w)
    if (!Number.isFinite(ts)) continue
    const day = workoutDay(w) || w.d || null
    for (const entry of w.entries || []) {
      if (!(entry.sets || []).some(s => s?.done === true && !isWarmupRow(s))) continue
      const ex = EXIDX[entry.id] || entry.exercise || entry
      for (const slug of Object.keys(musclesOf(ex))) {
        if (!latest[slug] || ts > latest[slug].ts) latest[slug] = { ts, day }
      }
    }
  }
  return latest
}

const round1 = n => Math.round((Number(n) || 0) * 10) / 10

export default function HomeMuscleCard({ S }) {
  const nav = useNavigate()
  const [sel, setSel] = useState(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const onTick = () => { if (!document.hidden) setTick(n => n + 1) }
    const iv = setInterval(onTick, 60000)
    document.addEventListener('visibilitychange', onTick)
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', onTick) }
  }, [])

  const logS = countedS(S)
  const workouts = logS.workouts || []
  const now = useMemo(() => Date.now(), [tick, workouts, S.activities, S.activityRecovery])
  const bodyweightKg = useMemo(() => profileBodyweightKg(S), [S.bodyweight, S.unit])

  const fatigue = useMemo(
    () => fatigueOf(workouts, now, { bodyweightKg, unit: S.unit, activities: activityStimuli(S, now) }),
    [workouts, now, bodyweightKg, S.unit, S.activities, S.activityRecovery] // eslint-disable-line react-hooks/exhaustive-deps
  )

  const { states, levels } = useMemo(() => {
    const st = {}, lv = {}
    for (const m of MUSCLES) {
      const s = fatigueStateOf(fatigue[m] || 0)
      st[m] = s
      lv[m] = LEVEL_OF[s] || 1
    }
    return { states: st, levels: lv }
  }, [fatigue])

  const recentWorkouts = useMemo(
    () => workouts.filter(w => { const ts = workoutAt(w); return Number.isFinite(ts) && ts > now - WINDOW_DAYS * 86400000 }),
    [workouts, now]
  )
  const recentLoad = useMemo(() => loadOfWorkouts(recentWorkouts, null), [recentWorkouts])
  const lastTrained = useMemo(() => latestMuscleDays(workouts), [workouts])
  const etas = useMemo(() => recoveryEtas(fatigue, now), [fatigue, now])

  const rows = useMemo(() => {
    const etaBySlug = new Map(etas.map(e => [e.slug, e]))
    const active = etas
      .map(e => ({
        slug: e.slug,
        state: e.state,
        sets7d: round1(recentLoad[e.slug]),
        lastDay: lastTrained[e.slug]?.day || null,
        eta: e,
      }))
      .sort((a, b) => (LEVEL_OF[b.state] - LEVEL_OF[a.state]) || (b.eta.ms - a.eta.ms) || (b.sets7d - a.sets7d))
    const restedRecent = MUSCLES
      .filter(m => !etaBySlug.has(m) && round1(recentLoad[m]) > 0)
      .map(m => ({
        slug: m,
        state: states[m] || 'ready',
        sets7d: round1(recentLoad[m]),
        lastDay: lastTrained[m]?.day || null,
        eta: null,
      }))
      .sort((a, b) => (lastTrained[b.slug]?.ts || 0) - (lastTrained[a.slug]?.ts || 0) || b.sets7d - a.sets7d)
    return [...active, ...restedRecent].slice(0, MAX_ROWS)
  }, [etas, recentLoad, lastTrained, states])

  const toggleSel = m => setSel(cur => (cur === m ? null : m))
  const selState = sel ? (states[sel] || 'ready') : null
  const selSets = sel ? round1(recentLoad[sel]) : 0
  const selLastDay = sel ? (lastTrained[sel]?.day || null) : null
  const selRecovery = sel ? fatigueRecoveryMs(fatigue[sel] || 0, sel) : { toRecoveringMs: null, toReadyMs: null }

  const sub = recentWorkouts.length > 0
    ? `${t('Last 7 days')} · ${tn('{0} workout', '{0} workouts', recentWorkouts.length)}`
    : t('Last 7 days')

  return (
    <div className="card home-muscle-card" data-home-muscles>
      <CardHead icon="figureStrength" tint="var(--green)" title={t('Muscle map')} sub={sub}
        action={<Button size="sm" variant="ghost" trailingIcon="chevronRight" onClick={() => nav('/stats?section=lifts')}>{t('Stats')}</Button>} />
      <div className="hm-status-body">
        <div className="hm-status-visual">
          <BodyMap className="tappable hm-status" levels={levels} body={S.body} selected={sel} onMuscle={toggleSel} />
          <div className="hm-legend hm-status-legend" aria-label={t('Muscle map')}>
            <span className="hm-status-key"><i className="rec-dot ready" aria-hidden="true" />{t('Ready')}</span>
            <span className="hm-status-key"><i className="rec-dot" aria-hidden="true" />{t('Recovering')}</span>
            <span className="hm-status-key"><i className="rec-dot fatigued" aria-hidden="true" />{t('Fatigued')}</span>
          </div>
        </div>
        <div className="hm-status-info">
          {sel ? (
            <div className="hm-status-sel" data-selected-muscle={sel}>
              <div className="hm-status-sel-top">
                <b>{t(MUSCLE_NAME[sel])}</b>
                <span className={'hm-status-pill ' + selState}>{t(LABEL_OF[selState])}</span>
                <button type="button" className="mchip mfind"
                  aria-label={t('Exercises for {0}', t(MUSCLE_NAME[sel]))}
                  onClick={() => nav('/muscles?m=' + encodeURIComponent(sel), { state: { from: '/home' } })}>
                  {t('Exercises')}<Icon name="chevronRight" />
                </button>
              </div>
              <div className="small muted hm-status-sel-meta">
                <span>{t('Last 7 days')}: <b>{t('{0} sets', fmtNum(selSets))}</b></span>
                <span> · {selLastDay ? fmtDate(selLastDay, true) : t('not trained')}</span>
              </div>
              {(selRecovery.toRecoveringMs != null || selRecovery.toReadyMs != null) && (
                <div className="small dim hm-status-sel-eta">
                  {selRecovery.toRecoveringMs != null && <div>{t('Recovering {0}', fmtRecoveryIn(selRecovery.toRecoveringMs))}</div>}
                  {selRecovery.toReadyMs != null && <div>{t('Ready {0}', fmtRecoveryIn(selRecovery.toReadyMs))} ({fmtReadyAt(now + selRecovery.toReadyMs, now)})</div>}
                </div>
              )}
            </div>
          ) : (
            <div className="small dim hm-status-hint">{t('See which muscles got the work and which still need rest. Tap one for details.')}</div>
          )}

          {rows.length > 0 ? (
            <div className="rec-etas hm-status-list" data-home-muscle-rows>
              {rows.map(r => (
                <button type="button" key={r.slug} className={'rec-eta' + (sel === r.slug ? ' on' : '')}
                  data-muscle-row={r.slug} aria-pressed={sel === r.slug} onClick={() => toggleSel(r.slug)}>
                  <span className={'rec-dot ' + r.state} aria-hidden="true" />
                  <span className="rec-n">{t(MUSCLE_NAME[r.slug])}</span>
                  <span className="rec-t">{r.sets7d > 0 ? t('{0} sets', fmtNum(r.sets7d)) : ''}</span>
                  <span className="rec-at">{r.eta ? fmtRecoveryShort(r.eta.ms) : r.lastDay ? fmtDate(r.lastDay, true) : t('Ready')}</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="small muted hm-status-empty">{t('No muscle work in this period.')}</div>
          )}
        </div>
      </div>
    </div>
  )
}
