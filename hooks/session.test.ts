import { expect, test } from 'claude-code/testing'

import { emptyTally, figures, foldLines, TTL_1H_MS, TTL_5M_MS } from './session.js'

const MIN = 60_000
const T0 = Date.parse('2026-12-02T09:00:00Z')

function assistant(id: string, at: number, out: number, write5m: number, write1h: number): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: new Date(at).toISOString(),
    message: {
      id,
      model: 'claude-opus-5-5',
      usage: {
        input_tokens: 10,
        output_tokens: out,
        cache_read_input_tokens: 0,
        cache_creation: { ephemeral_5m_input_tokens: write5m, ephemeral_1h_input_tokens: write1h },
      },
    },
  })
}

function user(at: number): string {
  return JSON.stringify({ type: 'user', timestamp: new Date(at).toISOString(), message: {} })
}

test('a response counted once, latest line wins; subagents add tokens but not the cache clock', () => {
  const t = emptyTally()
  foldLines(t, [user(T0), assistant('a', T0 + MIN, 5, 0, 100), assistant('a', T0 + MIN, 50, 0, 100)], true)
  foldLines(t, [assistant('b', T0 + 20 * MIN, 40, 0, 0)], false)
  const f = figures(t)

  expect(f.tokens).toBe(10 + 50 + 100 + 10 + 40)
  expect(f.cacheAt).toBe(T0 + MIN)
  expect(f.ttlMs).toBe(TTL_1H_MS)
  // 0-1 min, then 20 min: the gap is over the 15 min idle cap.
  expect(f.ms).toBe(MIN)
})

test('the latest cache write sets the TTL', () => {
  const t = emptyTally()
  foldLines(t, [assistant('a', T0, 1, 0, 100), assistant('b', T0 + MIN, 1, 100, 0)], true)

  expect(figures(t).ttlMs).toBe(TTL_5M_MS)
})
