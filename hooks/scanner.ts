// Reads ~/.claude/projects transcripts incrementally into a per-day ledger.
import type { EngineInterface } from 'claude-code'

import {
  addSpan,
  addTokens,
  baseName,
  childNames,
  dayKey,
  emptyLedger,
  firstCwd,
  LEDGER_VERSION,
  modelTokens,
  parseLine,
  pathKey,
  repoDay,
  utf8Bytes,
} from './ledger.js'
import type { Ledger, Response, Tokens } from './ledger.js'

// A bump rescans every transcript; data from deleted transcripts is lost then.
export const SCAN_VERSION = 3
export const CHUNK_BYTES = 4 * 1024 * 1024
const LOCK_STALE_MS = 2 * 60_000
const SAVE_EVERY_MS = 5_000
const RECENT_DAYS = 2
const SEEN_DAYS = 45
const DAY_MS = 24 * 3_600_000
const JSONL = '.jsonl'
const SUBAGENTS = 'subagents'
const DATA_DIR = 'usage-pane'
const PROJECTS_DIR = 'projects'
const SCAN_FILE = 'scan.json'
const LOCK_FILE = 'scan.lock'
const LEDGER_PREFIX = 'ledger-'
const UNKNOWN_REPO = '(unknown)'
const LAUNCH_READ_BYTES = 256 * 1024
const CLAUDE_HOME = /^(.*[\\/]\.claude)[\\/]/

// Per transcript: bytes consumed, size seen, last cwd, launch cwd, whether a too-long line is being skipped,
// and the workspace repo its tool calls last named.
type FileState = { o: number; s: number; c: string | null; l?: string; skip?: boolean; r?: string }
// A response counted in the last few days: enough to replace it when a later line of it lands.
type Recent = [file: string, day: string, repo: string, model: string, tokens: Tokens]

export type ScanState = {
  version: number
  files: Record<string, FileState>
  recent: Record<string, Recent>
  old: Record<string, string>
  roots: Record<string, string>
  tops: string[]
  names: Record<string, string>
}

export type ScanResult = { isOwner: boolean; files: number; bytes: number; responses: number; ms: number }

function emptyScan(): ScanState {
  return { version: SCAN_VERSION, files: {}, recent: {}, old: {}, roots: {}, tops: [], names: {} }
}

export function claudeHome($: EngineInterface): string | null {
  return CLAUDE_HOME.exec($.plugin.root)?.[1]?.replace(/\\/g, '/') ?? null
}

// A session's main transcript, projects/<slug>/<id>.jsonl, or null until it exists.
export async function sessionTranscript($: EngineInterface, sessionId: string): Promise<string | null> {
  const home = claudeHome($)
  if (!home) return null
  const root = `${home}/${PROJECTS_DIR}`
  const slugs = (await $.fs.list(root).catch(() => [])).filter(e => e.kind === 'dir')
  for (const slug of slugs) {
    const path = `${root}/${slug.name}/${sessionId}${JSONL}`
    if (await $.fs.exists(path)) return path
  }

  return null
}

// The folder a session was started in, from its transcript; $.session.cwd() follows the shell's `cd`.
export async function sessionLaunchCwd($: EngineInterface, sessionId: string): Promise<string | null> {
  const path = await sessionTranscript($, sessionId)
  if (!path) return null
  const head = await $.fs.read(path, { offset: 0, length: LAUNCH_READ_BYTES }).catch(() => '')

  return firstCwd(head)
}

async function readJson<T>($: EngineInterface, path: string): Promise<T | null> {
  try {
    return JSON.parse(await $.fs.read(path)) as T
  } catch {
    return null
  }
}

// What every session reads: the ledger and repo names, reloaded when the owner saves.
// tops: keys of git repos; any other key is a plain folder.
export type Snapshot = { ledger: Ledger; names: Record<string, string>; tops: string[]; savedAt: number }

let scan: ScanState | null = null
let ledger: Ledger = emptyLedger()
let loadedAt = -1
const dirtyMonths = new Set<string>()

export function snapshot(): Snapshot {
  return { ledger, names: scan?.names ?? {}, tops: scan?.tops ?? [], savedAt: loadedAt }
}

async function loadAll($: EngineInterface, dir: string): Promise<void> {
  const saved = await readJson<ScanState>($, `${dir}/${SCAN_FILE}`)
  scan = saved?.version === SCAN_VERSION ? saved : emptyScan()
  ledger = emptyLedger()
  if (saved?.version !== SCAN_VERSION) return

  const entries = await $.fs.list(dir).catch(() => [])
  for (const entry of entries) {
    if (entry.kind !== 'file' || !entry.name.startsWith(LEDGER_PREFIX)) continue
    const month = await readJson<Ledger>($, `${dir}/${entry.name}`)
    if (month?.version === LEDGER_VERSION) Object.assign(ledger.days, month.days)
  }
}

