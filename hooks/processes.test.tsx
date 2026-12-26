import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.parse('2026-12-26T09:00:00Z')
const MINUTE = 60_000
const ROOT = '/repo'
const REFS = 'refs/heads/master\tc1\t\n'
const slashes = (path: string) => path.replaceAll(String.fromCharCode(92), '/')
const PANE = {
  plugin: 'usage-pane',
  component: 'Pane',
  requestId: 'usage-pane',
  surface: 'vscode',
  props: { title: 'Usage', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const

// Every ended process stays in memory on a PC with a leaking driver, so an open pane must start next to none.
test('an idle session starts no process between its 10-minute readings, and reuses what others read', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(NOW)
  const files = new Map<string, string>()
  let ran: string[] = []
  // Left behind by a killed Codex run: still marked running.
  const jobs = [{ id: 'left', kind: 'task', status: 'running', pid: 7, updatedAt: '2026-12-14T09:00:00Z' }]

  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('http.fetch', () => { throw new Error('offline') })
  on('session.id', () => ({ value: 's1' }))
  on('session.cwd', () => ({ value: ROOT }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.info', () => ({ value: { transcriptPath: '', state: { status: 'idle' } } }))
  on('session.state', (_, e) => ({ status: e.status }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 1000 }, rateLimits: [] } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.list', (_, e) => ({ value: slashes(e.path).endsWith('/codex-openai-codex/state') ? [{ name: 'w', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }] : [] }))
  on('fs.exists', (_, e) => ({ value: slashes(e.path).endsWith('/repo/.git') }))
  on('fs.stat', () => { throw new Error('ENOENT') })
  on('fs.read', (_, e) => {
    const path = slashes(e.path)
    if (path.endsWith('/w/state.json')) return { value: JSON.stringify({ version: 1, jobs }) }
    return { value: files.get(path.split('/').pop() ?? '') ?? '' }
  })
  on('fs.write', (_, e) => {
    files.set(slashes(e.path).split('/').pop() ?? '', e.text)
    return { value: undefined }
  })
  on('process.run', (_, e) => {
    const args = e.argv.slice(1)
    ran.push(e.argv.join(' '))
    const stdout = args.includes('--show-toplevel') ? ROOT : args.includes('status') ? '## master' : args.some(a => a.includes('%(symref)')) ? REFS : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  await $.session.start({ cwd: ROOT, surface: 'vscode', isInteractive: true })
  const ui = await $.ui.mount(PANE)
  await clock.advance(5_000)
  expect(ran.some(argv => argv.includes('fetch'))).toBe(true)

  ran = []
  await clock.advance(9 * MINUTE)
  expect(ran).toEqual([])
  await clock.advance(2 * MINUTE)
  expect(ran.length).toBeGreaterThan(0)
  expect(ran.length).toBeLessThanOrEqual(5)

  // Another session on this repo read it a moment ago: shown here without a process.
  const name = [...files.keys()].find(key => key.startsWith('shared-git-')) ?? ''
  const saved = JSON.parse(files.get(name) ?? '{}')
  ran = []
  files.set(name, JSON.stringify({ ...saved, at: saved.at + 30_000, value: { ...saved.value, branch: 'fix/from-another-session' } }))
  await clock.advance(MINUTE)
  expect(ran).toEqual([])
  expect(await ui.find({ type: 'Text', text: /fix\/from-another-session/ })).toBeDefined()

  // Working: one reading a minute, however often the session is measured.
  await $.session.state({ status: 'busy' })
  ran = []
  await clock.advance(3 * MINUTE)
  expect(ran.filter(argv => argv.includes('status')).length).toBeGreaterThanOrEqual(2)
  expect(ran.filter(argv => argv.includes('status')).length).toBeLessThanOrEqual(3)

  // The turn's last change is read once after it ends, then the session is quiet again.
  await $.session.state({ status: 'idle' })
  await clock.advance(2 * MINUTE)
  ran = []
  await clock.advance(5 * MINUTE)
  expect(ran).toEqual([])
  await ui.unmount()
})
