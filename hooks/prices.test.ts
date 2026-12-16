import { expect, test } from 'claude-code/testing'

import type { Tokens } from './ledger.js'
import { BUILT_IN, costOf, costOfModels, isFresh, mergePrices, parseLiteLlm, PRICES_VERSION, priceFor, REFRESH_MS } from './prices.js'
import type { Price } from './prices.js'

const OPUS_55 = 'claude-opus-5-5'

test('priceFor matches exact ids, then the longest prefix; unknown is null', () => {
  expect(priceFor(OPUS_55, BUILT_IN)).toEqual([4, 20, 0.2, 5, 8])
  expect(priceFor('claude-opus-4-5-20251101', BUILT_IN)).toEqual(BUILT_IN['claude-opus-4-5'] ?? null)
  expect(priceFor('claude-fable-5-1-20261001', BUILT_IN)).toEqual(BUILT_IN['claude-fable-5-1'] ?? null)
  expect(priceFor('claude-opus-5-5[1m]', BUILT_IN)).toEqual(BUILT_IN[OPUS_55] ?? null)
  expect(priceFor('gpt-5', BUILT_IN)).toBe(null)
})

test('costOf prices each token type apart', () => {
  const tokens: Tokens = [1e6, 1e6, 1e6, 1e6, 1e6]
  expect(Math.round(costOf(tokens, [4, 20, 0.2, 5, 8]) * 100)).toBe(3720)
  const { usd, unpriced } = costOfModels({ [OPUS_55]: [0, 1e6, 0, 0, 0], other: [5, 5, 5, 5, 5] }, BUILT_IN)
  expect(usd).toBe(20)
  expect(unpriced).toEqual(['other'])
})

test('parseLiteLlm keeps anthropic claude and openai gpt entries, per million tokens', () => {
  const text = JSON.stringify({
    [OPUS_55]: {
      litellm_provider: 'anthropic',
      input_cost_per_token: 4e-6,
      output_cost_per_token: 2e-5,
      cache_read_input_token_cost: 2e-7,
      cache_creation_input_token_cost: 5e-6,
      cache_creation_input_token_cost_above_1hr: 8e-6,
    },
    'claude-opus-5-5-v1:0': { litellm_provider: 'bedrock', input_cost_per_token: 1, output_cost_per_token: 1 },
    'gpt-6-sol': { litellm_provider: 'openai', input_cost_per_token: 2e-6, output_cost_per_token: 1e-5, cache_read_input_token_cost: 2e-7 },
    'azure/gpt-6-sol': { litellm_provider: 'azure', input_cost_per_token: 1, output_cost_per_token: 1 },
    'o9': { litellm_provider: 'openai', input_cost_per_token: 1, output_cost_per_token: 1 },
  })
  expect(parseLiteLlm(text)).toEqual({ [OPUS_55]: [4, 20, 0.2, 5, 8], 'gpt-6-sol': [2, 10, 0.2, 2, 2] })
  expect(parseLiteLlm('not json')).toEqual({})
})

test('mergePrices takes new models and small changes, drops a jump past 2x', () => {
  const last = { [OPUS_55]: [4, 20, 0.2, 5, 8] as Price }
  const cheaper: Price = [3, 15, 0.15, 3.75, 6]
  const jump: Price = [40, 200, 2, 50, 80]
  const fresh: Price = [1, 2, 3, 4, 5]
  expect(mergePrices(last, { [OPUS_55]: cheaper })[OPUS_55]).toEqual(cheaper)
  expect(mergePrices(last, { [OPUS_55]: jump })[OPUS_55]).toEqual(last[OPUS_55])
  expect(mergePrices(last, { 'claude-new-1': fresh })['claude-new-1']).toEqual(fresh)
})

test('a table from an older parser is stale though under a day old', () => {
  const NOW = 1_800_000_000_000
  const table = { [OPUS_55]: [4, 20, 0.2, 5, 8] as Price }
  expect(isFresh({ fetchedAt: NOW - 60_000, table }, NOW)).toBe(false)
  expect(isFresh({ fetchedAt: NOW - 60_000, table, v: PRICES_VERSION }, NOW)).toBe(true)
  expect(isFresh({ fetchedAt: NOW - REFRESH_MS, table, v: PRICES_VERSION }, NOW)).toBe(false)
  expect(isFresh(null, NOW)).toBe(false)
})
