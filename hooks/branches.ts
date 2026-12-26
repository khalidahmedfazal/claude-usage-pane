// Local and origin branches compared against one branch: the base by default, or any branch picked. No $ here.

import type { BranchRow, Unreleased } from '../types'

const AHEAD_TRACK = /ahead (\d+)/

// Commits not in the last release: already in the base (waiting for a release), or not merged yet.
export const UNRELEASED_MERGED: Unreleased = 'merged'
export const UNRELEASED_UNMERGED: Unreleased = 'unmerged'
// Amber, not the theme's `warning`: VS Code draws that like plain text.
export const ALERT_COLOR = '#D97706'

// One line per branch: name, commit time, `ahead behind` vs the compared branch, upstream track,
// and with a release marker `ahead behind` vs that commit and vs the base.
export function branchFormat(compareTo: string, marker: string | null, base: string): string {
  const release = marker ? `%09%(ahead-behind:${marker})%09%(ahead-behind:${base})` : ''

  return `%(refname:short)%09%(committerdate:unix)%09%(ahead-behind:${compareTo})%09%(upstream:track,nobracket)${release}`
}

// Branches with no commit since `since` are left out: old squash-merged branches stay "ahead" forever.
export const BRANCH_DAYS = 30
export const BRANCH_ROWS = 8

// Read both; an origin branch shows only when no local branch has its name.
export const BRANCH_REFS = ['refs/heads', 'refs/remotes/origin']
const REMOTE = 'origin'
const REMOTE_PREFIX = `${REMOTE}/`
const REMOTE_HEAD = `${REMOTE}/HEAD`

type RefLine = {
  name: string
  at: number
  ahead: number
  behind: number
  unpushed: number
  isRemoteOnly: boolean
  // Commits past the release marker; null without a marker.
  aheadOfRelease: number | null
}

function firstNumber(pair: string): number {
  return Number(pair.split(' ')[0]) || 0
}

function parseRefs(out: string): RefLine[] {
  const lines = out
    .split('\n')
    .map(line => {
      const [name = '', unix = '0', aheadBehind = '', track = '', release] = line.split('\t')
      const [, behind = '0'] = aheadBehind.split(' ')

      return {
        name,
        at: Number(unix) * 1000,
        ahead: firstNumber(aheadBehind),
        behind: Number(behind) || 0,
        unpushed: Number(AHEAD_TRACK.exec(track)?.[1] ?? 0),
        aheadOfRelease: release === undefined ? null : firstNumber(release),
      }
    })
    // `origin` is origin/HEAD's short name.
    .filter(r => r.name && r.name !== REMOTE && r.name !== REMOTE_HEAD)
  const locals = new Set(lines.filter(r => !r.name.startsWith(REMOTE_PREFIX)).map(r => r.name))

  return lines
    .map(r => ({ ...r, isRemoteOnly: r.name.startsWith(REMOTE_PREFIX) }))
    .filter(r => !r.isRemoteOnly || !locals.has(r.name.slice(REMOTE_PREFIX.length)))
}

// Branches with no commit of their own past the base; empty without a release marker, when nothing asks.
export function mergedNames(out: string): string[] {
  return out
    .split('\n')
    .map(line => line.split('\t'))
    .filter(columns => columns[5] !== undefined && firstNumber(columns[5]) === 0)
    .map(columns => columns[0] ?? '')
}

// The full ref of a branch name as the rows show it.
export function branchRef(name: string): string {
  return name.startsWith(REMOTE_PREFIX) ? `refs/remotes/${name}` : `refs/heads/${name}`
}

// Recent branches, each tagged; the base's own unreleased work is the release line's, not a tag.
function tagged(out: string, base: string, mergedIntoBase: readonly string[], since: number): BranchRow[] {
  const merged = new Set(mergedIntoBase)

  return parseRefs(out)
    .filter(r => r.at >= since)
    .map(({ aheadOfRelease, ...r }) => ({
      ...r,
      unreleased:
        r.name === base || !aheadOfRelease ? null : merged.has(r.name) ? UNRELEASED_MERGED : UNRELEASED_UNMERGED,
    }))
}

// Newest commit first. Against the base: only branches ahead, unpushed or unreleased.
// Against another branch: every branch with a recent commit, the base included.
export function parseBranches(
  out: string,
  compareTo: string,
  base: string,
  mergedIntoBase: readonly string[],
  since: number,
): BranchRow[] {
  const isBase = compareTo === base

  return tagged(out, base, mergedIntoBase, since)
    .filter(r => r.name !== compareTo)
    .filter(r => !isBase || r.ahead > 0 || r.unpushed > 0 || r.unreleased !== null)
    .sort((a, b) => b.at - a.at)
}

// Recent branches with commits not in the last release, whatever the comparison.
export function unreleasedCount(out: string, base: string, mergedIntoBase: readonly string[], since: number): number {
  return tagged(out, base, mergedIntoBase, since).filter(r => r.unreleased !== null).length
}

// Dropdown options: the base first, then branches with a recent commit, newest first; the picked one kept.
export function branchChoices(out: string, base: string, picked: string, since: number): string[] {
  const rest = parseRefs(out)
    .filter(r => r.name !== base && (r.at >= since || r.name === picked))
    .sort((a, b) => b.at - a.at)
    .map(r => r.name)

  return [base, ...rest]
}
