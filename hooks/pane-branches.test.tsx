import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { ALERT_COLOR } from './branches.js'

const SURFACES = ['terminal', 'vscode'] as const
const NOW = Date.parse('2026-12-02T09:00:00Z')
const DAY_S = 24 * 3_600
const ROOT = '/repo'
const BASE = 'master'
const PICKED = 'feature/lab'
const TEAMMATE = 'origin/feature/teammate'
const KEY_TOGGLE = 'repo-branches'
const KEY_COMPARE = 'repo-compare'
const MERGED = 'fix/merged'
const MARKER = 'rel123'
const REFS_LIST = [
  `refs/heads/${BASE}\tabc\t`,
  `refs/heads/${PICKED}\tdef\t`,
  `refs/remotes/origin/HEAD\tabc\trefs/remotes/origin/${BASE}`,
  `refs/remotes/${TEAMMATE}\tfed\t`,
].join('\n')
const FILES = `m1 blob ${MARKER.length}\n${MARKER}\n${BASE}:.release-config.json missing\n${BASE}:.announce-marker missing\n`

const PANE = {
  plugin: 'usage-pane',
  component: 'Pane',
  requestId: 'usage-pane',
  props: {
    title: 'Usage',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 80 },
    view: {},
  },
} as const

const at = (daysAgo: number) => String(Math.floor(NOW / 1000) - daysAgo * DAY_S)

// for-each-ref lines (name, unix time, `ahead behind` vs the compared branch, upstream track) per compared branch;
// the stub adds `ahead behind` vs the release marker from RELEASE.
const REFS: Record<string, string[]> = {
  [BASE]: [
    `${BASE}\t${at(1)}\t0 0\t`,
    `feature/his\t${at(9)}\t0 0\tahead 1`,
    `${PICKED}\t${at(21)}\t14 44\t`,
    `origin\t${at(1)}\t0 0\t`,
    `origin/${BASE}\t${at(1)}\t0 0\t`,
    `${TEAMMATE}\t${at(3)}\t2 5\t`,
    `${MERGED}\t${at(2)}\t0 1\t`,
  ],
  [PICKED]: [
    `${BASE}\t${at(1)}\t44 14\t`,
    `feature/his\t${at(9)}\t3 15\tahead 1`,
    `${PICKED}\t${at(21)}\t0 0\t`,
    `${TEAMMATE}\t${at(3)}\t16 49\t`,
    `${MERGED}\t${at(2)}\t1 15\t`,
  ],
  [TEAMMATE]: [
    `${BASE}\t${at(1)}\t5 2\t`,
    `feature/his\t${at(9)}\t5 7\tahead 1`,
    `${PICKED}\t${at(21)}\t18 49\t`,
    `${TEAMMATE}\t${at(3)}\t0 0\t`,
    `${MERGED}\t${at(2)}\t1 7\t`,
  ],
}

// Against the marker: master and fix/merged are past it, feature/his is released, the rest not merged yet.
const RELEASE: Record<string, string> = {
  [BASE]: '2 0',
  origin: '2 0',
  [`origin/${BASE}`]: '2 0',
  'feature/his': '0 3',
  [PICKED]: '14 40',
  [TEAMMATE]: '2 3',
  [MERGED]: '1 0',
}
const MERGED_INTO_BASE = [BASE, 'origin', `origin/${BASE}`, 'feature/his', MERGED]

function ok(stdout: string) {
  return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
}
const FAIL = { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }

