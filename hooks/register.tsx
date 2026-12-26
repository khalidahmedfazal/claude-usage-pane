import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionCost, SessionRateLimit } from 'claude-code'

import type {
  BranchRow,
  CostRating,
  CostView,
  GitState,
  Handoff,
  OtherRepo,
  RateLimit,
  Release,
  SessionFigures,
} from '../types'
import {
  ALERT_COLOR,
  BRANCH_DAYS,
  BRANCH_REFS,
  BRANCH_ROWS,
  branchChoices,
  branchFormat,
  branchRef,
  mergedNames,
  parseBranches,
  UNRELEASED_MERGED,
  unreleasedCount,
} from './branches.js'
import { FILES_ARGS, filesInput, parseFiles, parseRefList, parseStatus, REFS_ARGS, STATUS_ARGS } from './git.js'
import type { Refs } from './git.js'
import { baseName, durationText, MONTHS, pathKey, PERIODS, tokensText } from './ledger.js'
import type { Period } from './ledger.js'
import { collectClaude, collectCodex, finishAgent, INPUT, isBusy, POLL_MS, publishSession, QUEUED, removeSession, RUNNING, setState, startAgent, STATUS_ORDER, STATUS_TEXT } from './live.js'
import { priceNote, prices, refreshPrices } from './prices.js'
import { codexPercent } from './codex.js'
import type { CodexLimit, CodexLimits } from './codex.js'
import { HEAT_GLYPHS, HEAT_TERMINAL_COLOR, heatmap, heatmapSvg, modelRows, recentRepos, repoToday, reposView } from './repos.js'
import type { HeatCell, Money, RepoRow } from './repos.js'
import { claudeHome, runScan, sessionLaunchCwd, sessionTranscript, snapshot } from './scanner.js'
import type { ScanResult } from './scanner.js'
import { readShared, writeShared } from './shared.js'
import { emptyTally, figures, readSession, TTL_1H_MS } from './session.js'

const PANE = 'usage-pane'
const TITLE = 'Usage'
const COMMAND = 'usage-pane'
const COMMAND_SCAN = 'usage-pane-scan'
const SCAN_EVERY_MS = 2 * 60_000

const KIND_SESSION = 'five_hour'
const KIND_WEEKLY = 'seven_day'
const FABLE_PATTERN = /fable/i
const CODEX_LABEL = 'Codex'
const CLAUDE_LABEL = 'Claude'

const HOUR_MS = 3_600_000
const WEEK_MS = 7 * 24 * HOUR_MS
const GIT_CHECK_MS = 60_000
// A reading this old is read again: soon while a session works, seldom when idle. Just under the timers' periods.
const GIT_WORKING_MS = 55_000
const GIT_IDLE_MS = 595_000
const OTHERS_MS = 595_000
const SHARED_GIT = 'git'
const SHARED_OTHERS = 'others'
const SHARED_FETCH = 'fetch'
const GIT_TIMEOUT_MS = 5_000
// Background fetch so teammates' new origin branches show; never prompts for a login.
const FETCH_EVERY_MS = 15 * 60_000
const FETCH_AGAIN_MS = FETCH_EVERY_MS - 5_000
const FETCH_TIMEOUT_MS = 60_000
const FETCH_ARGS = ['fetch', '--prune', '--no-tags', '--quiet', 'origin']
const NO_PROMPT_ENV = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
const TICK_MS = 60_000
// Cache line turns to a warning in the last fifth of its life.
const CACHE_SOON_SHARE = 0.2
const OTHER_REPOS = 5
const OTHER_DAYS = 7

const RING_PX = 92
const RING_STROKE = 9.5
const COLOR_TRACK = '#8888884d'
const COLOR_OK = '#3fa66b'
const COLOR_WARN = '#d9a020'
const COLOR_HIGH = '#d9534f'
const WARN_AT = 50
const HIGH_AT = 80
const CONTEXT_WARN_AT = 85

const SECTION_USAGE = 'USAGE'
const SECTION_SESSION = 'SESSION'
const SECTION_REPO = 'REPO'
const SECTION_ACTIVITY = 'ACTIVITY'
const SECTION_OTHER = 'OTHER REPOS'
const SECTION_BRANCHES = 'BRANCHES'
// Top-level section outline; VS Code draws dim and default borders alike, so a set grey stands out.
const SECTION_BORDER = '#6B6B6B'
const KEY_BRANCHES = 'repo-branches'
const KEY_COMPARE = 'repo-compare'
const CLEAN = 'clean'
const SHOW = 'Show'
const HIDE = 'Hide'
const DETACHED = 'detached'

const REPO_ROWS = 8
const HEAT_WEEKS = 26
// Terminal heatmap: two cells per day, plus room for the frame.
const HEAT_CELL = 2
const HEAT_MARGIN = 6
const PERIOD_LABEL: Record<Period, string> = { day: 'Day', week: 'Week', month: 'Month', year: 'Year', all: 'All' }
const PERIOD_HOTKEY: Record<Period, string> = { day: 'd', week: 'w', month: 'm', year: 'y', all: 'a' }
const HOTKEY_PREV = 'p'
const HOTKEY_NEXT = 'n'
const KEY_PREV = 'repos-prev'
const KEY_NEXT = 'repos-next'
const KEY_MORE = 'repos-more'

const GIT_DIR = '.git'
const CHANGELOG = 'CHANGELOG.md'
const RELEASE_MARKER = '.release-marker'
const ALERT_DOT = '●'
// Off-terminal spacing: half a cell between groups and between two-line rows.
const ROW_GAP = 0.5
// Between the dropdown and the summary line.
const BRANCH_HEADER_GAP = 0.25
// Between ACTIVITY rows (a workspace with its repos counts as one).
const REPO_GROUP_GAP = 0.125
const ANNOUNCE_MARKER = '.announce-marker'
const RELEASE_CONFIG = '.release-config.json'
const FEAT_SUBJECT = /^feat(ure)?(\([^)]*\))?!?:/
const FIX_SUBJECT = /^(fix|hotfix|perf)(\([^)]*\))?!?:/
const HANDOFFS_DIR = 'handoffs'
const CLAUDE_HOME = /^(.*[\\/]\.claude)[\\/]/
const NEXT_LINE = /^\*\*Next:\*\*\s*(.+)$/m
const NEXT_MAX = 160
const VERSION_PATTERNS = [/<VersionPrefix>([^<]+)<\/VersionPrefix>/, /"version"\s*:\s*"([^"]+)"/]

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// Bump a tag when its value's fields change: it drops what an older version stored.
const limits = atom({ plugin: 'usage-pane', key: 'limits' } as const, [], { shape: 'limits-1' })
const contextPercent = atom({ plugin: 'usage-pane', key: 'contextPercent' } as const, null, {
  shape: 'context-1',
})
const git = atom({ plugin: 'usage-pane', key: 'git' } as const, null, { shape: 'git-6' })
const session = atom({ plugin: 'usage-pane', key: 'session' } as const, null, { shape: 'session-1' })
const others = atom({ plugin: 'usage-pane', key: 'others' } as const, [], { shape: 'others-1' })
const branchesExpanded = atom({ plugin: 'usage-pane', key: 'branchesExpanded' } as const, false, {
  shape: 'expanded-1',
})
const compareTo = atom({ plugin: 'usage-pane', key: 'compareTo' } as const, null, { shape: 'compare-1' })
const tick = atom({ plugin: 'usage-pane', key: 'tick' } as const, 0, { shape: 'tick-1' })
const cost = atom({ plugin: 'usage-pane', key: 'cost' } as const, null, { shape: 'cost-1' })
const reposPeriod = atom({ plugin: 'usage-pane', key: 'reposPeriod' } as const, 'day', { shape: 'period-1' })
const reposOffset = atom({ plugin: 'usage-pane', key: 'reposOffset' } as const, 0, { shape: 'offset-1' })
const reposExpanded = atom({ plugin: 'usage-pane', key: 'reposExpanded' } as const, false, { shape: 'expanded-1' })
const ledgerRev = atom({ plugin: 'usage-pane', key: 'ledgerRev' } as const, 0, { shape: 'rev-1' })

