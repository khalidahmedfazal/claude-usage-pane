// Pure Codex rollout parsing (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl): no $ here.
// The format is Codex's own and undocumented; anything unexpected parses to null.

import { MAX_PARSE_CHARS } from './ledger.js'
import type { Tokens } from './ledger.js'

export const CODEX_SESSION_MINUTES = 300
export const CODEX_WEEK_MINUTES = 10_080
export const CODEX_LIMIT_ID = 'codex'

const TYPE_META = 'session_meta'
const TYPE_TURN = 'turn_context'
const TYPE_EVENT = 'event_msg'
const EVENT_TOKENS = 'token_count'
const LINE_FILTERS = [`"type":"${TYPE_META}"`, `"type":"${TYPE_TURN}"`, `"type":"${EVENT_TOKENS}"`]

// resetsAt in ms.
export type CodexLimit = { percentUsed: number; resetsAt: number }
// at: the reading's time; a reading is only as new as the last Codex turn.
export type CodexLimits = { at: number; session: CodexLimit | null; weekly: CodexLimit | null }

export type CodexEvent =
  | { kind: 'meta'; ts: number; cwd: string | null; repoUrl: string | null }
  | { kind: 'turn'; ts: number; cwd: string | null; model: string | null }
  // total: the session's running total, to skip a repeated reading; tokens null when only limits came.
  | { kind: 'usage'; ts: number; total: number | null; tokens: Tokens | null; limits: CodexLimits | null }

type Usage = {
  input_tokens?: number
  cached_input_tokens?: number
  cache_write_input_tokens?: number
  output_tokens?: number
  total_tokens?: number
}
type Window = { used_percent?: number; window_minutes?: number; resets_at?: number }
type RateLimits = { limit_id?: string | null; primary?: Window | null; secondary?: Window | null }
type Payload = {
  type?: string
  cwd?: string
  model?: string
  git?: { repository_url?: string }
  info?: { total_token_usage?: Usage; last_token_usage?: Usage } | null
  rate_limits?: RateLimits | null
}
type Line = { timestamp?: string; type?: string; payload?: Payload }

// Codex counts cached tokens inside input and reasoning inside output.
export function codexTokens(u: Usage): Tokens {
  const cached = u.cached_input_tokens ?? 0

  return [Math.max(0, (u.input_tokens ?? 0) - cached), u.output_tokens ?? 0, cached, u.cache_write_input_tokens ?? 0, 0]
}

function limitOf(w: Window | null | undefined): CodexLimit | null {
  if (typeof w?.used_percent !== 'number' || typeof w.resets_at !== 'number') return null

  return { percentUsed: w.used_percent, resetsAt: w.resets_at * 1000 }
}

// The slot (primary/secondary) a window sits in changes between plans: match by its length.
export function codexLimits(r: RateLimits | null | undefined, at: number): CodexLimits | null {
  if (!r || (r.limit_id && r.limit_id !== CODEX_LIMIT_ID)) return null
  const windows = [r.primary, r.secondary]
  const session = limitOf(windows.find(w => w?.window_minutes === CODEX_SESSION_MINUTES))
  const weekly = limitOf(windows.find(w => w?.window_minutes === CODEX_WEEK_MINUTES))

  return session || weekly ? { at, session, weekly } : null
}

export function parseCodexLine(line: string): CodexEvent | null {
  if (line.length > MAX_PARSE_CHARS || !LINE_FILTERS.some(f => line.includes(f))) return null
  let o: Line
  try {
    o = JSON.parse(line) as Line
  } catch {
    return null
  }
  const ts = Date.parse(o.timestamp ?? '')
  const p = o.payload
  if (Number.isNaN(ts) || !p) return null

  if (o.type === TYPE_META) return { kind: 'meta', ts, cwd: p.cwd ?? null, repoUrl: p.git?.repository_url ?? null }
  if (o.type === TYPE_TURN) return { kind: 'turn', ts, cwd: p.cwd ?? null, model: p.model ?? null }
  if (o.type !== TYPE_EVENT || p.type !== EVENT_TOKENS) return null

  const last = p.info?.last_token_usage

  return {
    kind: 'usage',
    ts,
    total: p.info?.total_token_usage?.total_tokens ?? null,
    tokens: last ? codexTokens(last) : null,
    limits: codexLimits(p.rate_limits, ts),
  }
}

// https://user@github.com/Owner/Repo.git, git@github.com:Owner/Repo -> github.com/owner/repo
export function remoteKey(url: string): string {
  return url
    .trim()
    .toLowerCase()
    .replace(/^[a-z+]+:\/\//, '')
    .replace(/^[^@/]+@/, '')
    .replace(/^([^/:]+):(?!\d)/, '$1/')
    .replace(/\.git\/?$/, '')
    .replace(/\/+$/, '')
}

// A limit past its reset reads 0: Codex writes no new reading until its next turn.
export function codexPercent(limit: CodexLimit | null, now: number): number | undefined {
  if (!limit) return undefined

  return limit.resetsAt <= now ? 0 : limit.percentUsed
}
