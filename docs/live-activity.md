# Live activity strip

Last verified: 2026-12-18

<!-- AI-drafted, unreviewed (2026-12-18) -->

The strip appears above the input in Claude Code. Select **Show activity** to see local sessions, running subagent counts, and Codex jobs across projects. Answer questions and approvals in their original session.

| Source | What the strip shows |
|---|---|
| Claude Code | Running, idle, or needs input. If Claude identifies the reason, the strip shows it next to the session name. |
| Claude subagents | The number of running subagents under their parent session. The parent needs to load the mod for subagents to count. |
| OpenAI Codex plugin for Claude Code | Queued, running, finalizing, or recently finished reviews and tasks. Finished jobs stay visible for two minutes. |

```mermaid
flowchart LR
  A["claude agents --json"] --> D["Activity strip"]
  B["Subagent turn events"] --> C["Local subagent counts"] --> D
  E["Codex plugin job state"] --> D
```

- The strip refreshes every 5 seconds. Counts from a session that stops reporting expire after 30 seconds.
- The strip reads the official Codex plugin's local version-1 job state. This covers jobs tracked by that plugin, including detached jobs. Standalone Codex sessions are outside this feed.
- VS Code renders the strip with extension 2.1.299 or later. It may frame the strip with the plugin name. The local Claude CLI must support `claude agents --json` and be available on `PATH`.
- The mod writes only a count and timestamp per reporting session to `~/.claude/usage-pane/live-agents-<session-id>.json`. It uses Claude's session names and waiting reasons in the display. It does not store question text or read Codex job logs.
