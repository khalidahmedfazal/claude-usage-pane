import type { EngineInterface } from 'claude-code'

import type { Tokens } from './ledger.js'

// $ per million tokens, in Tokens order: input, output, cache read, cache write 5m, cache write 1h.
export type Price = [number, number, number, number, number]
export type PriceTable = Record<string, Price>
// v: the parser version that built the table.
export type StoredPrices = { fetchedAt: number; table: PriceTable; v?: number }
export const PRICES_VERSION = 2

export const PRICES_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json'
export const REFRESH_MS = 24 * 3_600_000
const RETRY_MS = 3_600_000
// The LiteLLM file is several MB; the host's 30 s default can run out.
const FETCH_TIMEOUT_MS = 120_000
// A fetched price this many times off the last good one is dropped as a bad edit upstream.
export const MAX_CHANGE = 2
const STORE_PRICES = 'prices'
// Provider -> model prefix kept from the LiteLLM file: Claude, and the GPT models Codex runs.
const SOURCES: Record<string, string> = { anthropic: 'claude-', openai: 'gpt-' }
const OPENAI = 'openai'
const PER_MILLION = 1e6

const OPUS_4: Price = [5, 25, 0.5, 6.25, 10]
const SONNET_4: Price = [3, 15, 0.3, 3.75, 6]
// OpenAI has no cache-write charge: the input price stands in (see parseLiteLlm).
const GPT_SOL: Price = [2, 10, 0.1, 2, 2]

export const BUILT_IN: PriceTable = {
  'claude-fable-5-2': [8, 40, 0.2, 10, 16],
  'claude-fable-5-1': [10, 50, 0.25, 12.5, 20],
  'claude-fable-5': [10, 50, 1, 12.5, 20],
  'claude-opus-5-5': [4, 20, 0.2, 5, 8],
  'claude-opus-5': OPUS_4,
  'claude-opus-4-8': OPUS_4,
  'claude-opus-4-7': OPUS_4,
  'claude-opus-4-6': OPUS_4,
  'claude-opus-4-5': OPUS_4,
  'claude-sonnet-5-5': [2, 10, 0.1, 2.5, 4],
  'claude-sonnet-5': [2, 10, 0.2, 2.5, 4],
  'claude-sonnet-4-6': SONNET_4,
  'claude-sonnet-4-5': SONNET_4,
  'claude-haiku-5-5': [0.1, 0.5, 0.01, 0.125, 0.2],
  'claude-haiku-4-5': [1, 5, 0.1, 1.25, 2],
  'gpt-6.3-astra': [8, 40, 0.4, 8, 8],
  'gpt-6.2-astra': [8, 40, 0.4, 8, 8],
  'gpt-6.2-sol': GPT_SOL,
  'gpt-6.1-sol': GPT_SOL,
  'gpt-6.1-terra': [1, 5, 0.05, 1, 1],
  'gpt-6-sol': [2, 10, 0.2, 2, 2],
}

