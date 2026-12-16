# How usage-pane works

Last verified: 2026-12-16

ACTIVITY, OTHER REPOS, the REPO figures and the Codex limits come from one scan of Claude Code transcripts and Codex rollouts.

```mermaid
flowchart LR
  T["~/.claude/projects/**/*.jsonl"] --> S[Scanner: new bytes only]
  X["~/.codex/sessions/**/*.jsonl"] --> S
  S --> A{Where does the line go?}
  S -->|newest Codex rate limits| N[(scan.json)] --> U[USAGE Codex rings, status line]
  A -->|git repo| L[(ledger-YYYY-MM.json)]
  A -->|plain folder| C[Sticky child-repo rule] --> L
  L --> V[Pane: tokens, time, cost]
  P[Price table] --> V
```

## Scan

- Runs at session start, then every 2 minutes, or on `/usage-pane-scan`.
- Reads each transcript from its last offset, so a scan after the first reads only new lines.
- One scanner runs at a time, guarded by `scan.lock`. A lock with no heartbeat for 2 minutes is taken over.
- A response seen again in the last 2 days replaces its earlier count instead of adding to it.
- `SCAN_VERSION` is the schema tag. Raising it rescans every transcript. Data from deleted transcripts is lost then.

## Codex rollouts

| Line | Gives |
|---|---|
| `session_meta` | Folder and `git.repository_url` |
| `turn_context` | Folder and model |
| `event_msg` / `token_count` | Tokens of one response, and the plan's rate limits |

- Codex counts cached tokens inside input: input is `input_tokens − cached_input_tokens`, cache read is `cached_input_tokens`.
- A `token_count` repeating the session's running total is the same reading and is skipped.
- Limits are told apart by `window_minutes` (300 = 5-hour, 10080 = weekly), not by their primary/secondary slot.
- A reading is as new as the last Codex turn: the pane says "As of", and a window past its reset reads 0%.
- The format is Codex's own and undocumented; a line that does not parse is skipped.

## Newest Codex session

- The scan keeps, per repo, its newest Codex session: last activity and tokens per model. SESSION shows it.
- A scan saved before 1.2.0 reads its Codex rollouts once more to fill this; ledger totals do not change.

## What a ledger row holds

- Key: day, then repo path (lowercase, forward slashes).
- Tokens per model: input, output, cache read, cache write 5m, cache write 1h.
- Time spans: consecutive responses within 15 minutes join into one span; a longer gap starts a new one.

## Repo attribution

| Launch folder | A line is counted for |
|---|---|
| Inside a git repo | That repo (its top folder) |
| A plain folder, no tool call names a child repo | The folder itself, shown as "not in a repo" |
| A plain folder, a tool call names a child repo | That child repo, and later lines stay with it until another repo is named |
| A git worktree | Its main repo, from `git rev-parse --git-common-dir` |
| A Codex folder git no longer knows (removed worktree) | The known repo whose `origin` matches the session's `repository_url`; else the folder |

- A child is found by scanning tool-call inputs for `<folder>/<name>`. The last name in a line wins.
- A child name containing a space is not found.
- A named child that is not a git repo is ignored.

## ACTIVITY grouping

- A plain folder the ledger has ever recorded becomes one group holding its repos, even for a period where its own share is zero.
- Time per row is that row's own; the total unions spans per day, so parallel sessions count once and rows can sum to more.

## Cost

- Estimate only: tokens × per-model price, each token kind priced apart.
- A model with no price adds nothing and marks the figure partial: a `+` after it, as in `~$5.38+`.
- Prices: built-in table (Claude and GPT), updated from LiteLLM's public list once a day. Kept from it: `anthropic` `claude-*` and `openai` `gpt-*` entries. A fetched price that moved more than 2× from the last good one is dropped as a bad upstream edit.
- Stored prices carry a parser version (`PRICES_VERSION`); a table from an older one is fetched again at once.
- `/usage-pane-scan` ends with the price source and the last download error. It is left out when another session did the scan.
