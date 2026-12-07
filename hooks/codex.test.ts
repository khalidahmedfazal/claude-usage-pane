import { expect, test } from 'claude-code/testing'

import { codexLimits, codexPercent, parseCodexLine, remoteKey } from './codex.js'

const TS = '2026-12-06T08:00:07.549Z'
const AT = Date.parse(TS)
const RESET_S = 1797143671

function tokenLine(rateLimits: unknown, info: unknown = null): string {
  return JSON.stringify({ timestamp: TS, type: 'event_msg', payload: { type: 'token_count', info, rate_limits: rateLimits } })
}

test('session_meta gives cwd and repo url', () => {
  const line = JSON.stringify({
    timestamp: TS,
    type: 'session_meta',
    payload: { cwd: 'C:\\repo\\wt', git: { repository_url: 'https://github.com/Owner/Repo.git' } },
  })
  expect(parseCodexLine(line)).toEqual({ kind: 'meta', ts: AT, cwd: 'C:\\repo\\wt', repoUrl: 'https://github.com/Owner/Repo.git' })
})

test('turn_context gives model', () => {
  const line = JSON.stringify({ timestamp: TS, type: 'turn_context', payload: { cwd: 'C:\\r', model: 'gpt-6.1-sol' } })
  expect(parseCodexLine(line)).toEqual({ kind: 'turn', ts: AT, cwd: 'C:\\r', model: 'gpt-6.1-sol' })
})

test('token_count: cached comes out of input, reasoning stays in output', () => {
  const info = {
    total_token_usage: { total_tokens: 1401997 },
    last_token_usage: { input_tokens: 88544, cached_input_tokens: 87168, cache_write_input_tokens: 0, output_tokens: 3459, reasoning_output_tokens: 2588 },
  }
  const ev = parseCodexLine(tokenLine(null, info))
  expect(ev).toEqual({ kind: 'usage', ts: AT, total: 1401997, tokens: [1376, 3459, 87168, 0, 0], limits: null })
})

test('limits match by window length, not slot', () => {
  const weeklyFirst = { limit_id: 'codex', primary: { used_percent: 4, window_minutes: 10080, resets_at: RESET_S }, secondary: null }
  expect(codexLimits(weeklyFirst, AT)).toEqual({ at: AT, session: null, weekly: { percentUsed: 4, resetsAt: RESET_S * 1000 } })

  const both = {
    primary: { used_percent: 10, window_minutes: 300, resets_at: RESET_S },
    secondary: { used_percent: 2, window_minutes: 10080, resets_at: RESET_S },
  }
  const got = codexLimits(both, AT)
  expect(got?.session?.percentUsed).toBe(10)
  expect(got?.weekly?.percentUsed).toBe(2)
})

test('another limit id or no windows gives no limits', () => {
  expect(codexLimits({ limit_id: 'other', primary: { used_percent: 1, window_minutes: 300, resets_at: 1 } }, AT)).toBe(null)
  expect(codexLimits({ primary: null, secondary: null }, AT)).toBe(null)
})

test('limits-only token_count has no tokens', () => {
  const ev = parseCodexLine(tokenLine({ primary: { used_percent: 1, window_minutes: 300, resets_at: RESET_S } }))
  expect(ev?.kind === 'usage' && ev.tokens).toBe(null)
  expect(ev?.kind === 'usage' && ev.limits?.session?.percentUsed).toBe(1)
})

test('other lines and bad json are ignored', () => {
  expect(parseCodexLine('{"type":"response_item","payload":{}}')).toBe(null)
  expect(parseCodexLine('{"type":"turn_context",')).toBe(null)
})

test('remoteKey normalizes https, ssh and credentials', () => {
  const key = 'github.com/owner/repo'
  expect(remoteKey('https://github.com/Owner/Repo.git')).toBe(key)
  expect(remoteKey('https://user@github.com/Owner/Repo/')).toBe(key)
  expect(remoteKey('git@github.com:Owner/Repo.git')).toBe(key)
  expect(remoteKey('ssh://git@github.com/Owner/Repo')).toBe(key)
})

test('a limit past its reset reads 0', () => {
  const limit = { percentUsed: 40, resetsAt: AT }
  expect(codexPercent(limit, AT - 1)).toBe(40)
  expect(codexPercent(limit, AT)).toBe(0)
  expect(codexPercent(null, AT)).toBe(undefined)
})
