import { expect, test } from 'claude-code/testing'

import { emptyLedger, modelTokens, repoDay } from './ledger.js'
import { BUILT_IN } from './prices.js'
import { heatmap, heatmapSvg, OWN_SHARE, recentRepos, repoToday, reposView } from './repos.js'

const MIN = 60_000
const OPUS = 'claude-opus-5-5'
const UNKNOWN = 'claude-mystery-9'
// Wed 2 Dec 2026, local noon.
const NOW = new Date(2026, 11, 2, 12).getTime()

function sample() {
  const ledger = emptyLedger()
  const a = repoDay(ledger, '2026-12-01', 'c:/work/api')
  modelTokens(a, OPUS)[1] = 1_000_000
  a.spans = [[0, 30 * MIN]]
  const b = repoDay(ledger, '2026-12-02', 'c:/work/web')
  modelTokens(b, OPUS)[0] = 1_000_000
  modelTokens(b, UNKNOWN)[0] = 5
  b.spans = [[0, 10 * MIN]]
  const old = repoDay(ledger, '2026-11-10', 'c:/work/old')
  modelTokens(old, OPUS)[1] = 10

  return ledger
}

test('reposView prices per model, names repos and caps rows', () => {
  const ledger = sample()
  const week = reposView(ledger, { 'c:/work/api': 'API' }, [], BUILT_IN, 'week', 0, NOW, 1)

  expect(week.label).toBe('29 Nov – 5 Dec')
  // Opus 5.5: 1M out at $20 + 1M in at $4; the unknown model adds nothing and marks it partial.
  expect(week.usd).toBe(24)
  expect(week.isPartial).toBe(true)
  expect(week.models.map(m => m.model)).toEqual([OPUS, UNKNOWN])
  expect(week.repos).toEqual([
    { repo: 'c:/work/web', name: 'web', tokens: 1_000_005, ms: 10 * MIN, usd: 4, isPartial: true },
  ])
  expect(week.more).toBe(1)

  const all = reposView(ledger, {}, [], BUILT_IN, 'all', 0, NOW, 10)
  expect(all.repos.map(r => r.name)).toEqual(['web', 'api', 'old'])
  // Expanded: no cap, nothing left over.
  const expanded = reposView(ledger, {}, [], BUILT_IN, 'all', 0, NOW, Infinity)
  expect([expanded.repos.length, expanded.more]).toEqual([3, 0])
  expect(reposView(ledger, {}, [], BUILT_IN, 'day', -2, NOW, 10).repos).toEqual([])
})

test('a plain folder holding repos becomes one row with its repos and its own share', () => {
  const ledger = emptyLedger()
  const add = (repo: string, out: number, spans: [number, number][]) => {
    const e = repoDay(ledger, '2026-12-02', repo)
    modelTokens(e, OPUS)[1] = out
    e.spans = spans
  }
  add('c:/vc', 300, [[0, 20 * MIN]])
  add('c:/vc/api', 200, [[10 * MIN, 30 * MIN]])
  add('c:/vc/web', 100, [[60 * MIN, 70 * MIN]])
  add('c:/solo', 50, [[0, MIN]])
  // A git repo with a repo under it (a submodule) stays flat.
  add('c:/solo/sub', 10, [[0, MIN]])

  const day = reposView(ledger, {}, ['c:/vc/api', 'c:/vc/web', 'c:/solo', 'c:/solo/sub'], BUILT_IN, 'day', 0, NOW, 10)
  const vc = day.repos[0]
  expect(day.repos.map(r => r.repo)).toEqual(['c:/vc', 'c:/solo', 'c:/solo/sub'])
  expect([vc?.name, vc?.tokens, vc?.ms]).toEqual(['vc', 600, 40 * MIN])
  expect(vc?.children?.map(c => c.name)).toEqual(['api', 'web', OWN_SHARE])
  expect(day.repos[1]?.children).toBeUndefined()

  // A day where the folder's own share all went to its repos still groups.
  const next = repoDay(ledger, '2026-12-03', 'c:/vc/api')
  modelTokens(next, OPUS)[1] = 50
  const later = reposView(ledger, { 'c:/vc': 'VC' }, ['c:/vc/api', 'c:/vc/web'], BUILT_IN, 'day', 1, NOW, 10)
  expect(later.repos.map(r => [r.name, r.children?.map(c => c.name)])).toEqual([['VC', ['api']]])
})

test('heatmap ends this week, blanks future days and grades by rank', () => {
  const columns = heatmap(sample(), NOW, 4)

  expect(columns.length).toBe(4)
  const last = columns[3] ?? []
  expect(last[0]?.day).toBe('2026-11-29')
  expect(last.map(c => c.isFuture)).toEqual([false, false, false, false, true, true, true])
  // Non-zero days ranked: 10 (10 Nov) → 1, 1M (1 Dec) → 3, 1,000,005 (2 Dec) → 4.
  expect(columns[0]?.[2]?.level).toBe(1)
  expect(last[2]?.level).toBe(3)
  expect(last[3]?.level).toBe(4)
  expect(last[0]?.level).toBe(0)
  expect(heatmapSvg(columns)).toMatch(/^<svg .*<\/svg>$/)
})

test('recentRepos lists git repos of the last days, newest first; repoToday reads today', () => {
  const ledger = sample()
  const tops = ['c:/work/api', 'c:/work/web', 'c:/work/old']
  const recent = recentRepos(ledger, tops, { 'c:/work/api': 'API' }, NOW, 7, 'c:/work/web')

  // web is the current repo; old is past 7 days.
  expect(recent).toEqual([{ key: 'c:/work/api', name: 'API', lastAt: 30 * MIN }])
  expect(repoToday(ledger, 'c:/work/web', BUILT_IN, NOW)?.tokens).toBe(1_000_005)
  expect(repoToday(ledger, 'c:/work/api', BUILT_IN, NOW)).toBeNull()
})
