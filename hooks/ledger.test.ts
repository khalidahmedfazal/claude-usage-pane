import { expect, test } from 'claude-code/testing'

import {
  addSpan,
  childNames,
  dayTotals,
  durationText,
  emptyLedger,
  firstCwd,
  IDLE_CAP_MS,
  modelTokens,
  parseLine,
  periodRange,
  repoDay,
  summarize,
  tokensText,
  unionSpans,
  utf8Bytes,
} from './ledger.js'

const MIN = 60_000
const MODEL = 'claude-opus-5-5'
// Wed 2 Dec 2026, local noon.
const NOW = new Date(2026, 11, 2, 12).getTime()

test('parseLine reads a response and skips synthetic or unrelated lines', () => {
  const usage = {
    input_tokens: 3,
    output_tokens: 40,
    cache_read_input_tokens: 500,
    cache_creation: { ephemeral_5m_input_tokens: 6, ephemeral_1h_input_tokens: 70 },
  }
  const line = JSON.stringify({
    type: 'assistant',
    timestamp: '2026-12-02T09:00:00.000Z',
    cwd: 'C:\\repo',
    message: { id: 'msg_1', model: MODEL, usage },
  })
  expect(parseLine(line)?.response).toEqual({ id: 'msg_1', model: MODEL, tokens: [3, 40, 500, 6, 70] })
  expect(parseLine(line.replace(MODEL, '<synthetic>'))?.response).toBe(null)
  expect(parseLine('{"type":"summary"}')).toBe(null)
  expect(parseLine('{"type":"user", broken')).toBe(null)
})

test('parseLine keeps tool-call inputs; childNames finds children of a folder, last first', () => {
  const line = JSON.stringify({
    type: 'assistant',
    timestamp: '2026-12-02T09:00:00.000Z',
    message: {
      content: [
        { type: 'text', text: 'C:\\ws\\ignored\\a.ts' },
        { type: 'tool_use', name: 'Read', input: { file_path: 'C:\\WS\\Api\\src\\a.ts', limit: 5 } },
        { type: 'tool_use', name: 'Bash', input: { command: 'cd "c:/ws/web" && ls c:/ws/api' } },
      ],
    },
  })
  const inputs = parseLine(line)?.inputs ?? []
  expect(inputs).toEqual(['C:\\WS\\Api\\src\\a.ts', 'cd "c:/ws/web" && ls c:/ws/api'])
  expect(childNames('c:/ws', inputs)).toEqual(['api', 'web', 'Api'])
  expect(childNames('c:/ws', ['C:\\other\\api'])).toEqual([])
})

test('utf8Bytes counts multi-byte characters', () => {
  expect(utf8Bytes('a\n')).toBe(2)
  expect(utf8Bytes('é')).toBe(2)
  expect(utf8Bytes('م')).toBe(2)
  expect(utf8Bytes('€')).toBe(3)
  expect(utf8Bytes('😀')).toBe(4)
})

test('spans merge within the idle cap and split past it', () => {
  let spans = addSpan([], 0)
  spans = addSpan(spans, 10 * MIN)
  spans = addSpan(spans, 10 * MIN + IDLE_CAP_MS + 1)
  expect(spans).toEqual([
    [0, 10 * MIN],
    [10 * MIN + IDLE_CAP_MS + 1, 10 * MIN + IDLE_CAP_MS + 1],
  ])
  expect(addSpan(spans, 5 * MIN)).toEqual(spans)
  expect(unionSpans([[[0, 10 * MIN]], [[5 * MIN, 20 * MIN]]])).toEqual([[0, 20 * MIN]])
})

test('period ranges: week starts Sunday, offsets step back', () => {
  expect(periodRange('day', 0, NOW)).toEqual({ from: '2026-12-02', to: '2026-12-02', label: 'Wed 2 Dec' })
  expect(periodRange('week', 0, NOW)).toEqual({ from: '2026-11-29', to: '2026-12-05', label: '29 Nov – 5 Dec' })
  expect(periodRange('week', -1, NOW).from).toBe('2026-11-22')
  expect(periodRange('month', -1, NOW)).toEqual({ from: '2026-11-01', to: '2026-11-30', label: 'Nov 2026' })
  expect(periodRange('month', 1, NOW).to).toBe('2027-01-31')
  expect(periodRange('year', 0, NOW).label).toBe('2026')
})

test('summarize totals repos, models and unions time across repos', () => {
  const ledger = emptyLedger()
  const a = repoDay(ledger, '2026-12-01', 'c:/a')
  modelTokens(a, MODEL)[1] = 100
  a.spans = [[0, 30 * MIN]]
  const b = repoDay(ledger, '2026-12-01', 'c:/b')
  modelTokens(b, MODEL)[1] = 300
  b.spans = [[10 * MIN, 40 * MIN]]
  const old = repoDay(ledger, '2026-11-01', 'c:/a')
  modelTokens(old, MODEL)[1] = 5

  const week = summarize(ledger, periodRange('week', 0, NOW))
  expect(week.repos.map(r => r.repo)).toEqual(['c:/b', 'c:/a'])
  expect(week.tokens[1]).toBe(400)
  expect(week.ms).toBe(40 * MIN)
  expect(summarize(ledger, periodRange('all', 0, NOW, ledger)).tokens[1]).toBe(405)
  expect(dayTotals(ledger)).toEqual({ '2026-12-01': 400, '2026-11-01': 5 })
})

test('formatters', () => {
  expect(tokensText(950)).toBe('950')
  expect(tokensText(12_400)).toBe('12K')
  expect(tokensText(3_250_000)).toBe('3.3M')
  expect(durationText(45 * MIN)).toBe('45m')
  expect(durationText(125 * MIN)).toBe('2h 05m')
})

test('firstCwd reads the first cwd field, escapes included', () => {
  const lines = [{ type: 'summary' }, { cwd: 'C:\\repo\\a', type: 'user' }, { cwd: 'C:\\other' }]
  const text = lines.map(l => JSON.stringify(l)).join('\n')
  expect(firstCwd(text)).toBe('C:\\repo\\a')
  expect(firstCwd('{"type":"summary"}')).toBe(null)
})
