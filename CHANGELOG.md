# Changelog

## 2026-12-07 — 1.1.0

- USAGE: Codex 5-hour and weekly limits as a second ring row, with the time of the reading.
- Status line adds Codex figures: `Codex 5h 3% · Week 2%`.
- ACTIVITY counts Codex sessions per repo; OpenAI `gpt-*` prices come from LiteLLM.
- A git worktree counts under its main repo; a removed Codex worktree goes to the repo its remote names.

## 2026-12-02 — 1.0.0

- First public release.
- USAGE, SESSION, REPO, OTHER REPOS, BRANCHES and ACTIVITY sections.
- ACTIVITY: per-repo tokens, time and estimated cost by day, week, month or year, plus a heatmap.
- A plain folder holding repos shows as one group; its lines move to the child repo its tool calls name and stay there.
- Unreleased branches flagged against a chosen base.
- `/usage-pane` opens the pane; `/usage-pane-scan` rescans transcripts.