// Reloads from disk when another session saved since the last load.
export async function refreshSnapshot($: EngineInterface): Promise<boolean> {
  const home = claudeHome($)
  if (!home) return false
  const dir = `${home}/${DATA_DIR}`
  const stat = await $.fs.stat(`${dir}/${SCAN_FILE}`).catch(() => null)
  const mtime = stat?.mtimeMs ?? 0
  if (scan && mtime <= loadedAt) return false
  await loadAll($, dir)
  loadedAt = mtime

  return true
}

async function save($: EngineInterface, dir: string): Promise<void> {
  if (!scan) return
  for (const month of dirtyMonths) {
    const days = Object.fromEntries(Object.entries(ledger.days).filter(([day]) => day.startsWith(month)))
    await $.fs.write(`${dir}/${LEDGER_PREFIX}${month}.json`, JSON.stringify({ version: LEDGER_VERSION, days }))
  }
  dirtyMonths.clear()
  await $.fs.write(`${dir}/${SCAN_FILE}`, JSON.stringify(scan))
  const stat = await $.fs.stat(`${dir}/${SCAN_FILE}`).catch(() => null)
  loadedAt = stat?.mtimeMs ?? Date.now()
}

type Lock = { owner: string; beat: number }

async function takeLock($: EngineInterface, dir: string, owner: string, now: number): Promise<boolean> {
  const lock = await readJson<Lock>($, `${dir}/${LOCK_FILE}`)
  if (lock && lock.owner && lock.owner !== owner && now - lock.beat < LOCK_STALE_MS) return false
  await $.fs.write(`${dir}/${LOCK_FILE}`, JSON.stringify({ owner, beat: now }))
  const check = await readJson<Lock>($, `${dir}/${LOCK_FILE}`)

  return check?.owner === owner
}

async function beat($: EngineInterface, dir: string, owner: string): Promise<void> {
  await $.fs.write(`${dir}/${LOCK_FILE}`, JSON.stringify({ owner, beat: Date.now() }))
}

async function dropLock($: EngineInterface, dir: string): Promise<void> {
  await $.fs.write(`${dir}/${LOCK_FILE}`, JSON.stringify({ owner: '', beat: 0 }))
}

type Transcript = { key: string; path: string; size: number }

// Main transcripts plus <session>/subagents/*.jsonl, keyed relative to projects/.
async function listTranscripts($: EngineInterface, root: string): Promise<Transcript[]> {
  const out: Transcript[] = []
  const slugs = (await $.fs.list(root).catch(() => [])).filter(e => e.kind === 'dir')
  for (const slug of slugs) {
    const entries = await $.fs.list(`${root}/${slug.name}`).catch(() => [])
    for (const entry of entries) {
      if (entry.kind === 'file' && entry.name.endsWith(JSONL)) {
        out.push({ key: `${slug.name}/${entry.name}`, path: `${root}/${slug.name}/${entry.name}`, size: entry.size })
      } else if (entry.kind === 'dir') {
        const sub = `${slug.name}/${entry.name}/${SUBAGENTS}`
        const agents = await $.fs.list(`${root}/${sub}`).catch(() => [])
        for (const agent of agents) {
          if (agent.kind === 'file' && agent.name.endsWith(JSONL)) {
            out.push({ key: `${sub}/${agent.name}`, path: `${root}/${sub}/${agent.name}`, size: agent.size })
          }
        }
      }
    }
  }

  return out
}

async function gitTop($: EngineInterface, cwd: string): Promise<string | null> {
  const run = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd, timeoutMs: 5_000 }).catch(() => null)

  return run && run.exitCode === 0 ? run.stdout.trim() || null : null
}

function isUnder(key: string, folder: string): boolean {
  return key === folder || key.startsWith(`${folder}/`)
}

// cwd -> git toplevel key, or '' when not in a repo. Known toplevels match by prefix before git runs.
async function gitRepo($: EngineInterface, state: ScanState, cwd: string): Promise<string> {
  const key = pathKey(cwd)
  const cached = state.roots[key]
  if (cached !== undefined) return cached

  const known = state.tops.filter(top => isUnder(key, top)).sort((a, b) => b.length - a.length)[0]
  const top = known ? null : await gitTop($, cwd)
  const repo = known ?? (top ? pathKey(top) : '')
  if (top) {
    if (!state.tops.includes(repo)) state.tops.push(repo)
    state.names[repo] ??= baseName(top)
  }
  state.roots[key] = repo

  return repo
}

// Repo for a line: its git repo; outside git, the session's launch folder when the cwd is under it.
// In a plain folder, a repo under it that a tool call names takes the line, and the lines after it until another is named.
async function repoOf(
  $: EngineInterface,
  state: ScanState,
  file: FileState,
  cwd: string | null,
  inputs: readonly string[],
): Promise<string> {
  if (!cwd) return UNKNOWN_REPO
  const git = await gitRepo($, state, cwd)
  if (git) return git

  const key = pathKey(cwd)
  const launch = file.l ?? null
  const folder = launch && isUnder(key, pathKey(launch)) ? launch : cwd
  const repo = pathKey(folder)
  state.names[repo] ??= baseName(folder)

  for (const name of childNames(repo, inputs)) {
    const child = await gitRepo($, state, `${folder}/${name}`)
    if (child && child !== repo && isUnder(child, repo)) {
      file.r = child
      break
    }
  }

  return file.r && isUnder(file.r, repo) && file.r !== repo ? file.r : repo
}