// Cross-session cost history in $.store: [sessionId, usd][], newest last.
const STORE_COST_HISTORY = 'costHistory'
const HISTORY_MAX = 200
const HISTORY_MIN_USD = 0.1
const LEARN_AFTER = 10
const FIXED_LOW_USD = 5
const FIXED_HIGH_USD = 20
const LOW_OF_MEDIAN = 0.5
const HIGH_OF_MEDIAN = 2
const RATING_COLOR: Record<CostRating, string> = { Low: 'success', Typical: 'text', High: ALERT_COLOR }

type CostEntry = [string, number]

function isCostEntry(value: unknown): value is CostEntry {
  return Array.isArray(value) && typeof value[0] === 'string' && typeof value[1] === 'number'
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)

  return sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}

// Saves this session's cost and rates it against earlier sessions.
async function rateCost($: EngineInterface, now: SessionCost): Promise<CostView> {
  const id = await $.session.id()
  const stored = await $.store.get(STORE_COST_HISTORY)
  const history = (Array.isArray(stored) ? stored : []).filter(isCostEntry).filter(([sid]) => sid !== id)
  const earlier = history.map(([, usd]) => usd).filter(usd => usd >= HISTORY_MIN_USD)

  await $.store.set(STORE_COST_HISTORY, [...history, [id, now.usd]].slice(-HISTORY_MAX))

  const usd = now.usd
  const isLearned = earlier.length >= LEARN_AFTER
  const mid = isLearned ? median(earlier) : null
  const [low, high] = mid === null ? [FIXED_LOW_USD, FIXED_HIGH_USD] : [mid * LOW_OF_MEDIAN, mid * HIGH_OF_MEDIAN]

  return {
    usd,
    isPartial: now.hasUnknownPrice === true,
    rating: usd < low ? 'Low' : usd > high ? 'High' : 'Typical',
    median: mid,
    sessions: earlier.length,
  }
}

function usdText(usd: number): string {
  return `$${usd.toFixed(2)}`
}

async function refreshCost($: EngineInterface, now: SessionCost): Promise<void> {
  const view = await rateCost($, now)
  await update($, cost, () => view)
}

function costBasis(view: CostView): string {
  return view.median === null
    ? `Fixed bands until ${LEARN_AFTER} sessions (${view.sessions} so far)`
    : `vs your median ${usdText(view.median)} (${view.sessions} sessions)`
}

// note: replaces the reset line.
type Ring = { label: string; limit?: RateLimit; note?: string }

function colorFor(pct: number): string {
  return pct >= HIGH_AT ? COLOR_HIGH : pct >= WARN_AT ? COLOR_WARN : COLOR_OK
}

function ringSvg(pct?: number): string {
  const r = (RING_PX - RING_STROKE) / 2
  const c = RING_PX / 2
  const len = 2 * Math.PI * r
  const fill = pct === undefined ? 0 : Math.min(100, Math.max(0, pct))
  const arc =
    fill > 0
      ? `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${colorFor(fill)}" stroke-width="${RING_STROKE}" stroke-linecap="round" stroke-dasharray="${(len * fill) / 100} ${len}" transform="rotate(-90 ${c} ${c})"/>`
      : ''

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${RING_PX}" height="${RING_PX}" viewBox="0 0 ${RING_PX} ${RING_PX}"><circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${COLOR_TRACK}" stroke-width="${RING_STROKE}"/>${arc}</svg>`
}

function clock(d: Date): string {
  const h = d.getHours()
  const m = d.getMinutes().toString().padStart(2, '0')

  return `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`
}

function when(d: Date, now: number): string {
  const sameDay = new Date(now).toDateString() === d.toDateString()

  return sameDay ? clock(d) : `${DAYS[d.getDay()]} ${clock(d)}`
}

function pctText(pct?: number | null): string {
  return pct === undefined || pct === null ? '–' : `${Math.round(pct)}%`
}

// claude-opus-5-5 -> Opus 5.5; anything else is shown as is.
function modelName(id: string): string {
  const m = /^claude-([a-z]+)-(\d+)-(\d+)(.*)$/.exec(id)
  if (!m) return id
  const [, family = '', major, minor, rest] = m

  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}.${minor}${rest}`
}

function weeklyPace(limit: RateLimit | undefined, now: number): string | undefined {
  if (!limit?.resetsAt || limit.percentUsed <= 0) return undefined
  const resetsAt = Date.parse(limit.resetsAt)
  const elapsed = WEEK_MS - (resetsAt - now)
  if (!(elapsed > 0)) return undefined

  const rate = limit.percentUsed / elapsed
  const projected = Math.round(rate * WEEK_MS)
  const hitAt = now + (100 - limit.percentUsed) / rate

  return hitAt >= resetsAt
    ? `Pace: ~${projected}% by reset`
    : `Pace: runs out ~${when(new Date(hitAt), now)}`
}

// Codex part: `Codex 5h 3% · Week 2%`, each window left out when Codex has not reported it.
function codexStatus(codex: CodexLimits | null, now: number): string | undefined {
  if (!codex) return undefined
  const parts = [
    codex.session ? `5h ${pctText(codexPercent(codex.session, now))}` : null,
    codex.weekly ? `Week ${pctText(codexPercent(codex.weekly, now))}` : null,
  ].filter(Boolean)

  return parts.length ? `${CODEX_LABEL} ${parts.join(' · ')}` : undefined
}

function statusText(list: readonly SessionRateLimit[], codex: CodexLimits | null, now: number): string | undefined {
  const session = list.find(l => l.kind === KIND_SESSION)
  const weekly = list.find(l => l.kind === KIND_WEEKLY)
  const claude = session || weekly ? `Session ${pctText(session?.percentUsed)} · Weekly ${pctText(weekly?.percentUsed)}` : null
  const parts = [claude, codexStatus(codex, now)].filter(Boolean)

  return parts.length ? parts.join(' · ') : undefined
}

