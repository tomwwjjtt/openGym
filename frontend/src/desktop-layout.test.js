import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

function mediaBody(query) {
  const at = css.indexOf(`@media ${query}{`)
  expect(at, query).toBeGreaterThanOrEqual(0)
  let depth = 0
  const open = css.indexOf('{', at)
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i)
  }
  throw new Error('unclosed ' + query)
}

const ruleIn = (text, sel) => {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text.match(new RegExp(`(?:^|[}\\s])${esc}\\s*\\{([^}]*)\\}`))?.[1] || ''
}

const desktop = mediaBody('(min-width:1000px)')

describe('desktop layout (≥1000px)', () => {
  it('hides the sidebar brand on mobile and renders #tabbar as a 232px left sidebar on desktop', () => {
    expect(ruleIn(css, '.tabbar-brand')).toMatch(/display:none/)
    expect(ruleIn(desktop, '.tabbar-brand')).toMatch(/display:flex/)
    expect(ruleIn(desktop, 'body:has(#tabbar)')).toMatch(/padding-inline-start:232px/)
    const bar = ruleIn(desktop, '#tabbar')
    expect(bar).toMatch(/width:232px/)
    expect(bar).toMatch(/flex-direction:column/)
  })

  it('centers sheets as desktop modal dialogs and hides the drag grab handle', () => {
    const sheet = ruleIn(desktop, '.sheet,.sheet:has(.picker-search),.sheet:has(.kb-lift)')
    expect(sheet).toMatch(/inset:0/)
    expect(sheet).toMatch(/margin:auto/)
    expect(ruleIn(desktop, '.sheet .grab')).toMatch(/display:none/)
  })

  it('uses 2-column desktop grids on dashboard/category pages and a 460px card for login', () => {
    for (const sel of ['.home-page', '.stats-sect', '.settings-root', '.tools-page', '#app .narrow.plan .list.plan-week']) {
      const r = ruleIn(desktop, sel)
      expect(r, sel).toMatch(/display:grid/)
      expect(r, sel).toMatch(/repeat\(2,minmax\(0,1fr\)\)/)
    }
    const login = ruleIn(desktop, '.narrow.login-screen')
    expect(login).toMatch(/max-width:460px/)
    expect(login).toMatch(/background:var\(--surface\)/)
  })
})
