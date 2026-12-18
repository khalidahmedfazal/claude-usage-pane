# usage-pane

A Claude Code mod: a pane beside the chat with Claude and Codex plan usage, session cost, repo state and token activity.

## Install

In Claude Code:

```
/plugin install usage-pane --marketplace khalidahmedfazal/claude-usage-pane
```

From a shell:

```
claude plugin install usage-pane --marketplace khalidahmedfazal/claude-usage-pane
```

Open it with `/usage-pane`. `/usage-pane-scan` rescans transcripts now.

<!-- AI-drafted, unreviewed (2026-12-18) -->

The live strip above the input shows which Claude sessions need you, how many subagents are running, and the state of Codex jobs launched from Claude. Select **Show activity** for the list.

## Sections

| Section | Shows |
|---|---|
| USAGE | Claude 5-hour and weekly plan limits as rings; Codex's below them when Codex has run; the same figures in the status line |
| SESSION | This session's cost and context use; this repo's newest Codex session |
| REPO | Today's tokens and cost per model, branch, changes, release state and the newest handoff for the launch repo |
| BRANCHES | Local branches, each against a chosen base |
| OTHER REPOS | Git repos worked in over the last days, with their branch and change count |
| ACTIVITY | Claude and Codex tokens, time and estimated cost per repo by day, week, month or year, plus a heatmap |

## How ACTIVITY counts

- Reads `~/.claude/projects/**/*.jsonl` and `~/.codex/sessions/**/*.jsonl` incrementally into `~/.claude/usage-pane/ledger-YYYY-MM.json`.
- Each response goes to the git repo of its working folder.
- A plain folder holding repos shows as one group with its repos and a "not in a repo" share.
- In such a folder, a response moves to the child repo its tool calls name, and stays there until another repo is named.
- A git worktree counts under its main repo. A removed Codex worktree goes to the known repo whose `origin` matches the session's remote.
- Cost is an estimate from LiteLLM's public price list (`raw.githubusercontent.com`), with built-in Claude and GPT prices as the fallback. A model with no price marks the figure partial (`+`).

## Conventions it reads

Optional. Missing files hide the line.

| File | Used for |
|---|---|
| `CHANGELOG.md` | Warns when changes leave it untouched |
| `.release-marker` | Commit of the last release; `feat` / `fix` commits since it give the next version |
| `.release-config.json` | `versionFile`: where the current version lives |
| `.announce-marker` | Whether the current version was announced |
| `~/.claude/handoffs/<YYYY-MM-DD>-<repo-folder>-<purpose>.md` | Newest handoff for the repo and its `**Next:**` line |

Weeks start on Sunday.

## Docs

- [How it works](docs/how-it-works.md)
- [Data and refresh](docs/data-and-refresh.md)
- [Live activity](docs/live-activity.md)

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

MIT