// Claude's limits as last measured; the status line is redrawn from them when Codex limits change.
let claudeLimits: readonly SessionRateLimit[] = []

function setStatus($: EngineInterface, list?: readonly SessionRateLimit[]): void {
  if (list) claudeLimits = list
  $.ui.status(statusText(claudeLimits, snapshot().codex, Date.now()))
}

function codexRing(label: string, limit: CodexLimit, now: number): Ring {
  const isReset = limit.resetsAt <= now
  const percentUsed = codexPercent(limit, now) ?? 0

  return {
    label,
    limit: { kind: label, percentUsed, resetsAt: new Date(limit.resetsAt).toISOString() },
    note: isReset ? `Reset ${when(new Date(limit.resetsAt), now)}` : undefined,
  }
}

function bump(version: string, feats: number, fixes: number): string | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version)
  if (!m) return null
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (feats > 0) return `${major}.${minor + 1}.0`
  if (fixes > 0) return `${major}.${minor}.${patch + 1}`

  return null
}

// Untrimmed at the front: a status line starts with a space.
async function gitOut($: EngineInterface, cwd: string, args: string[], stdin?: string): Promise<string | null> {
  const run = await $.process.run(['git', ...args], { cwd, stdin, timeoutMs: GIT_TIMEOUT_MS }).catch(() => null)

  return run && run.exitCode === 0 ? run.stdout.trimEnd() : null
}

async function readText($: EngineInterface, path: string): Promise<string | null> {
  return (await $.fs.exists(path)) ? (await $.fs.read(path)).trim() : null
}

// The base branch's committed copies, so a checked-out feature branch's stale markers don't show.
async function readCommitted($: EngineInterface, root: string, base: string | null, paths: string[]): Promise<Map<string, string>> {
  if (base) return parseFiles((await gitOut($, root, FILES_ARGS, filesInput(base, paths))) ?? '', paths)
  const texts = await Promise.all(paths.map(async path => [path, await readText($, `${root}/${path}`)] as const))

  return new Map(texts.filter((found): found is readonly [string, string] => found[1] !== null))
}

// Only versionFile is read from the config.
function versionFileOf(config: string | undefined): string | null {
  try {
    const parsed: unknown = config ? JSON.parse(config) : null

    return parsed && typeof parsed === 'object' && 'versionFile' in parsed && typeof parsed.versionFile === 'string'
      ? parsed.versionFile
      : null
  } catch {
    return null
  }
}

// Per repo: the version file named last time, so it is read along with the markers.
const versionFiles = new Map<string, string>()

async function readReleaseFiles($: EngineInterface, root: string, base: string | null): Promise<Map<string, string>> {
  const known = versionFiles.get(root)
  const files = await readCommitted($, root, base, [RELEASE_MARKER, RELEASE_CONFIG, ANNOUNCE_MARKER, ...(known ? [known] : [])])
  const named = versionFileOf(files.get(RELEASE_CONFIG))
  if (named && named !== known) {
    versionFiles.set(root, named)
    for (const [path, text] of await readCommitted($, root, base, [named])) files.set(path, text)
  }

  return files
}

// Per repo: the commit subjects since the marker, read again only when either end moves.
const releaseLogs = new Map<string, { range: string; log: string }>()

async function readReleaseLog($: EngineInterface, root: string, marker: string, refs: Refs): Promise<string> {
  const range = `${marker}..${refs.baseCommit}`
  const known = releaseLogs.get(root)
  if (refs.baseCommit && known?.range === range) return known.log
  const log = await gitOut($, root, ['log', '--no-merges', '--format=%s', `${marker}..${refs.base ?? 'HEAD'}`])
  if (log !== null && refs.baseCommit) releaseLogs.set(root, { range, log })

  return log ?? ''
}

