// Pure ledger logic: no $ here, so tests and a Node harness can run it.

import type { ReposPeriod } from '../types'

export const LEDGER_VERSION = 1
export const IDLE_CAP_MS = 15 * 60_000
export const MAX_PARSE_CHARS = 2_000_000

const TYPE_ASSISTANT = 'assistant'
const TYPE_USER = 'user'
const SYNTHETIC_MODEL = '<synthetic>'
const LINE_FILTERS = [`"type":"${TYPE_ASSISTANT}"`, `"type":"${TYPE_USER}"`]

// Order: input, output, cache read, cache write 5m, cache write 1h (each priced apart).
export type Tokens = [number, number, number, number, number]
export type Span = [number, number]
export type RepoDay = { models: Record<string, Tokens>; spans: Span[] }
export type Ledger = { version: number; days: Record<string, Record<string, RepoDay>> }
export type Response = { id: string; model: string; tokens: Tokens }
// inputs: the string values of the line's tool calls, read for repo paths.
export type LineEvent = { ts: number; cwd: string | null; response: Response | null; inputs: string[] }

export function emptyLedger(): Ledger {
  return { version: LEDGER_VERSION, days: {} }
}

export function zeroTokens(): Tokens {
  return [0, 0, 0, 0, 0]
}

export function addTokens(into: Tokens, add: Tokens, sign: 1 | -1 = 1): void {
  for (let i = 0; i < into.length; i++) into[i] = (into[i] ?? 0) + sign * (add[i] ?? 0)
}

export function totalTokens(t: Tokens): number {
  return t.reduce((sum, n) => sum + n, 0)
}

type Usage = {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number }
}

type Line = {
  type?: string
  timestamp?: string
  cwd?: string
  message?: { id?: string; model?: string; usage?: Usage; content?: unknown }
}

const TOOL_USE = 'tool_use'

function toolInputs(content: unknown): string[] {
  if (!Array.isArray(content)) return []
  const out: string[] = []
  for (const block of content as { type?: string; input?: Record<string, unknown> }[]) {
    if (block?.type !== TOOL_USE || !block.input) continue
    for (const v of Object.values(block.input)) if (typeof v === 'string') out.push(v)
  }

  return out
}

function tokensOf(u: Usage): Tokens {
  const split = u.cache_creation
  const write5m = split ? (split.ephemeral_5m_input_tokens ?? 0) : (u.cache_creation_input_tokens ?? 0)
  const write1h = split ? (split.ephemeral_1h_input_tokens ?? 0) : 0

  return [u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, write5m, write1h]
}

// One transcript line to an event, or null for lines that carry no activity.
export function parseLine(line: string): LineEvent | null {
  if (line.length > MAX_PARSE_CHARS || !LINE_FILTERS.some(f => line.includes(f))) return null
  let o: Line
  try {
    o = JSON.parse(line) as Line
  } catch {
    return null
  }
  if (o.type !== TYPE_ASSISTANT && o.type !== TYPE_USER) return null
  const ts = Date.parse(o.timestamp ?? '')
  if (Number.isNaN(ts)) return null
  const m = o.message
  const isResponse = o.type === TYPE_ASSISTANT && m?.id && m.usage && m.model && m.model !== SYNTHETIC_MODEL
  const response = isResponse ? { id: m.id as string, model: m.model as string, tokens: tokensOf(m.usage as Usage) } : null

  const inputs = o.type === TYPE_ASSISTANT ? toolInputs(m?.content) : []

  return { ts, cwd: o.cwd ?? null, response, inputs }
}

// Byte length of text as UTF-8, to advance a file offset by whole lines.
export function utf8Bytes(text: string): number {
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4
      i++
    } else n += 3
  }

  return n
}

// Adds one activity instant; spans closer than the idle cap merge. Input stays sorted.
export function addSpan(spans: readonly Span[], t: number): Span[] {
  const before: Span[] = []
  const after: Span[] = []
  let start = t
  let end = t
  for (const [s, e] of spans) {
    if (e + IDLE_CAP_MS < start) before.push([s, e])
    else if (end + IDLE_CAP_MS < s) after.push([s, e])
    else {
      start = Math.min(start, s)
      end = Math.max(end, e)
    }
  }

  return [...before, [start, end], ...after]
}

// Union of many span lists, for totals across repos or parallel sessions.
export function unionSpans(lists: readonly (readonly Span[])[]): Span[] {
  const all = lists.flat().sort((a, b) => a[0] - b[0])
  const out: Span[] = []
  for (const [s, e] of all) {
    const last = out[out.length - 1]
    if (last && s <= last[1] + IDLE_CAP_MS) last[1] = Math.max(last[1], e)
    else out.push([s, e])
  }

  return out
}