// Stands in for the engine: a git repo on feature/his, clean, one feat since the release marker.
function engine(on: On, ran: string[][]): void {
  on('command.register', () => ({ value: { command: 'usage-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  // Refused: no timers, so only a pick's own refresh can recount the rows.
  on('clock.every', () => ({ deny: 'no timers in this test' }))
  on('clock.now', () => ({ value: NOW }))
  on('session.id', () => ({ value: 'session-now' }))
  on('session.cwd', () => ({ value: ROOT }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('http.fetch', () => {
    throw new Error('offline')
  })
  on('fs.exists', () => ({ value: false }))
  on('fs.list', () => ({ value: [] }))
  on('fs.read', () => {
    throw new Error('ENOENT')
  })
  on('fs.stat', () => {
    throw new Error('ENOENT')
  })
  on('fs.write', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    const args = e.argv.slice(1)
    ran.push(args)
    const [cmd, ...rest] = args
    if (cmd === 'rev-parse' && rest[0] === '--show-toplevel') return ok(ROOT)
    if (cmd === '--no-optional-locks' && rest[0] === 'status') return ok('## feature/his...origin/feature/his [ahead 1]')
    if (cmd === 'cat-file') return e.init?.stdin?.startsWith(`${BASE}:.release-marker\n`) ? ok(FILES) : FAIL
    if (cmd === 'log') return ok('feat: add schedules\nchore: docs')
    if (cmd === 'for-each-ref' && rest.some(a => a.includes('%(symref)'))) return ok(REFS_LIST)
    if (cmd === 'for-each-ref') {
      const ref = Object.keys(REFS).find(r => rest.some(a => a.includes(`ahead-behind:${r})%09%(upstream`)))
      const withRelease = rest.some(a => a.includes(`ahead-behind:${MARKER})`))
      const lines = (ref ? (REFS[ref] ?? []) : []).map(l => (withRelease ? `${l}\t${RELEASE[l.split('\t')[0] ?? '']}\t${MERGED_INTO_BASE.includes(l.split('\t')[0] ?? '') ? '0 1' : '2 1'}` : l))

      return ref ? ok(lines.join('\n')) : FAIL
    }

    return FAIL
  })
  on('session.usage', () => ({
    value: { startedAt: NOW, context: { window: 200_000, percent: 9 }, rateLimits: [], cost: { usd: 1 } },
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
}

test('BRANCHES compares against master by default and against a picked branch on demand', async ($, on) => {
  const ran: string[][] = []
  engine(on, ran)
  await $.session.start({ cwd: ROOT, surface: 'vscode', isInteractive: true })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const row = async (name: string) =>
      (await ui.findAll({ type: 'Text' })).find((t, i, all) => t.text === name && all[i + 1])?.text
    const figures = async (match: RegExp) => (await ui.find({ type: 'Text', text: match }))?.text

    // Default: master preselected, the dropdown lists it first, then recent branches newest first.
    // The first git reading runs on its own after session.start.
    for (let i = 0; i < 100 && !(await ui.find({ key: KEY_COMPARE })); i++) await new Promise(r => setTimeout(r, 10))
    const select = await ui.find({ key: KEY_COMPARE })
    expect(select?.props.value).toBe(BASE)
    expect(select?.props.options).toEqual([
      { value: BASE },
      { value: MERGED },
      { value: TEAMMATE },
      { value: 'feature/his' },
      { value: PICKED },
    ])

    // The summary counts branches, naming what they are ahead of.
    expect(await figures(/^2 branches ahead of master {2}· {2}1 with unpushed commits$/)).toBeDefined()

    // Unreleased: an alert badge while the box is closed, and the release line in warning.
    const badge = await ui.find({ type: 'Text', text: /^● 3 unreleased$/ })
    expect(badge?.props.color).toBe(ALERT_COLOR)
    expect((await ui.find({ type: 'Text', text: /^Release: 1 feat/ }))?.props.color).toBe(ALERT_COLOR)

    await ui.press({ key: KEY_TOGGLE })
    expect(await row(PICKED)).toBe(PICKED)
    expect(await figures(/^14 ahead {2}· {2}44 behind/)).toBeDefined()
    expect(await figures(/^current {2}· {2}1 unpushed/)).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^master$/ })).toBeUndefined()
    // A teammate's branch only on origin; origin/master is hidden behind the local master.
    expect(await row(TEAMMATE)).toBe(TEAMMATE)
    expect(await figures(/^2 ahead {2}· {2}5 behind {2}· {2}remote only/)).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^origin(\/master)?$/ })).toBeUndefined()
    // Row tags: merged-but-unreleased and not-merged-yet, in the alert colour; feature/his is released.
    const tags = (await ui.findAll({ type: 'Text', text: /^● (merged, )?unreleased$/ })).map(t => t.text)
    expect(tags).toEqual(['● merged, unreleased', '● unreleased', '● unreleased'])
    expect((await ui.find({ type: 'Text', text: '● merged, unreleased' }))?.props.color).toBe(ALERT_COLOR)

    // Pick feature/lab: rows recount against it, master now a row; nothing is checked out.
    await ui.select({ key: KEY_COMPARE, value: PICKED })
    expect((await ui.find({ key: KEY_COMPARE }))?.props.value).toBe(PICKED)
    expect(await figures(/^4 branches ahead of feature\/lab {2}·/)).toBeDefined()
    // Release state does not follow the comparison.
    expect(await ui.find({ type: 'Text', text: /^● 3 unreleased$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '● merged, unreleased' })).toBeDefined()
    expect(await row(BASE)).toBe(BASE)
    expect(await figures(/^44 ahead {2}· {2}14 behind/)).toBeDefined()
    expect(await figures(/^current {2}· {2}3 ahead {2}· {2}15 behind {2}· {2}1 unpushed/)).toBeDefined()
    expect(ran.some(a => a[0] === 'switch' || a[0] === 'checkout')).toBe(false)
    expect(ran.some(a => a[0] === 'fetch' && a.includes('--prune'))).toBe(true)

    // An origin-only branch can be the comparison too.
    await ui.select({ key: KEY_COMPARE, value: TEAMMATE })
    expect((await ui.find({ key: KEY_COMPARE }))?.props.value).toBe(TEAMMATE)
    expect(await figures(/^5 ahead {2}· {2}2 behind/)).toBeDefined()

    // Back to master for the next surface.
    await ui.select({ key: KEY_COMPARE, value: BASE })
    expect((await ui.find({ key: KEY_COMPARE }))?.props.value).toBe(BASE)
    await ui.press({ key: KEY_TOGGLE })
    await ui.unmount()
  }
})
