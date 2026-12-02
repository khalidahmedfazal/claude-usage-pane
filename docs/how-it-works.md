# How usage-pane works

Last verified: 2026-12-02

ACTIVITY, OTHER REPOS and the REPO figures come from one scan of Claude Code transcripts.

```mermaid
flowchart LR
  T["~/.claude/projects/**/*.jsonl"] --> S[Scanner: new bytes only]
  S --> A{Where does the line go?}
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

- A child is found by scanning tool-call inputs for `<folder>/<name>`. The last name in a line wins.
- A child name containing a space is not found.
- A named child that is not a git repo is ignored.

## ACTIVITY grouping

- A plain folder the ledger has ever recorded becomes one group holding its repos, even for a period where its own share is zero.
- Time per row is that row's own; the total unions spans per day, so parallel sessions count once and rows can sum to more.

## Cost

- Estimate only: tokens × per-model price, each token kind priced apart.
- A model with no price adds nothing and marks the figure partial: a `+` after it, as in `~$5.38+`.
- Prices: built-in table, replaced by LiteLLM's public list once a day. A fetched price that moved more than 2× from the last good one is dropped as a bad upstream edit.
