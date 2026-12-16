import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import { LEDGER_VERSION, utf8Bytes } from './ledger.js'
import type { Tokens } from './ledger.js'
import type { Ledger } from './ledger.js'
import type { ScanState } from './scanner.js'

// The test runner has timers; the mod's own types leave them out.
declare const setTimeout: (fn: (value?: unknown) => void, ms: number) => unknown

const MODEL = 'gpt-6.1-sol'
const DAY = '2026-12-06'
const NOW = Date.parse(`${DAY}T10:00:00Z`)
const LEDGER_FILE = `ledger-${DAY.slice(0, 7)}.json`
const SCAN_FILE = 'scan.json'
const ROLLOUT_DIR = '2026/12/06'
const ROLLOUT = 'rollout-a.jsonl'
// A removed Codex worktree: git no longer knows it, its session names the repo's remote.
const GONE = 'C:\\gh\\r3-guards'
const REPO = 'C:/gh/api_r3'
const RESET_S = Math.floor(NOW / 1000) + 3_600

const at = (min: number) => `${DAY}T09:${String(min).padStart(2, '0')}:00.000Z`
const tokens = (min: number, total: number, input: number, cached: number, output: number) =>
  JSON.stringify({
    timestamp: at(min),
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: { total_tokens: total },
        last_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output },
      },
      rate_limits: {
        limit_id: 'codex',
        primary: { used_percent: min, window_minutes: 10080, resets_at: RESET_S },
        secondary: { used_percent: 50, window_minutes: 300, resets_at: RESET_S },
      },
    },
  })

const TEXT =
  [
    JSON.stringify({
      timestamp: at(0),
      type: 'session_meta',
      payload: { cwd: GONE, git: { repository_url: 'https://github.com/Org/API_r3.git' } },
    }),
    JSON.stringify({ timestamp: at(1), type: 'turn_context', payload: { cwd: GONE, model: MODEL } }),
    tokens(2, 110, 100, 60, 10),
    // The same running total again: not counted twice.
    tokens(3, 110, 100, 60, 10),
    tokens(4, 330, 200, 150, 20),
  ].join('\n') + '\n'

