import type { EngineInterface } from 'claude-code'
import type { LiveRow } from '../types'
import { baseName } from './ledger.js'

export const POLL_MS = 5_000
const READ_TIMEOUT_MS = 4_000
const AGENT_TTL_MS = 30_000
const RECENT_MS = 2 * 60_000
const SESSION_LIST = ['claude', 'agents', '--json']
const WINDOWS_SESSION_LIST = ['cmd.exe', '/d', '/c', ...SESSION_LIST]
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
const IDLE = 'idle'
const DONE = 'done'
const FAILED = 'failed'
const STOPPED = 'stopped'
const CLAUDE = 'Claude'
const CODEX = 'Codex'
export const STATUS_ORDER = [INPUT, RUNNING, QUEUED, FAILED, STOPPED, DONE, IDLE]

type ClaudeSession = {
  id?: string
  sessionId?: string
  pid?: number
  cwd?: string
  name?: string
  state?: string
  status?: string
  waitingFor?: string
}
type AgentCount = { count: number; at: number }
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
let lastPublished = 0

function parse<T>(text: string): T | null {
  try { return JSON.parse(text) as T } catch { return null }
}

function agentFile(home: string, id: string): string {
  return `${home}/usage-pane/live-agents-${id}.json`
}

function label(value?: string): string {
  return typeof value === 'string' ? value.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 64) : ''
}

function folder(value?: string): string {
  return label(typeof value === 'string' ? baseName(value.replace(/\\/g, '/')) : '')
}

function sessionRow(session: ClaudeSession, agents: number): LiveRow | null {
  const key = session.id || session.sessionId || session.pid
  if (!key) return null
  const { status, state, waitingFor } = session
  const blocked = status === 'waiting' || state === 'blocked'
  const running = status === 'busy' || state === 'working' || agents > 0
  return {
    key: `${CLAUDE}-${key}-${session.pid ?? ''}`,
    source: CLAUDE,
    label: label(session.name) || folder(session.cwd) || CLAUDE,
    status: blocked ? INPUT : running ? RUNNING : IDLE,
    detail: blocked ? label(waitingFor) : agents ? `${agents} subagent${agents === 1 ? '' : 's'} running` : '',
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

export async function publishAgents($: EngineInterface, home: string, id: string, now: number): Promise<void> {
  const count = activeAgents.size
  if (LIVE_FILE_ID.test(id) && (count > 0 || lastPublished > 0)) {
    await $.fs.write(agentFile(home, id), JSON.stringify({ count, at: now })).catch(() => {})
    lastPublished = count
  }
}

export async function collectClaude($: EngineInterface, home: string, id: string, now: number): Promise<LiveRow[] | null> {
  const count = activeAgents.size
  const args = /^[a-z]:\//i.test(home) ? WINDOWS_SESSION_LIST : SESSION_LIST
  const result = await $.process.run(args, { cwd: home, timeoutMs: READ_TIMEOUT_MS }).catch(() => null)
  const sessions = result?.exitCode === 0 ? parse<ClaudeSession[]>(result.stdout) : null
  if (!Array.isArray(sessions)) return null
  const rows = await Promise.all(sessions.filter(session => session && typeof session === 'object').map(async session => {
    const sessionId = session.sessionId
    if (!sessionId || !LIVE_FILE_ID.test(sessionId)) return sessionRow(session, 0)
    if (sessionId === id) return sessionRow(session, count)
    const saved = parse<AgentCount>(await $.fs.read(agentFile(home, sessionId)).catch(() => ''))
    const fresh = saved && now >= saved.at && now - saved.at < AGENT_TTL_MS && Number.isInteger(saved.count) && saved.count > 0
    return sessionRow(session, fresh ? saved.count : 0)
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
