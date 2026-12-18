export type RateLimit = { kind: string; percentUsed: number; resetsAt?: string }

export type Release = {
  feats: number
  fixes: number
  version: string | null
  nextVersion: string | null
  isAnnounced: boolean | null
}

export type Handoff = { date: string; purpose: string; next: string | null }

// Commits not in the last release: already merged into the base, or not merged yet.
export type Unreleased = 'merged' | 'unmerged'

// A branch against the compared branch: commits ahead and behind, commits not pushed, release state.
export type BranchRow = {
  name: string
  at: number
  ahead: number
  behind: number
  unpushed: number
  // Null when released, or without a release marker.
  unreleased: Unreleased | null
  // Only on origin: nobody here has checked it out.
  isRemoteOnly: boolean
}

export type GitState = {
  // Ledger key of the repo (pathKey of its toplevel).
  key: string
  name: string
  branch: string | null
  uncommitted: number
  unpushed: number | null
  isChangelogStale: boolean
  release: Release | null
  handoff: Handoff | null
  // The branch others are measured against (origin's HEAD, else master/main); null when none.
  base: string | null
  // The branch the rows are counted against: base unless another was picked.
  compareTo: string | null
  // Dropdown options: base first, then recent branches.
  choices: string[]
  branches: BranchRow[]
  // Recent branches with commits not in the last release, whatever the comparison.
  unreleased: number
}

// A repo worked in lately, other than the launch repo.
export type OtherRepo = { key: string; name: string; branch: string | null; changes: number }

// This session, main thread and subagents: tokens, active time, prompt-cache clock.
export type SessionFigures = {
  tokens: number
  ms: number
  // Last main-thread response; the cache lives ttlMs past it.
  cacheAt: number | null
  ttlMs: number
}

export type CostRating = 'Low' | 'Typical' | 'High'

export type CostView = {
  usd: number
  isPartial: boolean
  rating: CostRating
  // Median of earlier sessions; null while fixed bands apply.
  median: number | null
  sessions: number
}

// The ACTIVITY period; hooks/ledger.ts names it Period.
export type ReposPeriod = 'day' | 'week' | 'month' | 'year' | 'all'

export type LiveRow = {
  key: string
  source: 'Claude' | 'Codex'
  label: string
  status: 'input' | 'running' | 'queued' | 'idle' | 'done' | 'failed' | 'stopped'
  detail: string
}

declare module 'claude-code' {
  interface PluginState {
    'usage-pane': {
      liveRows: Shaped<LiveRow[]>
      liveExpanded: Shaped<boolean>
      limits: Shaped<RateLimit[]>
      contextPercent: Shaped<number | null>
      git: Shaped<GitState | null>
      cost: Shaped<CostView | null>
      reposPeriod: Shaped<ReposPeriod>
      // 0 = the period holding today, -1 the one before.
      reposOffset: Shaped<number>
      // True shows every repo row, not just the top few.
      reposExpanded: Shaped<boolean>
      // Bumped after each scan so the pane redraws from the new ledger.
      ledgerRev: Shaped<number>
      session: Shaped<SessionFigures | null>
      others: Shaped<OtherRepo[]>
      // True shows the branch rows under the REPO box's Branches line.
      branchesExpanded: Shaped<boolean>
      // The branch picked to compare against; null = the base branch.
      compareTo: Shaped<string | null>
      // The current minute, so the cache line flips to cold without other writes.
      tick: Shaped<number>
    }
  }
}