// Scans TEXT once over the saved data in files; files ends as written.
async function scanOnce($: Engine, on: On, files: Map<string, string>): Promise<void> {
  const rel = (path: string, dir: string) => {
    const norm = path.replace(/\\/g, '/').replace(/\/+$/, '')
    const i = norm.indexOf(dir)

    return i < 0 ? null : norm.slice(i + dir.length).replace(/^\//, '')
  }
  const dir = (name: string) => ({ name, kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false })

  on('fs.list', (_, e) => {
    if (rel(e.path, '/.claude/usage-pane') === '') {
      const ledgers = [...files.keys()].filter(n => n.startsWith('ledger-'))

      return { value: ledgers.map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })) }
    }
    const p = rel(e.path, '/.codex/sessions')
    if (p === null) return { value: [] }
    const parts = p ? p.split('/') : []
    if (parts.length < 3) return { value: [dir(ROLLOUT_DIR.split('/')[parts.length] ?? '')] }
    if (p === ROLLOUT_DIR) return { value: [{ name: ROLLOUT, kind: 'file' as const, size: utf8Bytes(TEXT), mtimeMs: 0, isLink: false }] }

    return { value: [] }
  })
  on('fs.read', (_, e) => {
    if (rel(e.path, '/.codex/sessions') === `${ROLLOUT_DIR}/${ROLLOUT}`) return { value: TEXT.slice(e.offset ?? 0) }
    const name = rel(e.path, '/.claude/usage-pane')
    const text = name === null ? undefined : files.get(name)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)

    return { value: text }
  })
  on('fs.write', (_, e) => {
    const name = rel(e.path, '/.claude/usage-pane')
    if (name !== null) files.set(name, e.text)

    return { value: undefined }
  })
  on('fs.stat', () => {
    throw new Error('ENOENT')
  })
  on('process.run', (_, e) => {
    const cwd = (e.init?.cwd ?? '').replace(/\\/g, '/').toLowerCase()
    const isRepo = cwd === REPO.toLowerCase()
    const isRemote = e.argv.includes('remote')
    const ok = isRepo && isRemote

    return {
      value: {
        exitCode: ok ? 0 : 128,
        stdout: ok ? 'git@github.com:org/api_r3.git\n' : '',
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })

  on('fs.exists', () => ({ value: false }))
  on('command.register', () => ({ value: { command: 'usage-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: NOW }))
  on('session.id', () => ({ value: 'other-session' }))
  on('session.cwd', () => ({ value: '/' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('http.fetch', () => {
    throw new Error('offline')
  })
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000, percent: 1 }, rateLimits: [] } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  const saved = files.get(SCAN_FILE)
  for (let i = 0; i < 200 && files.get(SCAN_FILE) === saved; i++) await new Promise(r => setTimeout(r, 10))
}

// Seeds one known repo so the remote lookup has something to match.
const SEED = { version: 3, files: {}, recent: {}, old: {}, roots: {}, tops: [REPO.toLowerCase()], names: {} }

test('Codex rollouts count per model under the repo their remote names, and keep the newest limits', async ($, on) => {
  const files = new Map<string, string>([[SCAN_FILE, JSON.stringify(SEED)]])
  await scanOnce($, on, files)

  const ledger = JSON.parse(files.get(LEDGER_FILE) ?? '{"days":{}}') as Ledger
  // input = input - cached; cache read = cached.
  expect(ledger.days[DAY]?.['c:/gh/api_r3']?.models[MODEL]).toEqual([90, 30, 210, 0, 0])
  expect(ledger.days[DAY]?.['c:/gh/r3-guards']).toBe(undefined)

  const scan = JSON.parse(files.get(SCAN_FILE) ?? '{}') as ScanState
  expect(scan.codex?.weekly?.percentUsed).toBe(4)
  expect(scan.codex?.session?.percentUsed).toBe(50)
  expect(scan.codexLatest?.['c:/gh/api_r3']?.models[MODEL]).toEqual([90, 30, 210, 0, 0])
  expect(scan.codexLatest?.['c:/gh/api_r3']?.at).toBe(Date.parse(at(4)))
})

test('a scan saved before codexLatest reads its rollouts again without counting twice', async ($, on) => {
  // As the last version left it: the rollout read to its end, both responses counted, no codexLatest.
  const key = `codex:${ROLLOUT_DIR}/${ROLLOUT}`
  const size = utf8Bytes(TEXT)
  const counted = (id: number, tokens: Tokens) => [`${key}#${id}`, [key, DAY, 'c:/gh/api_r3', MODEL, tokens]]
  const scan = {
    ...SEED,
    files: { [key]: { o: size, s: size, c: GONE, u: 'https://github.com/Org/API_r3.git', m: MODEL, t: 330 } },
    recent: Object.fromEntries([counted(110, [40, 10, 60, 0, 0]), counted(330, [50, 20, 150, 0, 0])]),
  }
  const ledger = { version: LEDGER_VERSION, days: { [DAY]: { 'c:/gh/api_r3': { models: { [MODEL]: [90, 30, 210, 0, 0] }, spans: [] } } } }
  const files = new Map<string, string>([
    [SCAN_FILE, JSON.stringify(scan)],
    [LEDGER_FILE, JSON.stringify(ledger)],
  ])
  await scanOnce($, on, files)

  const after = JSON.parse(files.get(LEDGER_FILE) ?? '{"days":{}}') as Ledger
  expect(after.days[DAY]?.['c:/gh/api_r3']?.models[MODEL]).toEqual([90, 30, 210, 0, 0])
  const saved = JSON.parse(files.get(SCAN_FILE) ?? '{}') as ScanState
  expect(saved.codexLatest?.['c:/gh/api_r3']?.models[MODEL]).toEqual([90, 30, 210, 0, 0])
})