async function readRelease($: EngineInterface, root: string, refs: Refs, files: Map<string, string>): Promise<Release | null> {
  const marker = files.get(RELEASE_MARKER)
  if (!marker) return null

  const subjects = (await readReleaseLog($, root, marker, refs)).split('\n').filter(Boolean)
  const feats = subjects.filter(s => FEAT_SUBJECT.test(s)).length
  const fixes = subjects.filter(s => FIX_SUBJECT.test(s)).length

  const versionText = files.get(versionFileOf(files.get(RELEASE_CONFIG)) ?? '')
  const version = versionText
    ? (VERSION_PATTERNS.map(p => p.exec(versionText)?.[1]).find(Boolean) ?? null)
    : null
  const announced = files.get(ANNOUNCE_MARKER)

  return {
    feats,
    fixes,
    version,
    nextVersion: version ? bump(version, feats, fixes) : null,
    isAnnounced: version && announced !== undefined ? announced === version : null,
  }
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Newest ~/.claude/handoffs/<date>-<repo-folder-kebab>-<purpose>.md.
async function readHandoff($: EngineInterface, root: string): Promise<Handoff | null> {
  const home = CLAUDE_HOME.exec($.plugin.root)?.[1]
  const folder = root.split(/[\\/]/).pop()
  if (!home || !folder) return null

  const dir = `${home}/${HANDOFFS_DIR}`
  const kebab = folder.toLowerCase().replace(/[_\s]+/g, '-')
  const pattern = new RegExp(`^(\\d{4}-\\d{2}-\\d{2})-${escapeRegex(kebab)}-(.+)\\.md$`)
  const entries = await $.fs.list(dir).catch(() => [])
  const newest = entries
    .filter(entry => entry.kind === 'file')
    .map(entry => ({ entry, match: pattern.exec(entry.name) }))
    .filter(found => found.match !== null)
    .sort((a, b) => (b.match?.[1] ?? '').localeCompare(a.match?.[1] ?? '') || b.entry.mtimeMs - a.entry.mtimeMs)[0]
  if (!newest?.match) return null

  const text = await $.fs.read(`${dir}/${newest.entry.name}`).catch(() => '')
  const next = NEXT_LINE.exec(text)?.[1]?.replace(/[`*]/g, '').trim() ?? null

  return {
    date: newest.match[1] ?? '',
    purpose: newest.match[2] ?? '',
    next: next && next.length > NEXT_MAX ? `${next.slice(0, NEXT_MAX - 1)}…` : next,
  }
}

let lastScan: ScanResult | string | null = null

async function scanNow($: EngineInterface): Promise<void> {
  void refreshPrices($, Date.now()).catch(() => undefined)
  try {
    const result = await runScan($, await $.session.id())
    if (result) lastScan = result
  } catch (error) {
    lastScan = error instanceof Error ? error.message : String(error)
  }
  setStatus($)
  await update($, ledgerRev, n => n + 1)
  void refreshOthers($)
}

let isReadingOthers = false
let othersAt = 0

// Git repos from the ledger active lately, newest first; folders gone or no longer repos are skipped.
// One spare row: the launch repo is dropped at render, as git may not have found it yet.
async function refreshOthers($: EngineInterface): Promise<void> {
  if (isReadingOthers) return
  isReadingOthers = true
  try {
    const now = await $.clock.now()
    const shared = await readShared<OtherRepo[]>($, SHARED_OTHERS, '')
    if (shared && now - shared.at < OTHERS_MS) {
      if (shared.at !== othersAt) await update($, others, () => shared.value)
      othersAt = shared.at
      return
    }
    const snap = snapshot()
    const rows: OtherRepo[] = []
    for (const c of recentRepos(snap.ledger, snap.tops, snap.names, now, OTHER_DAYS, null)) {
      if (rows.length > OTHER_REPOS) break
      if (!(await $.fs.exists(c.key).catch(() => false))) continue
      const out = await gitOut($, c.key, STATUS_ARGS)
      if (out === null) continue
      const { branch, paths } = parseStatus(out)
      rows.push({ key: c.key, name: c.name, branch, changes: paths.length })
    }
    await update($, others, () => rows)
    // An empty ledger cost nothing to read, and may only be loading.
    if (!rows.length) return
    othersAt = now
    await writeShared($, SHARED_OTHERS, '', now, rows)
  } finally {
    isReadingOthers = false
  }
}

let tally = emptyTally()
let mainTranscript: string | null = null
let isReadingSession = false

async function refreshSession($: EngineInterface): Promise<void> {
  if (isReadingSession) return
  isReadingSession = true
  try {
    mainTranscript ??= await sessionTranscript($, await $.session.id()).catch(() => null)
    if (!mainTranscript) return
    await readSession($, tally, mainTranscript)
    const view = figures(tally)
    await update($, session, () => view)
  } finally {
    isReadingSession = false
  }
}

type BranchView = { compareTo: string; choices: string[]; branches: BranchRow[]; unreleased: number }

// Rows counted against the picked branch; a picked branch since deleted falls back to the base.
async function readBranches($: EngineInterface, root: string, base: string, names: Set<string>, marker: string | null): Promise<BranchView> {
  const picked = await read($, compareTo)
  const exists = picked !== null && names.has(branchRef(picked))
  if (picked !== null && !exists) await update($, compareTo, () => null)
  const ref = exists && picked ? picked : base

  // Release state is always against the base and its marker, whatever the comparison.
  const refs = await gitOut($, root, ['for-each-ref', '--sort=-committerdate', `--format=${branchFormat(ref, marker, base)}`, ...BRANCH_REFS])
  const mergedIntoBase = mergedNames(refs ?? '')
  const since = (await $.clock.now()) - BRANCH_DAYS * 24 * HOUR_MS

  return {
    compareTo: ref,
    choices: branchChoices(refs ?? '', base, ref, since),
    branches: parseBranches(refs ?? '', ref, base, mergedIntoBase, since),
    unreleased: unreleasedCount(refs ?? '', base, mergedIntoBase, since),
  }
}

let isFetching = false

async function fetchOrigin($: EngineInterface): Promise<void> {
  if (isFetching) return
  isFetching = true
  try {
    const root = await repoRoot($, await projectCwd($))
    if (!root) return
    const now = await $.clock.now()
    const last = await readShared<null>($, SHARED_FETCH, root)
    if (last && now - last.at < FETCH_AGAIN_MS) return
    await writeShared($, SHARED_FETCH, root, now, null)
    const run = await $.process
      .run(['git', ...FETCH_ARGS], { cwd: root, timeoutMs: FETCH_TIMEOUT_MS, env: NO_PROMPT_ENV })
      .catch(() => null)
    if (run?.exitCode === 0) await refreshGit($, true)
  } finally {
    isFetching = false
  }
}

async function pickCompare($: EngineInterface, base: string | null, value: string): Promise<void> {
  await update($, compareTo, () => (value === base ? null : value))
  await refreshGit($, true)
}

function moneyText(m: Money): string {
  return `~${usdText(m.usd)}${m.isPartial ? '+' : ''}`
}

async function choosePeriod($: EngineInterface, next: Period): Promise<void> {
  await update($, reposPeriod, () => next)
  await update($, reposOffset, () => 0)
}

async function stepOffset($: EngineInterface, by: number): Promise<void> {
  await update($, reposOffset, n => Math.min(0, n + by))
}

function heatAlt(columns: readonly HeatCell[][]): string {
  const days = columns.flat().filter(c => !c.isFuture)
  const active = days.filter(c => c.tokens > 0).length

  return `Tokens per day, last ${columns.length} weeks: ${active} of ${days.length} days active`
}

function scanText(scan: ScanResult | string | null): string {
  if (scan === null) return 'No scan finished yet.'
  if (typeof scan === 'string') return `Scan failed: ${scan}`
  if (!scan.isOwner) return `Another session is scanning; reloaded its data (${scan.ms} ms).`

  return `Scanned ${scan.files} files, ${(scan.bytes / 1e6).toFixed(1)} MB, ${scan.responses} new responses in ${(scan.ms / 1000).toFixed(1)} s.
${priceNote()}`
}

// Folder -> its repo's top folder; a folder outside a repo is asked again.
const repoRoots = new Map<string, string>()

async function repoRoot($: EngineInterface, cwd: string): Promise<string | null> {
  const known = repoRoots.get(cwd)
  if (known && (await $.fs.exists(`${known}/${GIT_DIR}`).catch(() => false))) return known
  const root = await gitOut($, cwd, ['rev-parse', '--show-toplevel'])
  if (root) repoRoots.set(cwd, root)

  return root || null
}

let isRefreshing = false
let isRefreshAgain = false
let launchCwd: string | null = null

// The session's project folder; null until its transcript exists, so it retries.
async function projectCwd($: EngineInterface): Promise<string> {
  launchCwd ??= await sessionLaunchCwd($, await $.session.id()).catch(() => null)

  return launchCwd ?? $.session.cwd()
}

// When this session last started, stopped or waited: files may have changed since an older reading.
let workedAt = 0
let shownGit = ''

// Reuses the newest reading of this repo from any session until it is too old; `isForced` always reads.
async function refreshGit($: EngineInterface, isForced = false): Promise<void> {
  // A pick during a refresh runs one more, so the rows follow it.
  if (isRefreshing) {
    isRefreshAgain ||= isForced
    return
  }
  isRefreshing = true
  try {
    const root = await repoRoot($, await projectCwd($))
    if (!root) {
      await update($, git, () => null)
      shownGit = ''
      return
    }
    const now = await $.clock.now()
    const sharedKey = `${root} ${(await read($, compareTo)) ?? ''}`
    const shared = isForced ? null : await readShared<GitState>($, SHARED_GIT, sharedKey)
    if (shared && now - shared.at < (isBusy() || workedAt > shared.at ? GIT_WORKING_MS : GIT_IDLE_MS)) {
      const shown = `${sharedKey} ${shared.at}`
      if (shown !== shownGit) await update($, git, () => shared.value)
      shownGit = shown
      return
    }
    const refs = parseRefList((await gitOut($, root, REFS_ARGS)) ?? '')
    const { base } = refs
    const [status, hasChangelog, handoff, files] = await Promise.all([
      gitOut($, root, STATUS_ARGS),
      $.fs.exists(`${root}/${CHANGELOG}`),
      readHandoff($, root),
      readReleaseFiles($, root, base),
    ])
    const [release, branches] = await Promise.all([
      readRelease($, root, refs, files),
      base ? readBranches($, root, base, refs.names, files.get(RELEASE_MARKER) || null) : null,
    ])
    const { branch, unpushed, paths } = parseStatus(status ?? '')
    const others = paths.filter(p => p !== CHANGELOG)

    const state: GitState = {
      key: pathKey(root),
      name: baseName(root),
      base,
      compareTo: branches?.compareTo ?? null,
      choices: branches?.choices ?? [],
      branches: branches?.branches ?? [],
      unreleased: branches?.unreleased ?? 0,
      branch,
      uncommitted: paths.length,
      unpushed,
      isChangelogStale: hasChangelog && others.length > 0 && others.length === paths.length,
      release,
      handoff,
    }
    await update($, git, () => state)
    shownGit = `${sharedKey} ${now}`
    await writeShared($, SHARED_GIT, sharedKey, now, state)
  } finally {
    isRefreshing = false
  }
  if (isRefreshAgain) {
    isRefreshAgain = false
    await refreshGit($, true)
  }
}

function releaseLine(r: Release): string {
  const since = r.version ? ` since v${r.version}` : ''
  if (r.feats === 0 && r.fixes === 0) return `Release: nothing new${since}`
  const counts = [r.feats ? `${r.feats} feat` : null, r.fixes ? `${r.fixes} fix` : null].filter(Boolean).join(', ')

  return `Release: ${counts}${since}${r.nextVersion ? ` → next ${r.nextVersion}` : ''}`
}

type CacheLine = { text: string; color?: string; isDim: boolean }

// The prompt cache lives ttlMs past the last main-thread response; a cold one is written again in full.
function cacheLine(s: SessionFigures | null, now: number): CacheLine | null {
  if (!s?.cacheAt) return null
  const until = s.cacheAt + s.ttlMs
  const left = until - now
  const ttl = s.ttlMs >= TTL_1H_MS ? '1h' : '5m'
  if (left <= 0) return { text: `Cache cold since ${when(new Date(until), now)}`, isDim: true }
  if (left <= s.ttlMs * CACHE_SOON_SHARE) {
    return { text: `Cache ${ttl}: ${Math.ceil(left / 60_000)}m left`, color: ALERT_COLOR, isDim: false }
  }

  return { text: `Cache ${ttl} warm until ${when(new Date(until), now)}`, color: 'success', isDim: false }
}

// Today: the time; earlier: day and month.
function dateText(at: number, now: number): string {
  const d = new Date(at)

  return new Date(now).toDateString() === d.toDateString() ? clock(d) : `${d.getDate()} ${MONTHS[d.getMonth()]}`
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 'es'}`

// Counts branches, not commits; "ahead" is against the picked branch, "unpushed" against each branch's own origin.
function branchSummary(rows: readonly BranchRow[], compareTo: string): string {
  const ahead = rows.filter(b => b.ahead > 0).length
  const unpushed = rows.filter(b => b.unpushed > 0).length

  return [
    ahead ? `${plural(ahead, 'branch')} ahead of ${compareTo}` : null,
    unpushed ? `${unpushed} with unpushed commits` : null,
  ]
    .filter(Boolean)
    .join('  ·  ')
}

// Alert-coloured in front of a row's figures.
function unreleasedTag(b: BranchRow): string | null {
  if (!b.unreleased) return null

  return b.unreleased === UNRELEASED_MERGED ? `${ALERT_DOT} merged, unreleased` : `${ALERT_DOT} unreleased`
}

function branchFigures(b: BranchRow, isCurrent: boolean, now: number): string {
  return [
    isCurrent ? 'current' : null,
    b.ahead ? `${b.ahead} ahead` : null,
    b.behind ? `${b.behind} behind` : null,
    b.unpushed ? `${b.unpushed} unpushed` : null,
    b.isRemoteOnly ? 'remote only' : null,
    dateText(b.at, now),
  ]
    .filter(Boolean)
    .join('  ·  ')
}

const liveRows = atom({ plugin: 'usage-pane', key: 'liveRows' } as const, [], { shape: 'live-rows-1' })
const liveExpanded = atom({ plugin: 'usage-pane', key: 'liveExpanded' } as const, false, { shape: 'live-expanded-1' })

let polling = false
let liveSurface = false
let rowsJson = ''

async function refreshLive($: EngineInterface, home: string): Promise<void> {
  if (polling) return
  polling = true
  try {
    const id = await $.session.id()
    const now = await $.clock.now()
    await publishSession($, home, id, now)
    if (!liveSurface) return
    const [sessions, jobs] = await Promise.all([collectClaude($, home, now), collectCodex($, home, now)])
    const rows = [...sessions, ...jobs]
      .sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.label.localeCompare(b.label) || a.key.localeCompare(b.key))
    const next = JSON.stringify(rows)
    if (next !== rowsJson || (rows.length > 0 && !(await read($, liveRows)).length)) {
      await update($, liveRows, () => rows)
      rowsJson = next
    }
  } finally {
    polling = false
  }
}

function startLive($: EngineInterface): void {
  const home = claudeHome($)
  if (!home) return
  void refreshLive($, home).catch(() => {})
  $.clock.every(POLL_MS, () => refreshLive($, home))
}


export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    liveSurface = e.isInteractive
    startLive($)
    await $.command.register({
      name: COMMAND,
      description: 'Open the usage pane',
    })
    await $.command.register({
      name: COMMAND_SCAN,
      description: 'Scan transcripts now and report what was read',
    })
    const usage = await $.session.usage()
    await update($, limits, () => usage.rateLimits)
    await update($, contextPercent, () => usage.context.percent ?? null)
    setStatus($, usage.rateLimits)
    if (usage.cost) await refreshCost($, usage.cost)
    // /clear starts a new session id, so its transcript is found again.
    tally = emptyTally()
    mainTranscript = null
    void refreshSession($)
    $.clock.every(TICK_MS, () => {
      void update($, tick, () => Math.floor(Date.now() / TICK_MS))
      void refreshSession($)
    })
    void refreshGit($)
    $.clock.every(GIT_CHECK_MS, () => void refreshGit($))
    void fetchOrigin($)
    $.clock.every(FETCH_EVERY_MS, () => void fetchOrigin($))
    void scanNow($)
    $.clock.every(SCAN_EVERY_MS, () => void scanNow($))
    void $.ui.open({ id: PANE, title: TITLE })

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('rateLimits')) {
      await update($, limits, () => e.rateLimits)
      setStatus($, e.rateLimits)
    }
    if (e.changed.includes('context')) await update($, contextPercent, () => e.context.percent ?? null)
    if (e.changed.includes('cost') && e.cost) await refreshCost($, e.cost)
    void refreshGit($)
    void refreshSession($)

    return next(e)
  })

  on('command.run', { command: COMMAND }, async $ => {
    const { isPlaced } = await $.ui.open({ id: PANE, title: TITLE })

    return { text: isPlaced ? 'Usage pane opened.' : 'Usage pane opened, but no surface draws it here.' }
  }).catch(() => ({ text: 'Usage pane failed to open; see claude --debug.' }))

  on('command.run', { command: COMMAND_SCAN }, async $ => {
    await scanNow($)

    return { text: scanText(lastScan) }
  }).catch(() => ({ text: 'Scan failed; see claude --debug.' }))

  on('session.state', async ($, e, next) => {
    setState(e)
    workedAt = await $.clock.now()
    const home = claudeHome($)
    if (home) void refreshLive($, home).catch(() => {})
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    const home = claudeHome($)
    if (home) await removeSession($, home, e.sessionId)
    return next(e)
  })

  on('turn.start', ($, e, next) => {
    if (e.agentId) startAgent(e.agentId, e.turnId)
    return next(e)
  })

  on('turn.complete', ($, e, next) => {
    if (e.agentId) finishAgent(e.agentId, e.turnId)
    return next(e)
  })

  // AI-drafted, unreviewed (2026-12-18)
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // VS Code attaches its render surface after session.start.
    liveSurface = true
    const rows = await read($, liveRows)
    if (!rows.length) return next(e)
    const expanded = await read($, liveExpanded)
    const { Box, Text, Button } = $.ui.resolve(e)
    const requests = rows.filter(row => row.status === INPUT)
    const running = rows.filter(row => row.status === RUNNING || row.status === QUEUED)
    const summary = [requests.length && `${requests.length} need${requests.length === 1 ? 's' : ''} input`, running.length && `${running.length} active`]
      .filter(Boolean).join(' · ') || `${rows.length} open or recent`
    const head = requests[0] ?? running[0]
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <Text bold color={requests.length ? 'yellow' : undefined}>{summary}</Text>
          <Button key="live-details" label={expanded ? 'Hide activity' : 'Show activity'} onPress={() => update($, liveExpanded, open => !open)} />
        </Box>
        {head && !expanded && <Text color={head.status === INPUT ? 'yellow' : undefined}>{head.label}{head.detail ? ` · ${head.detail}` : ''}</Text>}
        {expanded && rows.map(row => (
          <Text key={row.key} color={row.status === INPUT ? 'yellow' : undefined}>
            {STATUS_TEXT[row.status]} · {row.source} · {row.label}{row.detail ? ` · ${row.detail}` : ''}
          </Text>
        ))}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const now = await $.clock.now()
    const list = await read($, limits)
    const ctx = await read($, contextPercent)
    const repo = await read($, git)
    const spend = await read($, cost)
    const model = modelName(await $.session.model())
    await read($, ledgerRev)
    const chosen = await read($, reposPeriod)
    const back = await read($, reposOffset)
    const snap = snapshot()
    const expanded = await read($, reposExpanded)
    await read($, tick)
    const sess = await read($, session)
    const otherList = (await read($, others)).filter(o => o.key !== repo?.key).slice(0, OTHER_REPOS)
    const branchesOpen = await read($, branchesExpanded)
    const summary = repo?.base ? branchSummary(repo.branches, repo.compareTo ?? repo.base) : ''
    const cache = cacheLine(sess, now)
    const today = repo ? repoToday(snap.ledger, repo.key, prices(), now) : null
    const codexSession = repo ? snap.codexLatest[repo.key] : undefined
    const codexModels = codexSession ? modelRows(codexSession.models, prices()) : []
    const codexSessionLine =
      codexSession && codexModels.length > 0
        ? [
            `${CODEX_LABEL}  ${codexModels.map(m => modelName(m.model)).join(', ')}`,
            `${tokensText(codexModels.reduce((n, m) => n + m.tokens, 0))} tokens`,
            moneyText({ usd: codexModels.reduce((n, m) => n + m.usd, 0), isPartial: codexModels.some(m => m.isPartial) }),
            when(new Date(codexSession.at), now),
          ].join('  ·  ')
        : null
    const repos = reposView(snap.ledger, snap.names, snap.tops, prices(), chosen, back, now, expanded ? Infinity : REPO_ROWS)
    const heatWeeks =
      e.surface === 'terminal'
        ? Math.max(0, Math.min(HEAT_WEEKS, Math.floor((e.props.bodyColumns - HEAT_MARGIN) / HEAT_CELL)))
        : HEAT_WEEKS
    const heat = heatmap(snap.ledger, now, heatWeeks)

    const fable = list.find(l => FABLE_PATTERN.test(l.kind))
    const rings: Ring[] = [
      { label: 'Session', limit: list.find(l => l.kind === KIND_SESSION) },
      { label: 'Weekly', limit: list.find(l => l.kind === KIND_WEEKLY) },
      ...(fable ? [{ label: 'Fable', limit: fable }] : []),
    ]
    const pace = weeklyPace(rings[1]?.limit, now)
    const codex = snap.codex
    const codexRings: Ring[] = codex
      ? [
          ...(codex.session ? [codexRing('Session', codex.session, now)] : []),
          ...(codex.weekly ? [codexRing('Weekly', codex.weekly, now)] : []),
        ]
      : []
    const isContextHigh = ctx !== null && ctx >= CONTEXT_WARN_AT
    const workParts = repo
      ? [
          repo.branch ? `branch ${repo.branch}` : null,
          repo.uncommitted ? `${repo.uncommitted} uncommitted` : CLEAN,
          repo.unpushed ? `${repo.unpushed} unpushed` : null,
        ].filter(Boolean)
      : []

    const resetLine = (limit?: RateLimit) =>
      limit?.resetsAt ? `Resets ${when(new Date(limit.resetsAt), now)}` : limit ? 'No reset time' : 'No reading yet'

    const { Box, Text, Button, Select } = $.ui.resolve(e)

    const terminalRings = (rings: Ring[]) => {
      if (e.surface !== 'terminal') return null
      const { Progress } = $.ui.resolve(e)

      return (
        <Box flexDirection="column" alignItems="center" gap={1}>
          {rings.map(ring => (
            <Box flexDirection="column" alignItems="center">
              <Text bold>
                {ring.label} {pctText(ring.limit?.percentUsed)}
              </Text>
              <Progress label={ring.label} value={ring.limit?.percentUsed ?? 0} max={100} />
              <Text dimColor>{ring.note ?? resetLine(ring.limit)}</Text>
            </Box>
          ))}
        </Box>
      )
    }

    const svgRings = (rings: Ring[]) => {
      if (e.surface === 'terminal') return null
      const { Svg } = $.ui.resolve(e)

      return (
        <Box flexDirection="row" justifyContent="center" gap={6} flexWrap="wrap">
          {rings.map(ring => (
            <Box flexDirection="column" alignItems="center" gap={1}>
              <Svg
                source={ringSvg(ring.limit?.percentUsed)}
                alt={`${ring.label} ${pctText(ring.limit?.percentUsed)} used`}
                width={RING_PX}
                height={RING_PX}
              />
              <Box flexDirection="column" alignItems="center">
                <Text bold>
                  {ring.label} {pctText(ring.limit?.percentUsed)}
                </Text>
                <Text dimColor>{ring.note ?? resetLine(ring.limit)}</Text>
              </Box>
            </Box>
          ))}
        </Box>
      )
    }

    const rowGap = e.surface === 'terminal' ? 0 : ROW_GAP

    // Top rows are bold; a workspace's repos and own share sit indented and dim under it.
    // nowrap: a graphical surface otherwise wraps the figures under a long name.
    const figureRow = (key: string, name: string, text: string, isChild: boolean) => (
      <Box
        key={key}
        flexDirection="row"
        flexWrap="nowrap"
        justifyContent="space-between"
        columnGap={2}
        paddingLeft={isChild ? 2 : 0}
      >
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Text wrap="truncate-end" maxLines={1} bold={!isChild} dimColor={isChild}>
            {name}
          </Text>
        </Box>
        <Box flexShrink={0} flexDirection="row" flexWrap="nowrap" columnGap={2}>
          <Text tabular dimColor={isChild}>
            {text}
          </Text>
        </Box>
      </Box>
    )
    // Two lines: the whole name, then the tag and figures indented. Long origin names cut to the same text on one line.
    const branchRow = (b: BranchRow, isCurrent: boolean) => {
      const tag = unreleasedTag(b)

      return (
        <Box key={`branch-${b.name}`} flexDirection="column">
          <Text bold>{b.name}</Text>
          <Box flexDirection="row" flexWrap="wrap" columnGap={2} paddingLeft={2}>
            {tag && <Text color={ALERT_COLOR}>{tag}</Text>}
            <Text tabular dimColor>
              {branchFigures(b, isCurrent, now)}
            </Text>
          </Box>
        </Box>
      )
    }
    const repoLine = (r: RepoRow, key: string, isChild: boolean) =>
      figureRow(key, r.name, `${tokensText(r.tokens)}  ·  ${durationText(r.ms)}  ·  ${moneyText(r)}`, isChild)

    const terminalHeat = () => {
      if (e.surface !== 'terminal' || heat.length === 0) return null

      return (
        <Box flexDirection="column" alignItems="center">
          {[0, 1, 2, 3, 4, 5, 6].map(y => (
            <Text key={`heat-${y}`}>
              {heat.map(col => {
                const c = col[y]
                if (!c || c.isFuture) return '  '

                return c.level === 0 ? (
                  <Text dimColor>{HEAT_GLYPHS[0]}</Text>
                ) : (
                  <Text color={HEAT_TERMINAL_COLOR}>{HEAT_GLYPHS[c.level]}</Text>
                )
              })}
            </Text>
          ))}
        </Box>
      )
    }

    const svgHeat = () => {
      if (e.surface === 'terminal') return null
      const { Svg } = $.ui.resolve(e)

      return <Svg source={heatmapSvg(heat)} alt={heatAlt(heat)} />
    }

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column" alignItems="center" gap={1} borderStyle="round" borderColor={SECTION_BORDER} paddingX={2} paddingY={1}>
          <Text bold dimColor>
            {SECTION_USAGE}
          </Text>
          {codexRings.length > 0 && <Text bold>{CLAUDE_LABEL}</Text>}
          {terminalRings(rings) ?? svgRings(rings)}
          {pace && <Text>{pace}</Text>}
          {codex && codexRings.length > 0 && (
            <Box flexDirection="column" alignItems="center" gap={1}>
              <Text bold>{CODEX_LABEL}</Text>
              {terminalRings(codexRings) ?? svgRings(codexRings)}
              <Text dimColor>As of {when(new Date(codex.at), now)}</Text>
            </Box>
          )}
        </Box>

        <Box
          flexDirection="column"
          alignItems="center"
          gap={rowGap}
          borderStyle="round"
          borderColor={SECTION_BORDER}
          paddingX={2}
          paddingY={1}
        >
          <Text bold dimColor>
            {SECTION_SESSION}
          </Text>
          <Box flexDirection="column" alignItems="center">
            <Text>
              {model}  ·  Context {pctText(ctx)}
            </Text>
            {sess && (
              <Text>
                {tokensText(sess.tokens)} tokens  ·  {durationText(sess.ms)} active
              </Text>
            )}
            {cache && (
              <Text color={cache.color} dimColor={cache.isDim}>
                {cache.text}
              </Text>
            )}
          </Box>
          {spend && (
            <Box flexDirection="column" alignItems="center">
              <Text>
                Cost ~{usdText(spend.usd)}
                {spend.isPartial ? '+' : ''}  ·  <Text color={RATING_COLOR[spend.rating]} bold>{spend.rating}</Text>
              </Text>
              <Text dimColor>API-price estimate  ·  {costBasis(spend)}</Text>
            </Box>
          )}
          {codexSessionLine && (
            // This repo's newest Codex session; Codex runs apart from this chat.
            <Text dimColor>{codexSessionLine}</Text>
          )}
          {isContextHigh && (
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text color="error" bold>
                Context {pctText(ctx)}: compact soon
              </Text>
              <Button key="compact" label="Compact" variant="primary" onPress={() => void $.session.compact()} />
            </Box>
          )}
        </Box>

        {repo && (
          <Box flexDirection="column" gap={1} borderStyle="round" borderColor={SECTION_BORDER} paddingX={2} paddingY={1}>
            <Box flexDirection="column" alignItems="center" gap={rowGap}>
              <Text bold dimColor>
                {SECTION_REPO}
              </Text>
              {repo && (
                <Box flexDirection="column" alignItems="center">
                  <Text bold>{repo.name}</Text>
                  <Text>{workParts.join('  ·  ')}</Text>
                </Box>
              )}
              <Box flexDirection="column" alignItems="center">
                {today && (
                  <Text>
                    Today {tokensText(today.tokens)} tokens  ·  {durationText(today.ms)}  ·  {moneyText(today)}
                  </Text>
                )}
                {today && today.models.length > 1 &&
                  today.models.map(m => (
                    <Text key={`today-${m.model}`} dimColor>
                      {modelName(m.model)}  ·  {tokensText(m.tokens)}  ·  {moneyText(m)}
                    </Text>
                  ))}
                {repo?.isChangelogStale && <Text color={ALERT_COLOR}>{CHANGELOG} not updated</Text>}
                {repo?.release && (
                  // One row: the release state (alert colour while feat/fix commits wait), then whether it was announced.
                  <Box flexDirection="row" flexWrap="wrap" justifyContent="center" columnGap={2}>
                    <Text
                      color={repo.release.feats + repo.release.fixes > 0 ? ALERT_COLOR : undefined}
                      dimColor={repo.release.feats + repo.release.fixes === 0}
                    >
                      {releaseLine(repo.release)}
                    </Text>
                    {repo.release.version && repo.release.isAnnounced !== null && (
                      <Text color={repo.release.isAnnounced ? 'success' : ALERT_COLOR}>
                        {repo.release.isAnnounced ? 'announced' : 'not announced yet'}
                      </Text>
                    )}
                  </Box>
                )}
                {repo?.handoff && (
                  <Text dimColor>
                    Handoff {repo.handoff.date} · {repo.handoff.purpose}
                  </Text>
                )}
                {repo?.handoff?.next && <Text>Next: {repo.handoff.next}</Text>}
              </Box>
            </Box>
            {repo?.base && (repo.branches.length > 0 || repo.choices.length > 1) && (
              // A desktop's native Button hugs its label, so the full-width header is text with the toggle at its end.
              <Box
                flexDirection="column"
                gap={1}
                borderStyle="round"
                borderDimColor // nested in REPO: the default border, fainter than SECTION_BORDER
                paddingX={2}
                paddingY={e.surface === 'terminal' ? 0 : 1}
              >
                <Box flexDirection="column" gap={e.surface === 'terminal' ? 0 : BRANCH_HEADER_GAP}>
                  <Box flexDirection="row" flexWrap="nowrap" alignItems="center" columnGap={2}>
                    <Box flexShrink={0}>
                      <Text bold dimColor>
                        {SECTION_BRANCHES} vs
                      </Text>
                    </Box>
                    {/* Picks what the rows are counted against; nothing is checked out. Grows into the free width. */}
                    <Box flexDirection="column" alignItems="stretch" flexGrow={1} flexShrink={1} minWidth={0}>
                      <Select
                        key={KEY_COMPARE}
                        options={repo.choices.map(value => ({ value }))}
                        value={repo.compareTo ?? repo.base}
                        onSelect={value => void pickCompare($, repo.base, value)}
                      />
                    </Box>
                    <Box flexShrink={0}>
                      <Button
                        key={KEY_BRANCHES}
                        label={branchesOpen ? HIDE : SHOW}
                        plain
                        dimColor
                        onPress={() => void update($, branchesExpanded, v => !v)}
                      />
                    </Box>
                  </Box>
                  {(repo.unreleased > 0 || summary) && (
                    // Shown with the box closed too, whatever the comparison.
                    <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
                      {repo.unreleased > 0 && (
                        <Text color={ALERT_COLOR} bold>
                          {ALERT_DOT} {repo.unreleased} unreleased
                        </Text>
                      )}
                      {summary && <Text dimColor>{summary}</Text>}
                    </Box>
                  )}
                </Box>
                {branchesOpen && (
                  <Box flexDirection="column" gap={e.surface === 'terminal' ? 0 : 1}>
                    {/* Half a cell between rows off-terminal; a full one looked too airy. */}
                    <Box flexDirection="column" gap={rowGap}>
                      {repo.branches.slice(0, BRANCH_ROWS).map(b => branchRow(b, b.name === repo.branch))}
                    </Box>
                    <Box flexDirection="column" alignItems="center">
                      <Text dimColor>
                        {repo.branches.length > BRANCH_ROWS ? `+${repo.branches.length - BRANCH_ROWS} more · ` : ''}
                        Commits in the last {BRANCH_DAYS} days
                      </Text>
                    </Box>
                  </Box>
                )}
              </Box>
            )}
          </Box>
        )}

        {otherList.length > 0 && (
          <Box flexDirection="column" gap={rowGap} borderStyle="round" borderColor={SECTION_BORDER} paddingX={2} paddingY={1}>
            <Box flexDirection="column" alignItems="center">
              <Text bold dimColor>
                {SECTION_OTHER}
              </Text>
            </Box>
            {/* Two lines like the branch rows: the name, then branch and changes; a long branch is never cut. */}
            {otherList.map(o => (
              <Box key={`other-${o.key}`} flexDirection="column">
                <Text bold>{o.name}</Text>
                <Box flexDirection="row" flexWrap="wrap" columnGap={2} paddingLeft={2}>
                  <Text dimColor>{o.branch ?? DETACHED}</Text>
                  {o.changes ? (
                    <Text tabular color={ALERT_COLOR}>
                      {o.changes} change{o.changes === 1 ? '' : 's'}
                    </Text>
                  ) : (
                    <Text dimColor>{CLEAN}</Text>
                  )}
                </Box>
              </Box>
            ))}
          </Box>
        )}

        <Box flexDirection="column" gap={1} borderStyle="round" borderColor={SECTION_BORDER} paddingX={2} paddingY={1}>
          <Box flexDirection="column" alignItems="center">
            <Text bold dimColor>
              {SECTION_ACTIVITY}
            </Text>
          </Box>
          <Box flexDirection="row" justifyContent="center" flexWrap="wrap" gap={1}>
            {PERIODS.map(p => (
              <Button
                key={`repos-${p}`}
                label={PERIOD_LABEL[p]}
                hotkey={PERIOD_HOTKEY[p]}
                variant={p === chosen ? 'primary' : 'secondary'}
                dimColor={p !== chosen}
                onPress={() => void choosePeriod($, p)}
              />
            ))}
          </Box>
          <Box flexDirection="row" justifyContent="center" alignItems="center" gap={1}>
            {chosen !== 'all' && (
              <Button key={KEY_PREV} label="‹" hotkey={HOTKEY_PREV} onPress={() => void stepOffset($, -1)} />
            )}
            <Text bold>{repos.label}</Text>
            {chosen !== 'all' && back < 0 && (
              <Button key={KEY_NEXT} label="›" hotkey={HOTKEY_NEXT} onPress={() => void stepOffset($, 1)} />
            )}
          </Box>
          <Box flexDirection="column" alignItems="center">
            <Text>
              {tokensText(repos.tokens)} tokens  ·  {durationText(repos.ms)}  ·  {moneyText(repos)}
            </Text>
            {repos.models.map(m => (
              <Text key={`model-${m.model}`} dimColor>
                {modelName(m.model)}  ·  {tokensText(m.tokens)}  ·  {moneyText(m)}
              </Text>
            ))}
          </Box>
          {repos.repos.length === 0 ? (
            <Box flexDirection="column" alignItems="center">
              <Text dimColor>{snap.savedAt < 0 ? 'Waiting for the first scan' : 'No activity'}</Text>
            </Box>
          ) : (
            <Box flexDirection="column" gap={e.surface === 'terminal' ? 0 : REPO_GROUP_GAP}>
              {/* A workspace and its repos stay one group. */}
              {repos.repos.map(r => (
                <Box key={`group-${r.repo}`} flexDirection="column">
                  {repoLine(r, `repo-${r.repo}`, false)}
                  {(r.children ?? []).map((c, i) => repoLine(c, `repo-${r.repo}-${i}`, true))}
                </Box>
              ))}
              {(repos.more > 0 || expanded) && (
                <Box flexDirection="row">
                  <Button
                    key={KEY_MORE}
                    label={expanded ? 'Show less' : `+${repos.more} more`}
                    plain
                    dimColor
                    onPress={() => void update($, reposExpanded, v => !v)}
                  />
                </Box>
              )}
            </Box>
          )}
          {terminalHeat() ?? svgHeat()}
          <Box flexDirection="column" alignItems="center">
            <Text dimColor>Tokens per day, last {heat.length} weeks · API-price estimate</Text>
          </Box>
        </Box>
      </Box>
    )
  })
}
