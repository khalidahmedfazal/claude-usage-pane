import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.parse('2026-12-18T09:00:00Z')
const BAND = {
  plugin: 'usage-pane',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  props: { bodyColumns: 72, hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 8, scroll: { offset: 0, bodyRows: 8 }, view: {} },
} as const

const OWN = 'session-current'
const slashes = (path: string) => path.replaceAll(String.fromCharCode(92), '/')

test('live strip prioritizes a remote approval and clears closed sessions and old jobs', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(NOW)
  const start = new Date(NOW).toISOString()
  const ran: (readonly string[])[] = []
  // ~/.claude/usage-pane, by file name. Each session writes its own file; `silent` ones stopped writing.
  const live = new Map<string, { text: string; mtimeMs: number }>()
  const silent = new Set<string>()
  const other = (sessionId: string, row: object) =>
    live.set(`live-agents-${sessionId}.json`, { text: JSON.stringify({ sessionId, cwd: '/x', count: 0, ...row }), mtimeMs: NOW })
  other('session-other', { name: 'Other project', status: 'waiting', waitingFor: 'permission prompt' })
  other('session-agents', { name: 'Agent project', status: 'idle', count: 2 })
  other('session-unnamed', { name: '', cwd: 'C:\\work\\folder-name', status: 'idle' })
  live.set('live-agents-old-version.json', { text: '{"count":1,"at":1}', mtimeMs: NOW })
  live.set('live-agents-last-week.json', { text: '{"count":0,"at":1}', mtimeMs: NOW - 7 * 24 * 3_600_000 })
  let jobs = [
    { id: 'job-review', kind: 'review', workspaceRoot: '/projects/review', status: 'running', phase: 'finalizing', pid: 42, updatedAt: start },
    { id: 'job-stale', kind: 'review', workspaceRoot: '/projects/stale', status: 'running', pid: 43, updatedAt: '2026-12-17T09:00:00Z' },
  ]

  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('session.id', () => ({ value: OWN }))
  on('session.cwd', () => ({ value: '/' }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 1000 }, rateLimits: [] } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: '', state: { status: 'idle' } } }))
  on('session.state', (_, e) => ({ status: e.status }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('fs.list', async (_, e) => {
    const path = slashes(e.path)
    if (path.endsWith('/codex-openai-codex/state')) return { value: [{ name: 'workspace', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }] }
    if (path.endsWith('/sessions')) return { value: [{ name: '41.json', kind: 'file', size: 0, mtimeMs: 0, isLink: false }] }
    if (!path.endsWith('/usage-pane')) return { value: [] }
    return { value: [...live].map(([name, file]) => ({
      name, kind: 'file' as const, size: 0, isLink: false, mtimeMs: silent.has(name) || file.mtimeMs < NOW ? file.mtimeMs : clock.now(),
    })) }
  })
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', () => { throw new Error('ENOENT') })
  on('fs.write', (_, e) => {
    const name = slashes(e.path).split('/').pop() ?? ''
    if (name.startsWith('live-agents-')) live.set(name, { text: e.text, mtimeMs: clock.now() })
    return { value: undefined }
  })
  on('fs.remove', (_, e) => {
    live.delete(slashes(e.path).split('/').pop() ?? '')
    return { value: undefined }
  })
  on('fs.read', (_, e) => {
    const path = slashes(e.path)
    if (path.endsWith('/workspace/state.json')) return { value: JSON.stringify({ version: 1, jobs }) }
    if (path.endsWith('/sessions/41.json')) return { value: JSON.stringify({ sessionId: OWN, name: 'Editor' }) }
    return { value: live.get(path.split('/').pop() ?? '')?.text ?? '' }
  })
  on('process.run', (_, e) => {
    ran.push(e.argv)
    return { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const ui = await $.ui.mount({ ...BAND, surface: 'vscode' })
  await clock.advance(5_000)
  expect(JSON.stringify(await ui.drawn())).toContain('1 needs input · 2 active')
  expect(await ui.find({ type: 'Text', text: 'Other project · permission prompt' })).toBeDefined()

  await ui.press({ key: 'live-details' })
  expect(await ui.find({ type: 'Text', text: /Running · Claude · Agent project · 2 subagents running/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Running · Codex · Review · review · Finalizing/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Review · stale/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Idle · Claude · Editor/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Idle · Claude · folder-name/ })).toBeDefined()
  expect(live.has('live-agents-last-week.json')).toBe(false)

  // This session's own state is written for the others, with no process started for it.
  await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
  await clock.advance(5_000)
  expect(JSON.parse(live.get(`live-agents-${OWN}.json`)?.text ?? '{}')).toMatchObject({ name: 'Editor', status: 'waiting', waitingFor: 'input needed', count: 0 })
  expect(await ui.find({ type: 'Text', text: /Needs input · Claude · Editor · input needed/ })).toBeDefined()
  await $.session.state({ status: 'idle' })
  expect(ran.some(argv => argv.includes('agents'))).toBe(false)

  live.delete('live-agents-session-other.json')
  silent.add('live-agents-session-agents.json')
  jobs = jobs.slice(0, 1).map(job => ({ ...job, status: 'completed' }))
  await clock.advance(5_000)
  expect(await ui.find({ type: 'Text', text: /Needs input/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Done · Codex · Review · review/ })).toBeDefined()

  await clock.advance(120_000)
  expect(await ui.find({ type: 'Text', text: /Codex|subagents running/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Claude · Editor/ })).toBeDefined()

  await $.session.end({ reason: 'other', sessionId: OWN, resume: { id: OWN } })
  expect(live.has(`live-agents-${OWN}.json`)).toBe(false)
  await ui.unmount()
})

test('a quiet Codex job gets one pid check, a dead one never again, a day-old one none', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(NOW)
  const MINUTE = 60_000
  const HOUR = 60 * MINUTE
  const checked: string[] = []
  const job = (id: string, pid: number, ageMs: number) =>
    ({ id, kind: 'task', workspaceRoot: `/projects/${id}`, status: 'running', pid, updatedAt: new Date(NOW - ageMs).toISOString(), logFile: `/logs/${id}.log` })
  const jobs = [job('fresh', 1, 0), job('logging', 2, 30 * MINUTE), job('thinking', 3, 30 * MINUTE), job('killed', 4, 6 * MINUTE), job('forgotten', 5, 72 * HOUR)]

  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('session.id', () => ({ value: OWN }))
  on('session.cwd', () => ({ value: '/' }))
  on('session.info', () => ({ value: { transcriptPath: '' } }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 1000 }, rateLimits: [] } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.list', (_, e) => ({ value: slashes(e.path).endsWith('/codex-openai-codex/state') ? [{ name: 'workspace', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }] : [] }))
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', (_, e) => {
    const isLogging = slashes(e.path).endsWith('/logs/logging.log')
    return { value: { kind: 'file', size: 1, mtimeMs: isLogging ? clock.now() : NOW - HOUR, isLink: false, version: 1 } }
  })
  on('fs.write', () => ({ value: undefined }))
  on('fs.read', (_, e) => ({ value: slashes(e.path).endsWith('/workspace/state.json') ? JSON.stringify({ version: 1, jobs }) : '' }))
  on('process.run', (_, e) => {
    const pid = e.argv[0] === 'node' ? (e.argv.at(-1) ?? '') : ''
    if (pid) checked.push(pid)
    return { value: { exitCode: pid === '3' ? 0 : pid ? 3 : 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  await $.session.start({ cwd: '/', surface: null, isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'vscode' })
  await clock.advance(5_000)
  await ui.press({ key: 'live-details' })
  for (const id of ['fresh', 'logging', 'thinking']) {
    expect(await ui.find({ type: 'Text', text: new RegExp(`Running · Codex · Task · ${id}`) })).toBeDefined()
  }
  expect(await ui.find({ type: 'Text', text: /Stopped · Codex · Task · killed/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /forgotten/ })).toBeUndefined()

  await clock.advance(4 * MINUTE)
  expect([...checked].sort()).toEqual(['3', '4'])
  expect(await ui.find({ type: 'Text', text: /killed/ })).toBeUndefined()
  await clock.advance(2 * MINUTE)
  expect(checked.filter(pid => pid === '3').length).toBe(2)
  expect(checked.filter(pid => pid === '4').length).toBe(1)
  expect(checked).not.toContain('5')
  await ui.unmount()
})
