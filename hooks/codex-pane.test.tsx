import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// The test runner has timers; the mod's own types leave them out.
declare const setTimeout: (fn: (value?: unknown) => void, ms: number) => unknown

const NOW = Date.parse('2026-12-06T10:00:00Z')
const AT = NOW - 30 * 60_000
const HOUR = 3_600_000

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

function engine(on: On, status: (string | undefined)[], scan: unknown): void {
  on('fs.read', (_, e) => {
    if (scan && e.path.replace(/\\/g, '/').endsWith('/usage-pane/scan.json')) return { value: JSON.stringify(scan) }
    throw new Error(`ENOENT ${e.path}`)
  })
  on('fs.stat', (_, e) => {
    if (scan && e.path.replace(/\\/g, '/').endsWith('/usage-pane/scan.json')) {
      return { value: { kind: 'file' as const, size: 1, mtimeMs: 1, isLink: false, version: 1 } }
    }
    throw new Error('ENOENT')
  })
  on('fs.write', () => ({ value: undefined }))
  on('fs.list', () => ({ value: [] }))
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
  on('session.cwd', () => ({ value: '/' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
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
