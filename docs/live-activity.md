# Live activity strip

Last verified: 2026-12-26

<!-- AI-drafted, unreviewed (2026-12-26) -->

The strip appears above the input in Claude Code. Select **Show activity** to see local sessions, running subagent counts, and Codex jobs across projects. Answer questions and approvals in their original session.

| Source | What the strip shows |
|---|---|
| Claude Code | Running, idle, or needs input, for sessions that load the mod. If Claude identifies the reason, the strip shows it next to the session name. |
| Claude subagents | The number of running subagents under their parent session. The parent needs to load the mod for subagents to count. |
| OpenAI Codex plugin for Claude Code | Queued, running, finalizing, or recently finished reviews and tasks. Finished jobs stay visible for two minutes. |

```mermaid
flowchart LR
  A["Session state events"] --> C["One state file per session"] --> D["Activity strip"]
  B["Subagent turn events"] --> C
  E["Codex plugin job state"] --> D
```

- The strip refreshes every 5 seconds by reading files; it starts no process for Claude sessions. A session writes on every change and every 30 seconds, and drops off 90 seconds after its last write.
- A running Codex job whose state and log are silent for 5 minutes gets one process check, repeated every 5 minutes while it is alive. A killed job can show as running until then. A job unchanged for a day is ignored.
- The strip reads the official Codex plugin's local version-1 job state. This covers jobs tracked by that plugin, including detached jobs. Standalone Codex sessions are outside this feed.
- VS Code renders the strip with extension 2.1.299 or later. It may frame the strip with the plugin name.
- Each session writes its name, folder, state, waiting reason and subagent count to `~/.claude/usage-pane/live-agents-<session-id>.json`. The file goes when the session ends; leftovers go after a day.
- The name comes from Claude Code's own `~/.claude/sessions` files, which are undocumented. Without one, the strip shows the folder name. The mod does not store question text. It reads the time of a Codex job log, not its content.
