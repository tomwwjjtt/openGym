import { useCallback, useEffect, useId, useState } from 'react'
import { fetchEquipmentUsage } from '../lib/equipment-api.js'
import { adminT } from '../lib/admin-i18n.js'
import { useLang } from '../lib/i18n.js'
import { fmtNum } from '../lib/format.ts'
import Icon from './Icon.jsx'
import { Button } from './ui.jsx'

const rel = ts => {
  if (!ts) return adminT('never')
  const s = Math.max(0, (Date.now() - new Date(ts).getTime()) / 1000)
  if (s < 60) return adminT('just now')
  if (s < 3600) return adminT('{0} min ago', Math.floor(s / 60))
  if (s < 86400) return adminT('{0} h ago', Math.floor(s / 3600))
  return adminT('{0} d ago', Math.floor(s / 86400))
}

export default function EquipmentUsageSheet({ close }) {
  useLang()
  const titleId = useId()
  const capId = useId()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetchEquipmentUsage()
      setData(res)
    } catch (e) {
      setError(e?.message || adminT('Failed to load'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const limit = data?.hourlyLimit || 20
  const totals = data?.totals || { requests: 0, success: 0, failed: 0, images: 0, matched: 0, unmatched: 0 }
  const byUser = Array.isArray(data?.byUser) ? data.byUser : []
  const recent = Array.isArray(data?.recent) ? data.recent : []

  const tableStyle = {
    '--label-2': `"${adminT('Last hour')}"`,
    '--label-3': `"${adminT('Today')}"`,
    '--label-4': `"${adminT('Total')}"`,
    '--label-5': `"${adminT('Images')}"`,
    '--label-6': `"${adminT('Last used')}"`,
  }

  return (
    <div className="eq-usage-sheet" aria-labelledby={titleId}>
      <div className="eq-scan-head">
        <div>
          <h2 id={titleId} className="eq-scan-title">{adminT('Equipment recognition usage')}</h2>
          <div className="small muted">
            {adminT('Quota: {0} scans/hour per user', fmtNum(limit))}
          </div>
        </div>
        <div className="row" style={{ gap: 4 }}>
          <button type="button" className="iconbtn" onClick={load} disabled={loading} aria-label={adminT('refresh')}>
            <Icon name="reset" />
          </button>
          <button type="button" className="iconbtn" onClick={close} aria-label={adminT('Close')}>
            <Icon name="xmark" />
          </button>
        </div>
      </div>

      {error && (
        <div className="eq-scan-banner bad" role="alert">
          <Icon name="warning" />
          <span className="grow">{error}</span>
          <Button type="button" size="sm" variant="tinted" onClick={load}>{adminT('Try again')}</Button>
        </div>
      )}

      {loading && !data && (
        <div className="empty">{adminT('Loading…')}</div>
      )}

      {data && (
        <>
          <div className="tiles eq-usage-tiles">
            <div className="tile">
              <div className="l">{adminT('Total scans')}</div>
              <div className="v v-sm">{fmtNum(totals.requests)}</div>
              <div className="eq-usage-sub">{adminT('{0} ok · {1} failed', fmtNum(totals.success), fmtNum(totals.failed))}</div>
            </div>
            <div className="tile">
              <div className="l">{adminT('Images analyzed')}</div>
              <div className="v v-sm">{fmtNum(totals.images)}</div>
              <div className="eq-usage-sub">{adminT('{0} matched · {1} new', fmtNum(totals.matched), fmtNum(totals.unmatched))}</div>
            </div>
            <div className="tile">
              <div className="l">{adminT('Last hour')}</div>
              <div className="v v-sm">{fmtNum(data.lastHour?.requests || 0)}</div>
              <div className="eq-usage-sub">{adminT('{0} images', fmtNum(data.lastHour?.images || 0))}</div>
            </div>
            <div className="tile">
              <div className="l">{adminT('Today')}</div>
              <div className="v v-sm">{fmtNum(data.today?.requests || 0)}</div>
              <div className="eq-usage-sub">{adminT('{0} images', fmtNum(data.today?.images || 0))}</div>
            </div>
          </div>

          <section className="eq-scan-section">
            <h3 className="sec" id={capId}>{adminT('Usage by user')}</h3>
            {byUser.length === 0 ? (
              <div className="adm-empty">{adminT('No recognition scans yet.')}</div>
            ) : (
              <div tabIndex={0} role="region" aria-labelledby={capId} className="eq-usage-table-wrap">
                <table className="eq-usage-table" style={tableStyle}>
                  <caption className="visually-hidden">{adminT('Usage by user')}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{adminT('Username')}</th>
                      <th scope="col">{adminT('Last hour')}</th>
                      <th scope="col">{adminT('Today')}</th>
                      <th scope="col">{adminT('Total')}</th>
                      <th scope="col">{adminT('Images')}</th>
                      <th scope="col">{adminT('Last used')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byUser.map(u => {
                      const hot = u.lastHourUsed >= u.hourlyLimit
                      const warm = !hot && u.lastHourUsed >= Math.ceil(u.hourlyLimit * 0.75)
                      return (
                        <tr key={u.uid}>
                          <th scope="row">{u.name}</th>
                          <td>
                            <span className={'adm-pill' + (hot ? ' bad' : warm ? ' warn' : '')}>
                              {fmtNum(u.lastHourUsed)} / {fmtNum(u.hourlyLimit)}
                            </span>
                          </td>
                          <td>{fmtNum(u.todayRequests)}</td>
                          <td>{fmtNum(u.totalRequests)}</td>
                          <td>{fmtNum(u.totalImages)}</td>
                          <td>{rel(u.lastAt)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="eq-scan-section">
            <h3 className="sec">{adminT('Recent scans')}</h3>
            {recent.length === 0 ? (
              <div className="adm-empty">{adminT('No recognition scans yet.')}</div>
            ) : (
              <div className="adm-log">
                {recent.map((r, idx) => (
                  <div key={`${r.at}-${idx}`} className="adm-log-row">
                    <span>
                      <b>{r.userName}</b>
                      {' · '}
                      {adminT('{0} images', fmtNum(r.imageCount))}
                      {r.outcome === 'ok' && <> · {adminT('{0} matched · {1} new', fmtNum(r.matchedCount), fmtNum(r.unmatchedCount))}</>}
                      {' · '}
                      <span style={{ color: r.outcome === 'ok' ? 'var(--acc-ink)' : 'var(--red)' }}>
                        {r.outcome === 'ok' ? adminT('ok') : (r.errorClass || adminT('failed'))}
                      </span>
                      {r.model ? ` · ${r.model}` : ''}
                      {r.ms ? ` · ${Math.round(r.ms / 1000)}s` : ''}
                    </span>
                    <span className="when">{rel(r.at)}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <div className="adm-hint" style={{ marginTop: 10 }}>
            {adminT('Counts and metadata only. Uploaded photos and recognized equipment details are never stored.')}
          </div>
        </>
      )}
    </div>
  )
}
