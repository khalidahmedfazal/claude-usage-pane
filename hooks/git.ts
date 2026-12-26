// Reads several git facts from one command's output, so a refresh starts few processes. No $ here.

const HEADER = '## '
const UNBORN = /^No commits yet on /
const DETACHED_HEAD = 'HEAD (no branch)'
const UPSTREAM = /^(.+?)\.\.\.\S+(?: \[(.+)\])?$/
const GONE = 'gone'
const AHEAD = /ahead (\d+)/
const ORIGIN_HEAD = 'refs/remotes/origin/HEAD'
const ORIGIN_REF = 'refs/remotes/origin/'
const LOCAL_REF = 'refs/heads/'
const BASE_FALLBACKS = ['master', 'main']

// Background status must not take index.lock from a session that is committing.
export const STATUS_ARGS = ['--no-optional-locks', 'status', '--porcelain', '--branch', '--ahead-behind']
export const REFS_ARGS = ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(symref)', LOCAL_REF, ORIGIN_REF]
export const FILES_ARGS = ['cat-file', '--batch']

// `unpushed` is null without a live upstream.
export type Status = { branch: string | null; unpushed: number | null; paths: string[] }

export function parseStatus(out: string): Status {
  const lines = out.split(/\r?\n/).filter(Boolean)
  const head = lines.find(line => line.startsWith(HEADER))?.slice(HEADER.length).replace(UNBORN, '') ?? DETACHED_HEAD
  const paths = lines.filter(line => !line.startsWith(HEADER)).map(line => line.slice(3))
  if (head === DETACHED_HEAD) return { branch: null, unpushed: null, paths }
  const [, name, track = ''] = UPSTREAM.exec(head) ?? []

  return { branch: name ?? head, unpushed: !name || track === GONE ? null : Number(AHEAD.exec(track)?.[1] ?? 0), paths }
}

export type Refs = { base: string | null; baseCommit: string; names: Set<string> }

// The base is origin's HEAD branch when it exists locally, else master or main.
export function parseRefList(out: string): Refs {
  const commits = new Map<string, string>()
  let head = ''
  for (const line of out.split(/\r?\n/).filter(Boolean)) {
    const [ref = '', commit = '', symref = ''] = line.split('\t')
    commits.set(ref, commit)
    if (ref === ORIGIN_HEAD) head = symref.replace(ORIGIN_REF, '')
  }
  const base = [head, ...BASE_FALLBACKS].find(name => name && commits.has(LOCAL_REF + name)) ?? null

  return { base, baseCommit: commits.get(LOCAL_REF + base) ?? '', names: new Set(commits.keys()) }
}

export function filesInput(ref: string, paths: readonly string[]): string {
  return paths.map(path => `${ref}:${path}\n`).join('')
}

// `cat-file --batch` answers in order: `<id> blob <bytes>`, the bytes, a newline; or `<asked> missing`.
export function parseFiles(out: string, paths: readonly string[]): Map<string, string> {
  const bytes = new TextEncoder().encode(out)
  const decoder = new TextDecoder()
  const files = new Map<string, string>()
  let at = 0
  for (const path of paths) {
    const end = bytes.indexOf(10, at)
    if (end < 0) break
    const [, type, size] = decoder.decode(bytes.slice(at, end)).split(' ')
    at = end + 1
    if (type !== 'blob') continue
    files.set(path, decoder.decode(bytes.slice(at, at + Number(size))).trim())
    at += Number(size) + 1
  }

  return files
}