export function spansMs(spans: readonly Span[]): number {
  return spans.reduce((sum, [s, e]) => sum + (e - s), 0)
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

// Local calendar day, YYYY-MM-DD.
export function dayKey(ts: number): string {
  const d = new Date(ts)

  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function repoDay(ledger: Ledger, day: string, repo: string): RepoDay {
  const days = (ledger.days[day] ??= {})

  return (days[repo] ??= { models: {}, spans: [] })
}

export function modelTokens(entry: RepoDay, model: string): Tokens {
  return (entry.models[model] ??= zeroTokens())
}

// Folder path as a stable key: forward slashes, lower case, no trailing slash.
export function pathKey(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

const CWD_FIELD = /"cwd":("(?:[^"\\]|\\.)*")/

// The first cwd a transcript's text records, or null.
export function firstCwd(text: string): string | null {
  const match = CWD_FIELD.exec(text)
  if (!match?.[1]) return null
  try {
    return JSON.parse(match[1]) as string
  } catch {
    return null
  }
}

// Child folders of `folder` (a pathKey) named in tool inputs, last first, as written (case kept).
// A name stops at a slash, quote, space or shell operator, so a child with a space is not found.
export function childNames(folder: string, inputs: readonly string[]): string[] {
  const escaped = folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`${escaped}/([^/\\s"'\`&;|<>]+)`, 'gi')
  const out: string[] = []
  for (const text of inputs) for (const m of text.replace(/\\/g, '/').matchAll(re)) if (m[1]) out.push(m[1])

  return [...new Set(out.reverse())]
}

export function baseName(path: string): string {
  const parts = path.replace(/\\/g, '/').replace(/\/+$/, '').split('/')

  return parts[parts.length - 1] ?? path
}

// --- Period totals ---

export type Period = ReposPeriod
export const PERIODS: readonly Period[] = ['day', 'week', 'month', 'year', 'all']
// 0 = Sunday (Saudi work week); 1 = Monday.
export const WEEK_STARTS_ON = 0

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// Inclusive day keys; `all` spans whatever the ledger holds.
export type Range = { from: string; to: string; label: string }

function shortDay(d: Date): string {
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`
}

// offset 0 = the period holding `now`, -1 the one before, and so on.
export function periodRange(period: Period, offset: number, now: number, ledger?: Ledger): Range {
  const d = new Date(now)
  const y = d.getFullYear()
  const m = d.getMonth()
  if (period === 'day') {
    const day = new Date(y, m, d.getDate() + offset)
    const key = dayKey(day.getTime())

    return { from: key, to: key, label: `${WEEKDAYS[day.getDay()]} ${shortDay(day)}` }
  }
  if (period === 'week') {
    const back = (d.getDay() - WEEK_STARTS_ON + 7) % 7
    const start = new Date(y, m, d.getDate() - back + offset * 7)
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6)

    return { from: dayKey(start.getTime()), to: dayKey(end.getTime()), label: `${shortDay(start)} – ${shortDay(end)}` }
  }
  if (period === 'month') {
    const start = new Date(y, m + offset, 1)
    const end = new Date(y, m + offset + 1, 0)

    return {
      from: dayKey(start.getTime()),
      to: dayKey(end.getTime()),
      label: `${MONTHS[start.getMonth()]} ${start.getFullYear()}`,
    }
  }
  if (period === 'year') return { from: `${y + offset}-01-01`, to: `${y + offset}-12-31`, label: String(y + offset) }

  const days = Object.keys(ledger?.days ?? {}).sort()

  return { from: days[0] ?? dayKey(now), to: days[days.length - 1] ?? dayKey(now), label: 'All time' }
}

export type RepoTotal = { repo: string; tokens: Tokens; ms: number; models: Record<string, Tokens> }
export type Summary = { tokens: Tokens; ms: number; models: Record<string, Tokens>; repos: RepoTotal[] }

function inRange(day: string, r: Range): boolean {
  return day >= r.from && day <= r.to
}

// Totals for a range. Total time unions repos per day, so parallel sessions count once.
export function summarize(ledger: Ledger, r: Range): Summary {
  const tokens = zeroTokens()
  const models: Record<string, Tokens> = {}
  const repos: Record<string, RepoTotal> = {}
  let ms = 0
  for (const [day, byRepo] of Object.entries(ledger.days)) {
    if (!inRange(day, r)) continue
    ms += spansMs(unionSpans(Object.values(byRepo).map(e => e.spans)))
    for (const [repo, entry] of Object.entries(byRepo)) {
      const total = (repos[repo] ??= { repo, tokens: zeroTokens(), ms: 0, models: {} })
      total.ms += spansMs(entry.spans)
      for (const [model, t] of Object.entries(entry.models)) {
        addTokens(total.tokens, t)
        addTokens((total.models[model] ??= zeroTokens()), t)
        addTokens((models[model] ??= zeroTokens()), t)
        addTokens(tokens, t)
      }
    }
  }
  const list = Object.values(repos)
    .filter(t => totalTokens(t.tokens) > 0 || t.ms > 0)
    .sort((a, b) => totalTokens(b.tokens) - totalTokens(a.tokens) || b.ms - a.ms)

  return { tokens, ms, models, repos: list }
}

// Tokens per day, for the heatmap.
export function dayTotals(ledger: Ledger): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [day, byRepo] of Object.entries(ledger.days)) {
    let n = 0
    for (const entry of Object.values(byRepo)) for (const t of Object.values(entry.models)) n += totalTokens(t)
    if (n > 0) out[day] = n
  }

  return out
}

export function tokensText(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`

  return String(n)
}

export function durationText(ms: number): string {
  const mins = Math.round(ms / 60_000)
  if (mins < 60) return `${mins}m`

  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`
}
