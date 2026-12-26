# Changelog

## 2026-12-26 — 1.3.1

<!-- AI-drafted, unreviewed (2026-12-26) -->

Starts far fewer background processes.

- Fixed: the activity strip no longer runs `claude agents` every 5 seconds. Each session writes its own state and the strip reads those files. Sessions without the mod no longer show.
- Fixed: Codex jobs left behind as running no longer start a process check every 5 seconds. A job silent for 5 minutes is checked once; one older than a day is ignored.
- Fixed: a git refresh runs about 5 git commands instead of 14.
- Fixed: the changelog warning could misread the first changed file.
- Fixed: git state is read at most once a minute while a session works and every 10 minutes when idle, and sessions on the same repo share it. Other repos refresh every 10 minutes, and `git fetch` runs once per repo.

## 2026-12-18 — 1.3.0

<!-- AI-drafted, unreviewed (2026-12-18) -->

- Added an activity strip above the input for Claude sessions, running subagents, and Codex jobs launched by Claude.
- Sessions waiting for an approval or answer appear first.

## 2026-12-16 — 1.2.1

- Added: built-in price for `gpt-6.3-astra`.

## 2026-12-16 — 1.2.0

- Fixed: `gpt-*` models showed `~$0.00+` when the price list could not be downloaded. GPT prices are now built in.
- Price download waits up to 120 s (was 30 s); `/usage-pane-scan` says where prices came from and why a download failed.
- SESSION: a line for this repo's newest Codex session, with models, tokens, cost and time.
- REPO: today's tokens and cost per model, when two or more models ran.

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
