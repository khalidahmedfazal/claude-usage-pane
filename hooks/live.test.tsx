import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.parse('2026-12-18T09:00:00Z')
const BAND = {
  plugin: 'usage-pane',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  props: { bodyColumns: 72, hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 8, scroll: { offset: 0, bodyRows: 8 }, view: {} },
} as const

test('live strip prioritizes a remote approval and clears closed sessions and old jobs', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(NOW)
  const start = new Date(NOW).toISOString()
  let sessions = [
    { sessionId: 'session-current', pid: 1, name: 'Editor', status: 'idle' },
    { sessionId: 'session-other', pid: 2, name: 'Other project', status: 'waiting', waitingFor: 'permission prompt' },
    { sessionId: 'session-agents', pid: 3, name: 'Agent project', status: 'idle' },
  ]
  let jobs = [
    { id: 'job-review', kind: 'review', workspaceRoot: '/projects/review', status: 'running', phase: 'finalizing', pid: 42, updatedAt: start },
    { id: 'job-stale', kind: 'review', workspaceRoot: '/projects/stale', status: 'running', pid: 43, updatedAt: '2026-12-17T09:00:00Z' },
  ]

  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('session.id', () => ({ value: 'session-current' }))
  on('session.cwd', () => ({ value: '/' }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 1000 }, rateLimits: [] } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.list', (_, e) => ({ value: e.path.replaceAll(String.fromCharCode(92), '/').endsWith('/codex-openai-codex/state') ? [{ name: 'workspace', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }] : [] }))
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', () => { throw new Error('ENOENT') })
  on('fs.write', () => ({ value: undefined }))
  on('fs.read', (_, e) => ({ value: e.path.replaceAll(String.fromCharCode(92), '/').endsWith('/workspace/state.json')
    ? JSON.stringify({ version: 1, jobs })
    : e.path.replaceAll(String.fromCharCode(92), '/').endsWith('/live-agents-session-agents.json')
      ? JSON.stringify({ count: 2, at: NOW })
      : '' }))
  on('process.run', (_, e) => {
    const stdout = e.argv.includes('agents') ? JSON.stringify(sessions) : e.argv[0] === 'node' ? '["42"]' : ''
    return { value: { exitCode: stdout ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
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

  sessions = sessions.filter(session => session.status !== 'waiting')
  jobs = jobs.slice(0, 1).map(job => ({ ...job, status: 'completed' }))
  await clock.advance(5_000)
  expect(await ui.find({ type: 'Text', text: /Needs input/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Done · Codex · Review · review/ })).toBeDefined()

  await clock.advance(120_000)
  expect(await ui.find({ type: 'Text', text: /Codex|subagents running/ })).toBeUndefined()
  await ui.unmount()
})
