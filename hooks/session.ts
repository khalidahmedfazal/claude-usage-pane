// This session's own tokens, active time and prompt-cache clock, read from its transcripts.
import type { EngineInterface } from 'claude-code'

import type { SessionFigures } from '../types'
import { addSpan, parseLine, spansMs, totalTokens, utf8Bytes } from './ledger.js'
import type { Span, Tokens } from './ledger.js'

export const TTL_5M_MS = 5 * 60_000
export const TTL_1H_MS = 60 * 60_000
const CHUNK_BYTES = 4 * 1024 * 1024
const JSONL = '.jsonl'
const SUBAGENTS = 'subagents'
const CACHE_WRITE_5M = 3
const CACHE_WRITE_1H = 4

// Responses by id (the latest line of one wins), activity spans, and the main thread's cache clock.
export type SessionTally = {
  offsets: Record<string, number>
  responses: Record<string, Tokens>
  spans: Span[]
  cacheAt: number | null
  ttlMs: number
}

export function emptyTally(): SessionTally {
  return { offsets: {}, responses: {}, spans: [], cacheAt: null, ttlMs: TTL_5M_MS }
}

// Subagents have their own cache prefix, so only main-thread responses move the cache clock.
export function foldLines(t: SessionTally, lines: readonly string[], isMain: boolean): void {
  for (const line of lines) {
    const ev = parseLine(line)
    if (!ev) continue
    t.spans = addSpan(t.spans, ev.ts)
    const r = ev.response
    if (!r) continue
    t.responses[r.id] = r.tokens
    if (!isMain) continue
    t.cacheAt = Math.max(t.cacheAt ?? 0, ev.ts)
    if (r.tokens[CACHE_WRITE_1H] > 0) t.ttlMs = TTL_1H_MS
    else if (r.tokens[CACHE_WRITE_5M] > 0) t.ttlMs = TTL_5M_MS
  }
}

export function figures(t: SessionTally): SessionFigures {
  const tokens = Object.values(t.responses).reduce((sum, r) => sum + totalTokens(r), 0)

  return { tokens, ms: spansMs(t.spans), cacheAt: t.cacheAt, ttlMs: t.ttlMs }
}

// Whole lines added since the last read; a line still being written waits for the next.
async function readNew($: EngineInterface, t: SessionTally, path: string, isMain: boolean): Promise<void> {
  const stat = await $.fs.stat(path).catch(() => null)
  if (!stat) return
  let offset = t.offsets[path] ?? 0
  while (offset < stat.size) {
    const text = await $.fs.read(path, { offset, length: CHUNK_BYTES }).catch(() => '')
    const end = text.lastIndexOf('\n')
    if (end < 0) break
    const whole = text.slice(0, end + 1)
    foldLines(t, whole.split('\n'), isMain)
    offset += utf8Bytes(whole)
  }
  t.offsets[path] = offset
}

// Main transcript plus <id>/subagents/*.jsonl.
export async function readSession($: EngineInterface, t: SessionTally, mainPath: string): Promise<void> {
  await readNew($, t, mainPath, true)
  const dir = `${mainPath.slice(0, -JSONL.length)}/${SUBAGENTS}`
  const agents = await $.fs.list(dir).catch(() => [])
  for (const agent of agents) {
    if (agent.kind === 'file' && agent.name.endsWith(JSONL)) await readNew($, t, `${dir}/${agent.name}`, false)
  }
}