// Exact id, else the longest known id it extends (date suffixes, `[1m]`); unknown → null.
export function priceFor(model: string, table: PriceTable): Price | null {
  const id = model.replace(/\[.*$/, '')
  if (table[id]) return table[id]
  let best: string | null = null
  for (const key of Object.keys(table)) {
    if (id.startsWith(`${key}-`) && (!best || key.length > best.length)) best = key
  }

  return best ? (table[best] ?? null) : null
}

export function costOf(tokens: Tokens, price: Price): number {
  return tokens.reduce((sum, n, i) => sum + (n * (price[i] ?? 0)) / PER_MILLION, 0)
}

// Cost of a model → tokens map; models with no price add nothing and are listed.
export function costOfModels(models: Record<string, Tokens>, table: PriceTable): { usd: number; unpriced: string[] } {
  let usd = 0
  const unpriced: string[] = []
  for (const [model, tokens] of Object.entries(models)) {
    const price = priceFor(model, table)
    if (price) usd += costOf(tokens, price)
    else unpriced.push(model)
  }

  return { usd, unpriced }
}

type LiteLlmEntry = {
  litellm_provider?: string
  input_cost_per_token?: number
  output_cost_per_token?: number
  cache_read_input_token_cost?: number
  cache_creation_input_token_cost?: number
  cache_creation_input_token_cost_above_1hr?: number
}

function perMillion(perToken: number): number {
  return Math.round(perToken * PER_MILLION * 1e6) / 1e6
}

// Anthropic `claude-*` and OpenAI `gpt-*` entries of the LiteLLM price file, per million tokens.
// OpenAI bills no cache write, so its default is the input price, not Anthropic's 1.25x / 2x.
export function parseLiteLlm(text: string): PriceTable {
  const out: PriceTable = {}
  let all: Record<string, LiteLlmEntry>
  try {
    all = JSON.parse(text) as Record<string, LiteLlmEntry>
  } catch {
    return out
  }
  for (const [model, e] of Object.entries(all)) {
    const prefix = SOURCES[e?.litellm_provider ?? '']
    if (!prefix || !model.startsWith(prefix)) continue
    const input = e.input_cost_per_token
    const output = e.output_cost_per_token
    if (!input || !output) continue
    const isOpenAi = e.litellm_provider === OPENAI
    out[model] = [
      perMillion(input),
      perMillion(output),
      perMillion(e.cache_read_input_token_cost ?? input * 0.1),
      perMillion(e.cache_creation_input_token_cost ?? input * (isOpenAi ? 1 : 1.25)),
      perMillion(e.cache_creation_input_token_cost_above_1hr ?? input * (isOpenAi ? 1 : 2)),
    ]
  }

  return out
}

function isSane(next: Price, last: Price): boolean {
  return next.every((n, i) => {
    const was = last[i] ?? 0
    if (was === 0 || n === 0) return was === n

    return n / was <= MAX_CHANGE && was / n <= MAX_CHANGE
  })
}

// Fetched prices over the last good ones; a model whose price moved past MAX_CHANGE keeps its old price.
export function mergePrices(last: PriceTable, fetched: PriceTable): PriceTable {
  const out: PriceTable = { ...last }
  for (const [model, price] of Object.entries(fetched)) {
    const was = last[model] ?? priceFor(model, last)
    if (!was || isSane(price, was)) out[model] = price
  }

  return out
}

// A table counts as fresh only if this parser built it and it is under a day old.
export function isFresh(stored: StoredPrices | null, now: number): boolean {
  return stored?.v === PRICES_VERSION && now - stored.fetchedAt < REFRESH_MS
}

let current: PriceTable = BUILT_IN
let lastTry = 0
let lastNote = 'Prices: built-in (no fetch yet)'

// Where the prices came from, for /usage-pane-scan.
export function priceNote(): string {
  return lastNote
}

export function prices(): PriceTable {
  return current
}

// Loads the last good table, then fetches a new one when it is a day old (tries at most hourly). Never throws.
export async function refreshPrices($: EngineInterface, now: number): Promise<void> {
  const value = (await $.store.get(STORE_PRICES).catch(() => null)) as StoredPrices | null
  const stored = typeof value?.fetchedAt === 'number' && value.table ? value : null
  const last: PriceTable = { ...BUILT_IN, ...(stored?.table ?? {}) }
  current = last
  if (stored) lastNote = `Prices: fetched ${new Date(stored.fetchedAt).toISOString().slice(0, 16)}Z`
  if (isFresh(stored, now) || now - lastTry < RETRY_MS) return
  lastTry = now
  let error = ''
  const res = await $.http.fetch(PRICES_URL, { timeoutMs: FETCH_TIMEOUT_MS }).catch((e: unknown) => {
    error = e instanceof Error ? e.message : String(e)
    return null
  })
  const fetched = res?.ok ? parseLiteLlm(res.text) : {}
  if (Object.keys(fetched).length === 0) {
    const why = error || (res ? `HTTP ${res.status}, ${res.text.length} chars, nothing parsed` : 'no response')
    lastNote = `${lastNote}; last fetch failed: ${why}`
    return
  }
  current = mergePrices(last, fetched)
  lastNote = `Prices: fetched now (${Object.keys(fetched).length} models)`
  await $.store.set(STORE_PRICES, { fetchedAt: now, table: current, v: PRICES_VERSION }).catch(() => undefined)
}
