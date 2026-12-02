import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const SURFACES = ['terminal', 'vscode'] as const
const SESSION_ID = 'session-now'
const NOW = Date.parse('2026-12-02T09:00:00Z')

const PANE = {
  plugin: 'usage-pane',
  component: 'Pane',
  requestId: 'usage-pane',
  props: {
    title: 'Usage',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

// Stands in for the engine; git fails so the REPO section stays hidden.
function engine(on: On, usd: number, history: unknown, saved: unknown[]): void {
  on('command.register', () => ({ value: { command: 'usage-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: NOW }))
  on('session.id', () => ({ value: SESSION_ID }))
  on('session.cwd', () => ({ value: '/' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('store.get', () => ({ value: history }))
  on('store.set', (_, e) => {
    saved.push(e.value)

    return { value: undefined }
  })
  on('session.usage', () => ({
    value: {
      startedAt: NOW,
      context: { window: 200_000, percent: 9 },
      rateLimits: [
        { kind: 'five_hour', percentUsed: 19 },
        { kind: 'seven_day', percentUsed: 60 },
      ],
      cost: { usd },
    },
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
}

test('rings and a fixed-band cost rating draw on every surface', async ($, on) => {
  const saved: unknown[] = []
  engine(on, 8.66, undefined, saved)

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  expect(saved).toEqual([[[SESSION_ID, 8.66]]])

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect((await ui.find({ type: 'Text', text: /Session 19%/ }))?.text).toMatch(/Session 19%/)
    expect((await ui.find({ type: 'Text', text: /Weekly 60%/ }))?.text).toMatch(/Weekly 60%/)
    expect((await ui.find({ type: 'Text', text: /Cost ~\$8\.66/ }))?.text).toMatch(/Typical/)
    expect((await ui.find({ type: 'Text', text: /^API-price estimate {2}· {2}Fixed bands/ }))?.text).toMatch(/0 so far/)
    expect(await ui.find({ type: 'Text', text: /^REPO$/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^ACTIVITY$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Waiting for the first scan|No activity/ })).toBeDefined()
    await ui.unmount()
  }
})

test('after 10 sessions the rating uses the median and skips tiny sessions', async ($, on) => {
  const earlier = Array.from({ length: 10 }, (_, i) => [`s${i}`, 2])
  const history = [...earlier, ['tiny', 0.05], [SESSION_ID, 1]]
  const saved: unknown[] = []
  engine(on, 8.66, history, saved)

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  // This session's old entry is replaced, not duplicated.
  expect(saved).toEqual([[...earlier, ['tiny', 0.05], [SESSION_ID, 8.66]]])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })

  expect((await ui.find({ type: 'Text', text: /Cost ~\$8\.66/ }))?.text).toMatch(/High/)
  expect((await ui.find({ type: 'Text', text: /median/ }))?.text).toMatch(/\$2\.00 \(10 sessions\)/)
  await ui.unmount()
})
