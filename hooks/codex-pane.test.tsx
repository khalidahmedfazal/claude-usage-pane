import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { dayKey, LEDGER_VERSION } from './ledger.js'

// The test runner has timers; the mod's own types leave them out.
declare const setTimeout: (fn: (value?: unknown) => void, ms: number) => unknown

// Real time: the status line reads Date.now(), so a fixed date would expire with the reset times below.
const NOW = Date.now()
const AT = NOW - 30 * 60_000
const HOUR = 3_600_000
const ROOT = '/repo'
const GPT = 'gpt-6.1-sol'
const OPUS = 'claude-opus-5-5'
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
    scroll: { offset: 0, bodyRows: 60 },
    view: {},
  },
} as const

// The 5-hour window reset after the reading, so it reads 0; the weekly one still holds.
const SCAN = {
  version: 3,
  files: {},
  recent: {},
  old: {},
  roots: {},
  tops: [],
  names: {},
  codex: {
    at: AT,
    session: { percentUsed: 70, resetsAt: NOW - HOUR },
    weekly: { percentUsed: 12, resetsAt: NOW + 48 * HOUR },
  },
}

// root: a git repo the session runs in; ledger: a saved month beside the scan.
function engine(on: On, status: (string | undefined)[], scan: unknown, root?: string, ledger?: unknown): void {
  on('fs.read', (_, e) => {
    const path = e.path.replace(/\\/g, '/')
    if (scan && path.endsWith('/usage-pane/scan.json')) return { value: JSON.stringify(scan) }
    if (ledger && path.endsWith(`/usage-pane/${LEDGER_FILE}`)) return { value: JSON.stringify(ledger) }
    throw new Error(`ENOENT ${e.path}`)
  })
  on('fs.stat', (_, e) => {
    if (scan && e.path.replace(/\\/g, '/').endsWith('/usage-pane/scan.json')) {
      return { value: { kind: 'file' as const, size: 1, mtimeMs: 1, isLink: false, version: 1 } }
    }
    throw new Error('ENOENT')
  })
  on('fs.write', () => ({ value: undefined }))
  on('fs.list', (_, e) =>
    ledger && e.path.replace(/\\/g, '/').replace(/\/+$/, '').endsWith('/usage-pane')
      ? { value: [{ name: LEDGER_FILE, kind: 'file' as const, size: 1, mtimeMs: 1, isLink: false }] }
      : { value: [] },
  )
  on('fs.exists', () => ({ value: false }))
  on('command.register', () => ({ value: { command: 'usage-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', (_, e) => {
    status.push(e.text)

    return { value: undefined }
  })
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: NOW }))
  on('session.id', () => ({ value: 's1' }))
  on('session.cwd', () => ({ value: root ?? '/' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('process.run', (_, e) => {
    const isTop = root !== undefined && e.argv.includes('--show-toplevel') && !e.argv.includes('--git-common-dir')
    const exitCode = root === undefined ? 128 : 0

    return { value: { exitCode, stdout: isTop ? root : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('http.fetch', () => {
    throw new Error('offline')
  })
  on('session.usage', () => ({
    value: {
      startedAt: NOW,
      context: { window: 200_000, percent: 9 },
      rateLimits: [
        { kind: 'five_hour', percentUsed: 19 },
        { kind: 'seven_day', percentUsed: 60 },
      ],
    },
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
}

async function settle(status: (string | undefined)[]): Promise<void> {
  for (let i = 0; i < 200 && !status.some(s => s?.includes('Codex')); i++) await new Promise(r => setTimeout(r, 10))
}

test('a Codex reading adds its row to USAGE and its figures to the status line', async ($, on) => {
  const status: (string | undefined)[] = []
  engine(on, status, SCAN)
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await settle(status)

  expect(status[status.length - 1]).toBe('Session 19% · Weekly 60% · Codex 5h 0% · Week 12%')

  for (const surface of ['terminal', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /^Claude$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Codex$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Weekly 12%$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Reset / })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^As of / })).toBeDefined()
    await ui.unmount()
  }
})

test('with no Codex reading the pane and status line stay Claude-only', async ($, on) => {
  const status: (string | undefined)[] = []
  engine(on, status, null)
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })

  expect(status[0]).toBe('Session 19% · Weekly 60%')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /^Codex$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^Claude$/ })).toBeUndefined()
  await ui.unmount()
})

test("REPO lists today per model; SESSION shows the repo's newest Codex session", async ($, on) => {
  const status: (string | undefined)[] = []
  const ledger = {
    version: LEDGER_VERSION,
    days: {
      [dayKey(NOW)]: {
        [ROOT]: { models: { [OPUS]: [1_000_000, 0, 0, 0, 0], [GPT]: [500_000, 0, 0, 0, 0] }, spans: [[AT, AT + 60_000]] },
      },
    },
  }
  const scan = { ...SCAN, tops: [ROOT], codexLatest: { [ROOT]: { file: 'codex:a', at: AT, models: { [GPT]: [500_000, 0, 0, 0, 0] } } } }
  engine(on, status, scan, ROOT, ledger)
  await $.session.start({ cwd: ROOT, surface: 'vscode', isInteractive: true })
  await settle(status)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  let line: unknown
  // Offline: GPT is priced from the built-in table, 500K input at $2/M.
  for (let i = 0; i < 200 && !line; i++) {
    line = await ui.find({ type: 'Text', text: /^Codex {2}gpt-6\.1-sol {2}· {2}500K tokens {2}· {2}~\$1\.00 {2}· / })
    if (!line) await new Promise(r => setTimeout(r, 10))
  }
  expect(line).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Opus 5\.5 {2}· {2}1\.0M {2}· {2}~\$4\.00$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^gpt-6\.1-sol {2}· {2}500K/ })).toBeDefined()
  await ui.unmount()
})