function monthOf(day: string): string {
  return day.slice(0, 7)
}

function count(state: ScanState, file: string, day: string, repo: string, r: Response): boolean {
  const prior = state.recent[r.id]
  if (prior && prior[0] !== file) return false
  if (!prior && state.old[r.id]) return false

  if (prior) {
    const [, pDay, pRepo, pModel, pTokens] = prior
    addTokens(modelTokens(repoDay(ledger, pDay, pRepo), pModel), pTokens, -1)
    dirtyMonths.add(monthOf(pDay))
  }
  addTokens(modelTokens(repoDay(ledger, day, repo), r.model), r.tokens)
  dirtyMonths.add(monthOf(day))
  state.recent[r.id] = [file, day, repo, r.model, r.tokens]

  return !prior
}

// Moves settled responses to the id-only map and forgets ids past the window.
function prune(state: ScanState, now: number): void {
  const recentFrom = dayKey(now - RECENT_DAYS * DAY_MS)
  const seenFrom = dayKey(now - SEEN_DAYS * DAY_MS)
  for (const [id, entry] of Object.entries(state.recent)) {
    if (entry[1] < recentFrom) {
      state.old[id] = entry[1]
      delete state.recent[id]
    }
  }
  for (const [id, day] of Object.entries(state.old)) if (day < seenFrom) delete state.old[id]
}

// Consumes whole lines from one transcript; returns bytes read and new responses.
async function scanFile(
  $: EngineInterface,
  state: ScanState,
  t: Transcript,
  onChunk: () => Promise<void>,
): Promise<{ bytes: number; responses: number }> {
  const fs = (state.files[t.key] ??= { o: 0, s: 0, c: null })
  if (t.size < fs.o) {
    fs.o = 0
    fs.skip = false
  }
  let bytes = 0
  let responses = 0

  while (fs.o < t.size) {
    const text = await $.fs.read(t.path, { offset: fs.o, length: CHUNK_BYTES })
    const end = text.lastIndexOf('\n')
    if (end < 0) {
      // A line longer than a chunk: skip it, unless the file simply ends mid-line.
      if (fs.o + CHUNK_BYTES > t.size) break
      fs.o += CHUNK_BYTES
      bytes += CHUNK_BYTES
      fs.skip = true
      await onChunk()
      continue
    }

    const whole = text.slice(0, end + 1)
    const lines = whole.split('\n')
    if (fs.skip) {
      lines.shift()
      fs.skip = false
    }
    for (const line of lines) {
      const ev = parseLine(line)
      if (!ev) continue
      if (ev.cwd) {
        fs.c = ev.cwd
        fs.l ??= ev.cwd
      }
      const repo = await repoOf($, state, fs, ev.cwd ?? fs.c, ev.inputs)
      const day = dayKey(ev.ts)
      const entry = repoDay(ledger, day, repo)
      entry.spans = addSpan(entry.spans, ev.ts)
      dirtyMonths.add(monthOf(day))
      if (ev.response && count(state, t.key, day, repo, ev.response)) responses++
    }
    const advance = utf8Bytes(whole)
    fs.o += advance
    bytes += advance
    await onChunk()
  }
  fs.s = t.size

  return { bytes, responses }
}

let isScanning = false

// One pass over every transcript that grew. Only the lock owner scans; others reload.
export async function runScan($: EngineInterface, owner: string): Promise<ScanResult | null> {
  if (isScanning) return null
  const home = claudeHome($)
  if (!home) return null
  isScanning = true
  const started = Date.now()
  const dir = `${home}/${DATA_DIR}`
  try {
    if (!(await takeLock($, dir, owner, started))) {
      await refreshSnapshot($)
      return { isOwner: false, files: 0, bytes: 0, responses: 0, ms: Date.now() - started }
    }
    await refreshSnapshot($)
    const state = scan ?? (scan = emptyScan())

    const transcripts = await listTranscripts($, `${home}/${PROJECTS_DIR}`)
    let files = 0
    let bytes = 0
    let responses = 0
    let lastSave = Date.now()
    let lastBeat = Date.now()
    const onChunk = async () => {
      if (Date.now() - lastBeat > LOCK_STALE_MS / 4) {
        await beat($, dir, owner)
        lastBeat = Date.now()
      }
    }

    for (const t of transcripts) {
      const fs = state.files[t.key]
      if (fs && fs.s === t.size && fs.o >= t.size) continue
      const done = await scanFile($, state, t, onChunk)
      files++
      bytes += done.bytes
      responses += done.responses
      if (Date.now() - lastSave > SAVE_EVERY_MS) {
        prune(state, Date.now())
        await save($, dir)
        lastSave = Date.now()
      }
    }
    if (files > 0) {
      prune(state, Date.now())
      await save($, dir)
    }
    await dropLock($, dir)

    return { isOwner: true, files, bytes, responses, ms: Date.now() - started }
  } finally {
    isScanning = false
  }
}
