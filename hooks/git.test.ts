import { expect, test } from 'claude-code/testing'

import { mergedNames } from './branches.js'
import { filesInput, parseFiles, parseRefList, parseStatus } from './git.js'

test('status: branch, commits to push and paths come from one output', () => {
  expect(parseStatus('## master...origin/master [ahead 6, behind 2]\n M CHANGELOG.md\n?? new.ts\n')).toEqual({
    branch: 'master',
    unpushed: 6,
    paths: ['CHANGELOG.md', 'new.ts'],
  })
  expect(parseStatus('## fix/a.b...origin/fix/a.b')).toEqual({ branch: 'fix/a.b', unpushed: 0, paths: [] })
  expect(parseStatus('## fix/a...origin/fix/a [behind 3]').unpushed).toBe(0)
  // No upstream, or one deleted on origin: nothing to compare with.
  expect(parseStatus('## feature/local')).toEqual({ branch: 'feature/local', unpushed: null, paths: [] })
  expect(parseStatus('## fix/a...origin/fix/a [gone]')).toEqual({ branch: 'fix/a', unpushed: null, paths: [] })
  expect(parseStatus('## HEAD (no branch)\r\n M a.ts')).toEqual({ branch: null, unpushed: null, paths: ['a.ts'] })
  expect(parseStatus('## No commits yet on main').branch).toBe('main')
  expect(parseStatus('')).toEqual({ branch: null, unpushed: null, paths: [] })
})

test("refs: origin's HEAD branch is the base when it exists locally, else master or main", () => {
  const locals = 'refs/heads/develop\tc1\t\nrefs/heads/main\tc2\t\n'
  const refs = parseRefList(`${locals}refs/remotes/origin/HEAD\tc1\trefs/remotes/origin/develop\n`)
  expect(refs.base).toBe('develop')
  expect(refs.baseCommit).toBe('c1')
  expect(refs.names.has('refs/heads/main')).toBe(true)
  expect(parseRefList(`${locals}refs/remotes/origin/HEAD\tc9\trefs/remotes/origin/trunk\n`).base).toBe('main')
  expect(parseRefList('refs/heads/topic\tc1\t')).toMatchObject({ base: null, baseCommit: '' })
})

test('files: sizes count bytes, a missing file is skipped', () => {
  const paths = ['.release-marker', 'gone.json', 'notes.md', 'last']
  expect(filesInput('master', paths.slice(0, 2))).toBe('master:.release-marker\nmaster:gone.json\n')
  const out = 'id1 blob 7\nabc123\n\nmaster:gone.json missing\nid2 blob 11\nعربي\nx\n\nid3 blob 1\nz\n'
  expect([...parseFiles(out, paths)]).toEqual([['.release-marker', 'abc123'], ['notes.md', 'عربي\nx'], ['last', 'z']])
  expect(parseFiles('', paths).size).toBe(0)
})

test('merged: a branch with no commit past the base', () => {
  expect(mergedNames('master\t1\t0 0\t\t2 0\t0 0\nfix/a\t1\t1 0\t\t3 0\t1 0\nfix/b\t1\t0 4\t\t1 0\t0 4')).toEqual(['master', 'fix/b'])
  expect(mergedNames('master\t1\t0 0\t')).toEqual([])
})
