import type { EngineInterface, SessionState } from 'claude-code'
import type { LiveRow } from '../types'
import { baseName } from './ledger.js'

export const POLL_MS = 5_000
const READ_TIMEOUT_MS = 4_000
const HEARTBEAT_MS = 30_000
const LIVE_TTL_MS = 90_000
const LIVE_KEEP_MS = 24 * 3_600_000
const RECENT_MS = 2 * 60_000
const LIVE_DIR = 'usage-pane'
const LIVE_FILE = /^live-agents-[a-z0-9-]{1,80}\.json$/i
// Claude Code's own record per running session; only the name is read, and it is undocumented.
const SESSIONS_DIR = 'sessions'
const SESSION_FILE = /^\d+\.json$/
const CODEX_STATE_DIR = 'plugins/data/codex-openai-codex/state'
const LIVE_FILE_ID = /^[a-z0-9-]{1,80}$/i
const PID_PROBE = `
const live = process.argv.slice(1).filter(pid => {
  try { process.kill(Number(pid), 0); return true }
  catch (error) { return error.code === 'EPERM' }
})
console.log(JSON.stringify(live))
`

export const INPUT = 'input'
export const RUNNING = 'running'
export const QUEUED = 'queued'
const IDLE = 'idle' as const
const DONE = 'done'
const FAILED = 'failed'
const STOPPED = 'stopped'
const CLAUDE = 'Claude'
const CODEX = 'Codex'
export const STATUS_ORDER = [INPUT, RUNNING, QUEUED, FAILED, STOPPED, DONE, IDLE]

const BUSY = 'busy'
const WAITING = 'waiting'

// What each session writes about itself; `count` is its running subagents.
type LiveSession = SessionState & { sessionId: string; name: string; cwd: string; count: number; at: number }
type CodexJob = {
  id?: string
  kind?: string
  workspaceRoot?: string
  status?: string
  phase?: string
  pid?: number
  createdAt?: string
  updatedAt?: string
  completedAt?: string
}
type CodexState = { version?: number; jobs?: CodexJob[] }

const activeAgents = new Map<string, string>()
let ownState: SessionState | null = null
let lastPublished = ''
let lastPublishedAt = 0

function parse<T>(text: string): T | null {
  try { return JSON.parse(text) as T } catch { return null }
}

function agentFile(home: string, id: string): string {
  return `${home}/${LIVE_DIR}/live-agents-${id}.json`
}

function label(value?: string): string {
  return typeof value === 'string' ? value.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 64) : ''
}

function folder(value?: string): string {
  return label(typeof value === 'string' ? baseName(value.replace(/\\/g, '/')) : '')
}

function sessionRow(session: LiveSession): LiveRow | null {
  // A file from an older version holds a count only.
  if (!session.sessionId || !session.status) return null
  const agents = Number.isInteger(session.count) && session.count > 0 ? session.count : 0
  const blocked = session.status === WAITING
  return {
    key: `${CLAUDE}-${session.sessionId}`,
    source: CLAUDE,
    label: label(session.name) || folder(session.cwd) || CLAUDE,
    status: blocked ? INPUT : session.status === BUSY || agents > 0 ? RUNNING : IDLE,
    detail: blocked ? label(session.waitingFor) : agents ? `${agents} subagent${agents === 1 ? '' : 's'} running` : '',
  }
}

function codexRow(job: CodexJob, workspace: string, now: number, livePids: Set<string> | null): LiveRow | null {
  if (typeof job.id !== 'string' || !job.id) return null
  const age = now - Date.parse(job.completedAt ?? job.updatedAt ?? job.createdAt ?? '')
  const active = job.status === RUNNING || job.status === QUEUED
  let status: LiveRow['status']
  if (active && job.pid && livePids?.has(String(job.pid))) {
    status = job.status === QUEUED ? QUEUED : RUNNING
  } else {
    if (!(age >= 0 && age < RECENT_MS)) return null
    if (active && (livePids === null || !job.pid)) status = job.status === QUEUED ? QUEUED : RUNNING
    else if (active) status = STOPPED
    else if (job.status === 'completed') status = DONE
    else if (job.status === FAILED) status = FAILED
    else if (job.status === 'cancelled') status = STOPPED
    else return null
  }
  const phase = job.phase === 'finalizing' && status === RUNNING ? 'Finalizing' : ''
  const task = job.kind === 'review' ? 'Review' : job.kind === 'adversarial-review' ? 'Adversarial review' : 'Task'
  return {
    key: `${CODEX}-${workspace}/${job.id}`,
    source: CODEX,
    label: `${task} · ${folder(job.workspaceRoot) || workspace}`,
    status,
    detail: phase,
  }
}

