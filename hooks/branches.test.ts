import { expect, test } from 'claude-code/testing'

import { branchChoices, branchRef, parseBranches, unreleasedCount, UNRELEASED_MERGED, UNRELEASED_UNMERGED } from './branches.js'

const BASE = 'master'

// Fifth column: `ahead behind` vs the release marker commit.
const WITH_MARKER = [
  'master\t300\t0 0\t\t2 0',
  'feature/old-merged\t100\t0 40\t\t0 36',
  'feature/lab\t200\t14 44\t\t14 40',
  'fix/pushed-later\t250\t0 3\tahead 1, behind 2\t0 1',
  'fix/just-merged\t280\t0 1\tgone\t1 0',
].join('\n')
const MERGED = ['master', 'feature/old-merged', 'fix/pushed-later', 'fix/just-merged']

test('against the base: ahead, unpushed and unreleased branches, newest first', () => {
  const rows = parseBranches(WITH_MARKER, BASE, BASE, MERGED, 0)

  expect(rows.map(r => r.name)).toEqual(['fix/just-merged', 'fix/pushed-later', 'feature/lab'])
  expect(rows[1]).toEqual({
    name: 'fix/pushed-later',
    at: 250_000,
    ahead: 0,
    behind: 3,
    unpushed: 1,
    isRemoteOnly: false,
    unreleased: null,
  })
  expect(rows[0]?.unreleased).toBe(UNRELEASED_MERGED)
  expect(rows[2]?.unreleased).toBe(UNRELEASED_UNMERGED)
  expect(rows[2]?.ahead).toBe(14)
  expect(rows[2]?.behind).toBe(44)
  expect(parseBranches(WITH_MARKER, BASE, BASE, MERGED, 260_000).map(r => r.name)).toEqual(['fix/just-merged'])
})

test('unreleased: counted whatever the comparison, never the base itself, none without a marker', () => {
  expect(unreleasedCount(WITH_MARKER, BASE, MERGED, 0)).toBe(2)
  expect(unreleasedCount(WITH_MARKER, BASE, MERGED, 260_000)).toBe(1)

  // Against another branch the tags stay; the base is a row but carries no tag.
  const rows = parseBranches(WITH_MARKER, 'feature/lab', BASE, MERGED, 0)
  expect(rows.find(r => r.name === 'fix/just-merged')?.unreleased).toBe(UNRELEASED_MERGED)
  expect(rows.find(r => r.name === BASE)?.unreleased).toBeNull()

  const noMarker = WITH_MARKER.split('\n')
    .map(l => l.split('\t').slice(0, 4).join('\t'))
    .join('\n')
  expect(unreleasedCount(noMarker, BASE, MERGED, 0)).toBe(0)
  expect(parseBranches(noMarker, BASE, BASE, MERGED, 0).map(r => r.name)).toEqual(['fix/pushed-later', 'feature/lab'])
})

test('against another branch: every recent branch, the base included', () => {
  const out = ['master\t300\t9 0\t', 'feature/old\t100\t0 40\t', 'feature/lab\t200\t0 0\t', 'fix/other\t250\t2 14\t'].join(
    '\n',
  )
  const rows = parseBranches(out, 'feature/lab', BASE, [], 150_000)

  expect(rows.map(r => r.name)).toEqual(['master', 'fix/other'])
  expect(rows[0]).toEqual({
    name: 'master',
    at: 300_000,
    ahead: 9,
    behind: 0,
    unpushed: 0,
    isRemoteOnly: false,
    unreleased: null,
  })
  expect(rows[1]?.behind).toBe(14)
})

test('choices: the base first, then recent branches newest first, the picked one kept', () => {
  const out = ['feature/old\t100\t\t', 'master\t300\t\t', 'feature/lab\t200\t\t', 'fix/new\t250\t\t'].join('\n')

  expect(branchChoices(out, BASE, BASE, 150_000)).toEqual(['master', 'fix/new', 'feature/lab'])
  expect(branchChoices(out, BASE, 'feature/old', 150_000)).toEqual(['master', 'fix/new', 'feature/lab', 'feature/old'])
})

test('origin branches: shown when not local, hidden when a local branch has the name, origin/HEAD dropped', () => {
  const out = [
    'master\t300\t0 0\t',
    'feature/lab\t200\t14 44\t',
    'origin\t300\t0 0\t',
    'origin/master\t300\t0 0\t',
    'origin/feature/lab\t190\t12 44\t',
    'origin/feature/teammate\t250\t3 5\t',
  ].join('\n')
  const rows = parseBranches(out, BASE, BASE, [], 0)

  expect(rows.map(r => r.name)).toEqual(['origin/feature/teammate', 'feature/lab'])
  expect(rows[0]).toEqual({
    name: 'origin/feature/teammate',
    at: 250_000,
    ahead: 3,
    behind: 5,
    unpushed: 0,
    isRemoteOnly: true,
    unreleased: null,
  })
  expect(rows[1]?.isRemoteOnly).toBe(false)
  expect(branchChoices(out, BASE, BASE, 0)).toEqual(['master', 'origin/feature/teammate', 'feature/lab'])
  expect(branchRef('origin/feature/teammate')).toBe('refs/remotes/origin/feature/teammate')
  expect(branchRef('feature/lab')).toBe('refs/heads/feature/lab')
})
