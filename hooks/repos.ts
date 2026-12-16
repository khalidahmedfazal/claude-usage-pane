// Pure REPOS view logic: ledger + prices in, rows and heatmap out. No $ here.

import {
  baseName,
  dayKey,
  dayTotals,
  periodRange,
  spansMs,
  summarize,
  totalTokens,
  unionSpans,
  WEEK_STARTS_ON,
} from './ledger.js'
import type { Ledger, Period, Range, Tokens } from './ledger.js'
import { costOfModels } from './prices.js'
import type { PriceTable } from './prices.js'

export type Money = { usd: number; isPartial: boolean }
export type ModelRow = Money & { model: string; tokens: number }
// A workspace (a plain folder holding repos) carries its repos, plus its own share as OWN_SHARE, in children.
export type RepoRow = Money & { repo: string; name: string; tokens: number; ms: number; children?: RepoRow[] }
export type ReposView = Money & {
  label: string
  tokens: number
  ms: number
  models: ModelRow[]
  repos: RepoRow[]
  more: number
}

function money(models: Record<string, Tokens>, table: PriceTable): Money {
  const { usd, unpriced } = costOfModels(models, table)

  return { usd, isPartial: unpriced.length > 0 }
}

// Models by cost, then tokens; models with no tokens left out.
export function modelRows(models: Record<string, Tokens>, table: PriceTable): ModelRow[] {
  return Object.entries(models)
    .map(([model, t]) => ({ model, tokens: totalTokens(t), ...money({ [model]: t }, table) }))
    .filter(m => m.tokens > 0)
    .sort((a, b) => b.usd - a.usd || b.tokens - a.tokens)
}

export const OWN_SHARE = 'not in a repo'

function isUnder(key: string, folder: string): boolean {
  return key.startsWith(`${folder}/`)
}

// Time across several keys, unioned per day so parallel sessions count once.
function unionMs(ledger: Ledger, range: Range, keys: readonly string[]): number {
  let ms = 0
  for (const [day, byRepo] of Object.entries(ledger.days)) {
    if (day < range.from || day > range.to) continue
    ms += spansMs(unionSpans(keys.map(k => byRepo[k]?.spans ?? [])))
  }

  return ms
}

// A plain folder (not a git repo) with repos under it becomes one row holding them. Any folder the ledger
// ever recorded counts, so a period whose own share all went to its repos still groups.
function groupWorkspaces(
  rows: RepoRow[],
  tops: readonly string[],
  names: Record<string, string>,
  ledger: Ledger,
  range: Range,
): RepoRow[] {
  const isRepo = new Set(tops)
  const known = new Set(Object.values(ledger.days).flatMap(byRepo => Object.keys(byRepo)))
  const folders = [...known].filter(k => !isRepo.has(k) && rows.some(o => isUnder(o.repo, k)))
  const home = (key: string) =>
    folders.filter(f => isUnder(key, f)).sort((a, b) => b.length - a.length)[0] ?? null
  const out: RepoRow[] = []
  for (const folder of folders) {
    if (home(folder) !== null) continue
    const own = rows.find(r => r.repo === folder)
    const members = rows.filter(r => r.repo !== folder && isUnder(r.repo, folder))
    const all = own ? [...members, own] : members
    out.push({
      repo: folder,
      name: own?.name ?? names[folder] ?? baseName(folder),
      tokens: all.reduce((n, r) => n + r.tokens, 0),
      ms: unionMs(ledger, range, all.map(r => r.repo)),
      usd: all.reduce((n, r) => n + r.usd, 0),
      isPartial: all.some(r => r.isPartial),
      children: [...members.sort((a, b) => b.tokens - a.tokens), ...(own ? [{ ...own, name: OWN_SHARE }] : [])],
    })
  }
  for (const r of rows) if (!folders.some(f => r.repo === f || isUnder(r.repo, f))) out.push(r)

  return out.sort((a, b) => b.tokens - a.tokens || b.ms - a.ms)
}

// Row times are per repo; the total is their union per day, so rows may sum to more.
export function reposView(
  ledger: Ledger,
  names: Record<string, string>,
  tops: readonly string[],
  table: PriceTable,
  period: Period,
  offset: number,
  now: number,
  maxRows: number,
): ReposView {
  const range = periodRange(period, offset, now, ledger)
  const s = summarize(ledger, range)
  const models = modelRows(s.models, table)
  const flat = s.repos.map(r => ({
    repo: r.repo,
    name: names[r.repo] ?? baseName(r.repo),
    tokens: totalTokens(r.tokens),
    ms: r.ms,
    ...money(r.models, table),
  }))
  const repos = groupWorkspaces(flat, tops, names, ledger, range)

  return {
    label: range.label,
    tokens: totalTokens(s.tokens),
    ms: s.ms,
    ...money(s.models, table),
    models,
    repos: repos.slice(0, maxRows),
    more: Math.max(0, repos.length - maxRows),
  }
}

