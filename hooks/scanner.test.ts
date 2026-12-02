import { expect, test } from 'claude-code/testing'

import { utf8Bytes } from './ledger.js'
import type { Ledger } from './ledger.js'

// The test runner has timers; the mod's own types leave them out.
declare const setTimeout: (fn: (value?: unknown) => void, ms: number) => unknown

const MODEL = 'claude-opus-5-5'
const WORKSPACE = 'C:\\ws'
const API = 'C:\\ws\\api'
const SLUG = 'C--ws'
const TRANSCRIPT = `${SLUG}/s1.jsonl`
const DAY = '2026-12-02'
const NOW = Date.parse(`${DAY}T10:00:00Z`)
const LEDGER_FILE = `ledger-${DAY.slice(0, 7)}.json`

function line(id: string | null, out: number, content: unknown[] = []): string {
  const base = { timestamp: `${DAY}T09:00:00.000Z`, cwd: WORKSPACE }
  if (!id) return JSON.stringify({ ...base, type: 'user', message: { content: 'hi' } })

  return JSON.stringify({
    ...base,
    type: 'assistant',
    message: { id, model: MODEL, usage: { input_tokens: 0, output_tokens: out }, content },
  })
}

const tool = (input: Record<string, string>) => ({ type: 'tool_use', name: 'T', input })

// Launched in a plain folder: own share until a tool call names api, then api until another repo is named.
const TEXT =
  [
    line(null, 0),
    line('a1', 10),
    line('a2', 20, [tool({ file_path: `${API}\\src\\x.ts` })]),
    line('a3', 40),
    // web is not a git repo, so api keeps the line.
    line('a4', 80, [tool({ command: 'cd "C:/ws/web" && ls' })]),
  ].join('\n') + '\n'

test('a workspace session moves to the repo its tool calls name, and stays there', async ($, on) => {
  const files = new Map<string, string>()
  const rel = (path: string, dir: string) => {
    const norm = path.replace(/\\/g, '/').replace(/\/+$/, '')
    const at = norm.indexOf(`/.claude/${dir}`)

    return at < 0 ? null : norm.slice(at + `/.claude/${dir}`.length).replace(/^\//, '')
  }

  on('fs.list', (_, e) => {
    const p = rel(e.path, 'projects')
    if (p === '') return { value: [{ name: SLUG, kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false }] }
    if (p === SLUG) {
      return { value: [{ name: 's1.jsonl', kind: 'file' as const, size: utf8Bytes(TEXT), mtimeMs: 0, isLink: false }] }
    }

    return { value: [] }
  })
  on('fs.read', (_, e) => {
    if (rel(e.path, 'projects') === TRANSCRIPT) return { value: TEXT.slice(e.offset ?? 0) }
    const name = rel(e.path, 'usage-pane')
    const text = name === null ? undefined : files.get(name)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)

    return { value: text }
  })
  on('fs.write', (_, e) => {
    const name = rel(e.path, 'usage-pane')
    if (name !== null) files.set(name, e.text)

    return { value: undefined }
  })
  on('fs.stat', () => {
    throw new Error('ENOENT')
  })
  on('process.run', (_, e) => {
    const cwd = (e.init?.cwd ?? '').replace(/\\/g, '/').toLowerCase()
    const isApi = cwd === 'c:/ws/api' || cwd.startsWith('c:/ws/api/')

    return {
      value: { exitCode: isApi ? 0 : 128, stdout: isApi ? 'C:/ws/api\n' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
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
  on('session.model', () => ({ value: MODEL }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('http.fetch', () => {
    throw new Error('offline')
  })
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000, percent: 1 }, rateLimits: [] } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  // session.start starts the scan without waiting for it.
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  for (let i = 0; i < 200 && !files.has(LEDGER_FILE); i++) await new Promise(r => setTimeout(r, 10))

  const ledger = JSON.parse(files.get(LEDGER_FILE) ?? '{"days":{}}') as Ledger
  const day = ledger.days[DAY] ?? {}
  expect(day['c:/ws']?.models[MODEL]?.[1]).toBe(10)
  expect(day['c:/ws/api']?.models[MODEL]?.[1]).toBe(140)
})
