import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { dayKey, LEDGER_VERSION } from './ledger.js'
import type { Ledger, RepoDay } from './ledger.js'
import { SCAN_VERSION } from './scanner.js'

const SURFACES = ['terminal', 'vscode'] as const
const SESSION_ID = 'session-now'
const NOW = Date.parse('2026-12-02T09:00:00Z')
const DAY_MS = 24 * 3_600_000
const HOUR_MS = 3_600_000
const MODEL = 'claude-opus-5-5'
const REPO_COUNT = 10
const DATA_DIR = '/.claude/usage-pane'
const SCAN_FILE = 'scan.json'
const LEDGER_FILE = `ledger-${dayKey(NOW).slice(0, 7)}.json`

const PANE = {
  plugin: 'usage-pane',
  component: 'Pane',
  requestId: 'usage-pane',
  props: {
    title: 'Usage',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 80 },
    view: {},
  },
} as const

const repoKey = (i: number) => `c:/repos/repo-${String(i).padStart(2, '0')}`
const repoName = (i: number) => `repo-${String(i).padStart(2, '0')}`

// Ten repos today, repo-01 biggest (1M in + 100k out on Opus 5.5 = $6.00, 1 h); one repo yesterday.
function seedLedger(): Ledger {
  const today: Record<string, RepoDay> = {}
  for (let i = 1; i <= REPO_COUNT; i++) {
    const scale = REPO_COUNT + 1 - i
    today[repoKey(i)] = {
      models: { [MODEL]: [100_000 * scale, 10_000 * scale, 0, 0, 0] },
      spans: [[NOW - HOUR_MS, NOW - HOUR_MS + (i === 1 ? HOUR_MS : 60_000)]],
    }
  }
  const yesterday: Record<string, RepoDay> = {
    [repoKey(1)]: { models: { [MODEL]: [500_000, 0, 0, 0, 0] }, spans: [[NOW - DAY_MS, NOW - DAY_MS + 60_000]] },
  }

  return { version: LEDGER_VERSION, days: { [dayKey(NOW)]: today, [dayKey(NOW - DAY_MS)]: yesterday } }
}

function seedScan() {
  const keys = Array.from({ length: REPO_COUNT }, (_, i) => repoKey(i + 1))

  return {
    version: SCAN_VERSION,
    files: {},
    recent: {},
    old: {},
    roots: {},
    tops: keys,
    names: Object.fromEntries(keys.map((k, i) => [k, repoName(i + 1)])),
  }
}

// Stands in for the engine: git fails, the data folder holds a saved scan and one month's ledger.
function engine(on: On): void {
  const files = new Map<string, string>([
    [SCAN_FILE, JSON.stringify(seedScan())],
    [LEDGER_FILE, JSON.stringify(seedLedger())],
  ])
  const dataFile = (path: string) => {
    const norm = path.replace(/\\/g, '/')
    const at = norm.lastIndexOf(`${DATA_DIR}/`)

    return at < 0 ? null : norm.slice(at + DATA_DIR.length + 1)
  }
  const isDataDir = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').endsWith(DATA_DIR)

  on('command.register', () => ({ value: { command: 'usage-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: NOW }))
  on('session.id', () => ({ value: SESSION_ID }))
  on('session.cwd', () => ({ value: '/' }))
  on('session.model', () => ({ value: MODEL }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('http.fetch', () => {
    throw new Error('offline')
  })
  on('fs.exists', (_, e) => {
    const name = dataFile(e.path)

    return { value: name !== null && files.has(name) }
  })
  on('fs.read', (_, e) => {
    const name = dataFile(e.path)
    const text = name === null ? undefined : files.get(name)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)

    return { value: text }
  })
  on('fs.write', (_, e) => {
    const name = dataFile(e.path)
    if (name !== null) files.set(name, e.text)

    return { value: undefined }
  })
  on('fs.stat', (_, e) => {
    const name = dataFile(e.path)
    const text = name === null ? undefined : files.get(name)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)

    return { value: { kind: 'file', size: text.length, mtimeMs: NOW, isLink: false } }
  })
  on('fs.list', (_, e) => ({
    value: isDataDir(e.path)
      ? [...files.entries()].map(([name, text]) => ({ name, kind: 'file' as const, size: text.length, mtimeMs: NOW, isLink: false }))
      : [],
  }))
  on('session.usage', () => ({
    value: {
      startedAt: NOW,
      context: { window: 200_000, percent: 9 },
      rateLimits: [],
      cost: { usd: 1 },
    },
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
}

test('ACTIVITY draws a real ledger: rows, +N more, period stepping and the heatmap', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const text = async (match: RegExp) => (await ui.find({ type: 'Text', text: match }))?.text

    // Today: 10 repos, top 8 drawn, the biggest priced per model.
    expect(await text(/^repo-01$/)).toBe('repo-01')
    expect(await text(/^repo-08$/)).toBe('repo-08')
    expect(await ui.find({ type: 'Text', text: /^repo-09$/ })).toBeUndefined()
    expect(await text(/·\s+~\$6\.00$/)).toBeDefined()
    expect(await text(/^Opus 5\.5/)).toMatch(/Opus 5\.5/)
    expect((await ui.find({ key: 'repos-more' }))?.props.label).toBe('+2 more')
    expect(await ui.find({ key: 'repos-next' })).toBeUndefined()

    // +2 more opens every row, then folds back.
    await ui.press({ key: 'repos-more' })
    expect(await text(/^repo-10$/)).toBe('repo-10')
    expect((await ui.find({ key: 'repos-more' }))?.props.label).toBe('Show less')
    await ui.press({ key: 'repos-more' })
    expect(await ui.find({ type: 'Text', text: /^repo-10$/ })).toBeUndefined()

    // ‹ steps to yesterday: one repo, › appears; a period change resets to now.
    await ui.press({ key: 'repos-prev' })
    expect(await text(/^repo-01$/)).toBe('repo-01')
    expect(await ui.find({ type: 'Text', text: /^repo-02$/ })).toBeUndefined()
    expect(await ui.find({ key: 'repos-next' })).toBeDefined()
    await ui.press({ key: 'repos-week' })
    expect(await ui.find({ key: 'repos-next' })).toBeUndefined()
    expect(await text(/^repo-02$/)).toBe('repo-02')

    // All: no stepping.
    await ui.press({ key: 'repos-all' })
    expect(await ui.find({ key: 'repos-prev' })).toBeUndefined()
    expect(await text(/^All time$/)).toBe('All time')

    // Heatmap: two active days, coloured.
    if (surface === 'terminal') {
      expect(await ui.find({ type: 'Text', text: '██' })).toBeDefined()
    } else {
      const svgs = await ui.findAll({ type: 'Svg' })
      expect(svgs.some(s => /: 2 of \d+ days active$/.test(String(s.props.alt)))).toBe(true)
    }

    await ui.press({ key: 'repos-day' })
    await ui.unmount()
  }
})