// --- REPO box: the launch repo today, and other repos worked in lately ---

export type RepoToday = Money & { tokens: number; ms: number; models: ModelRow[] }

export function repoToday(ledger: Ledger, key: string, table: PriceTable, now: number): RepoToday | null {
  const r = summarize(ledger, periodRange('day', 0, now)).repos.find(x => x.repo === key)

  return r ? { tokens: totalTokens(r.tokens), ms: r.ms, ...money(r.models, table), models: modelRows(r.models, table) } : null
}

export type RecentRepo = { key: string; name: string; lastAt: number }

// Git repos active in the last `days` local days, newest activity first.
export function recentRepos(
  ledger: Ledger,
  tops: readonly string[],
  names: Record<string, string>,
  now: number,
  days: number,
  exclude: string | null,
): RecentRepo[] {
  const d = new Date(now)
  const from = dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - (days - 1)).getTime())
  const isTop = new Set(tops)
  const last: Record<string, number> = {}
  for (const [day, byRepo] of Object.entries(ledger.days)) {
    if (day < from) continue
    for (const [key, entry] of Object.entries(byRepo)) {
      if (!isTop.has(key) || key === exclude) continue
      const end = entry.spans.reduce((m, [, e]) => Math.max(m, e), 0)
      if (end > (last[key] ?? 0)) last[key] = end
    }
  }

  return Object.entries(last)
    .map(([key, lastAt]) => ({ key, name: names[key] ?? baseName(key), lastAt }))
    .sort((a, b) => b.lastAt - a.lastAt)
}

// --- Heatmap: trailing weeks ending today, one column per week ---

export const HEAT_LEVELS = 5
export type HeatCell = { day: string; tokens: number; level: number; isFuture: boolean }

// Level 1-4 by rank among the window's non-zero days (equal days share a level), so one heavy day doesn't flatten the rest.
function levelOf(tokens: number, sorted: readonly number[]): number {
  if (tokens <= 0) return 0
  if (sorted.length < 2) return HEAT_LEVELS - 1

  return 1 + Math.round(((HEAT_LEVELS - 2) * sorted.indexOf(tokens)) / (sorted.length - 1))
}

export function heatmap(ledger: Ledger, now: number, weeks: number): HeatCell[][] {
  const totals = dayTotals(ledger)
  const d = new Date(now)
  const back = (d.getDay() - WEEK_STARTS_ON + 7) % 7
  const today = dayKey(now)
  const days: { day: string; tokens: number }[][] = []
  for (let w = 0; w < weeks; w++) {
    const col: { day: string; tokens: number }[] = []
    for (let i = 0; i < 7; i++) {
      const day = dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - back - (weeks - 1 - w) * 7 + i).getTime())
      col.push({ day, tokens: totals[day] ?? 0 })
    }
    days.push(col)
  }
  const sorted = days
    .flat()
    .filter(c => c.day <= today && c.tokens > 0)
    .map(c => c.tokens)
    .sort((a, b) => a - b)

  return days.map(col =>
    col.map(c => ({ ...c, level: c.day > today ? 0 : levelOf(c.tokens, sorted), isFuture: c.day > today })),
  )
}

const CELL_PX = 11
const GAP_PX = 2
// One green, more opaque per level: the busiest days stand out on light and dark themes.
export const HEAT_COLORS = ['#8888884d', '#3fa66b59', '#3fa66b8c', '#3fa66bcc', '#3fa66b']
// Terminal cells: shade by glyph, since a terminal may not draw alpha.
export const HEAT_GLYPHS = ['··', '░░', '▒▒', '▓▓', '██']
export const HEAT_TERMINAL_COLOR = '#3fa66b'

export function heatmapSvg(columns: readonly HeatCell[][]): string {
  const step = CELL_PX + GAP_PX
  const w = columns.length * step - GAP_PX
  const h = 7 * step - GAP_PX
  const rects = columns
    .flatMap((col, x) =>
      col.map((c, y) =>
        c.isFuture
          ? ''
          : `<rect x="${x * step}" y="${y * step}" width="${CELL_PX}" height="${CELL_PX}" rx="2" fill="${HEAT_COLORS[c.level] ?? HEAT_COLORS[0]}"/>`,
      ),
    )
    .join('')

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${rects}</svg>`
}
