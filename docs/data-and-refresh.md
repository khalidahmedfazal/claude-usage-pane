# Data and refresh

Last verified: 2026-12-26

<!-- AI-drafted, unreviewed (2026-12-26) -->

## Files written

| Path | Holds |
|---|---|
| `~/.claude/usage-pane/ledger-YYYY-MM.json` | Per-day, per-repo tokens and time spans |
| `~/.claude/usage-pane/scan.json` | Scan state: offsets, recent responses, git repo list, names, repo remotes, newest Codex limits, newest Codex session per repo |
| `~/.claude/usage-pane/scan.lock` | Which session is scanning, with a heartbeat |
| `~/.claude/usage-pane/shared-*.json` | Newest git state per repo, other repos, and last `git fetch`, reused by every session |
| `~/.claude/usage-pane/live-agents-<session-id>.json` | A running session's state, see [Live activity](live-activity.md) |

- The mod also keeps session cost history and fetched prices in `$.store`, which survives sessions.
- Read only: Claude transcripts (`~/.claude/projects`) and Codex rollouts (`~/.codex/sessions`; archived `.zst` sessions are skipped).
- Transcripts are only read. No transcript text is stored; the ledger has counts, models, repo paths and times.

## Files read from the repo you work in

| File | Used for |
|---|---|
| `CHANGELOG.md` | Warns when changes leave it untouched |
| `.release-marker` | Last release commit; `feat` / `fix` commits since it give the next version |
| `.release-config.json` | `versionFile`: where the current version lives |
| `.announce-marker` | Whether the current version was announced |
| `~/.claude/handoffs/<YYYY-MM-DD>-<repo-folder>-<purpose>.md` | Newest handoff and its `**Next:**` line |

## Refresh

| What | Every |
|---|---|
| Transcript and Codex rollout scan, Codex limits | 2 min |
| Git state of the launch repo, while the session works | 1 min |
| Git state of the launch repo, when idle | 10 min |
| Other repos | 10 min |
| `git fetch` of the launch repo, once for all sessions | 15 min |
| Clock-driven redraw | 1 min |
| Price list | 24 h (120 s timeout, retry after 1 h on failure) |

A session reuses a reading another session made on the same repo while it is fresh. Picking a branch to compare always reads.

## Git commands per refresh

| Command | Gives |
|---|---|
| `for-each-ref` | Base branch and branch names |
| `status --porcelain --branch` | Branch, changes, commits to push |
| `cat-file --batch` | Release marker, config, version file and announce marker |
| `for-each-ref` with `ahead-behind` | Branch rows and release state |
| `log` | Commit subjects since the release; only when the base or the marker moved |

## Network

- One host: `raw.githubusercontent.com`, for the price list. Declared in `plugin.json` under `network.hosts`.
- `git fetch` talks to the repo's own remote.