export function setState(state: SessionState): void {
  ownState = state
}

async function sessionName($: EngineInterface, home: string, id: string): Promise<string> {
  const dir = `${home}/${SESSIONS_DIR}`
  const entries = await $.fs.list(dir).catch(() => [])
  for (const entry of entries.filter(found => SESSION_FILE.test(found.name))) {
    const saved = parse<{ sessionId?: string; name?: string }>(await $.fs.read(`${dir}/${entry.name}`).catch(() => ''))
    if (saved?.sessionId === id) return label(saved.name)
  }
  return ''
}

// Writes this session's row on a change, and as a heartbeat; no process is started for it.
export async function publishSession($: EngineInterface, home: string, id: string, now: number): Promise<void> {
  if (!LIVE_FILE_ID.test(id)) return
  ownState ??= (await $.session.info().catch(() => null))?.state ?? null
  const { status, waitingFor } = ownState ?? { status: IDLE }
  const change = JSON.stringify([id, status, waitingFor, activeAgents.size])
  if (change === lastPublished && now - lastPublishedAt < HEARTBEAT_MS) return
  const [name, cwd] = await Promise.all([sessionName($, home, id), $.session.cwd()])
  const row: LiveSession = { sessionId: id, name, cwd, status, waitingFor, count: activeAgents.size, at: now }
  const isWritten = await $.fs.write(agentFile(home, id), JSON.stringify(row)).then(() => true, () => false)
  if (!isWritten) return
  lastPublished = change
  lastPublishedAt = now
}

export async function removeSession($: EngineInterface, home: string, id: string): Promise<void> {
  // After a /clear the process goes on under a new id, so the next publish must write.
  lastPublished = ''
  activeAgents.clear()
  if (LIVE_FILE_ID.test(id)) await $.fs.remove(agentFile(home, id)).catch(() => {})
}

export async function collectClaude($: EngineInterface, home: string, now: number): Promise<LiveRow[]> {
  const dir = `${home}/${LIVE_DIR}`
  const files = (await $.fs.list(dir).catch(() => [])).filter(entry => entry.kind === 'file' && LIVE_FILE.test(entry.name))
  const rows = await Promise.all(files.map(async file => {
    const path = `${dir}/${file.name}`
    const age = now - file.mtimeMs
    if (age > LIVE_KEEP_MS) await $.fs.remove(path).catch(() => {})
    if (age > LIVE_TTL_MS) return null
    const session = parse<LiveSession>(await $.fs.read(path).catch(() => ''))
    return session && typeof session === 'object' ? sessionRow(session) : null
  }))
  return rows.filter(row => row !== null)
}

export async function collectCodex($: EngineInterface, home: string, now: number): Promise<LiveRow[]> {
  const dir = `${home}/${CODEX_STATE_DIR}`
  const entries = await $.fs.list(dir).catch(() => [])
  const workspaces = await Promise.all(entries.filter(entry => entry.kind === 'dir').map(async entry => {
    const state = parse<CodexState>(await $.fs.read(`${dir}/${entry.name}/state.json`).catch(() => ''))
    const jobs = state?.version === 1 && Array.isArray(state.jobs)
      ? state.jobs.filter(job => job && typeof job === 'object')
      : []
    return { name: entry.name, jobs }
  }))
  const pids = new Set(workspaces.flatMap(({ jobs }) => jobs
    .filter(job => (job.status === RUNNING || job.status === QUEUED) && job.pid && Number.isSafeInteger(job.pid) && job.pid > 0)
    .map(job => String(job.pid))))
  let livePids: Set<string> | null = null
  if (pids.size) {
    const result = await $.process.run(['node', '-e', PID_PROBE, ...pids], { cwd: home, timeoutMs: READ_TIMEOUT_MS }).catch(() => null)
    const pidsFound = result?.exitCode === 0 ? parse<string[]>(result.stdout) : null
    if (Array.isArray(pidsFound)) livePids = new Set(pidsFound)
  }
  return workspaces.flatMap(({ name, jobs }) => jobs.map(job => codexRow(job, name, now, livePids))).filter(row => row !== null)
}

// AI-drafted, unreviewed (2026-12-18)
export const STATUS_TEXT = {
  [INPUT]: 'Needs input',
  [RUNNING]: 'Running',
  [QUEUED]: 'Queued',
  [IDLE]: 'Idle',
  [DONE]: 'Done',
  [FAILED]: 'Failed',
  [STOPPED]: 'Stopped',
}

export function startAgent(id: string, turnId: string): void {
  activeAgents.set(id, turnId)
}

export function finishAgent(id: string, turnId: string): void {
  if (activeAgents.get(id) === turnId) activeAgents.delete(id)
}
