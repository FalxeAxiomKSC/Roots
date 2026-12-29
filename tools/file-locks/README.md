# File locks for parallel agents

Stops two Claude Code agents from overwriting each other. It runs as a Claude Code hook, so it
applies even when permission prompts are skipped. Needs Node 18.19+ and git 2.31+, with no packages to install.

## Rules

- The first agent to edit a file holds it. Anyone else is blocked and told who has it.
- A lock ends when its holder finishes a turn with that file committed. Uncommitted work stays locked.
- After 2 hours without an edit a lock can be taken over, but never while it has uncommitted work.
  Change this with `FILE_LOCKS_TTL_MINUTES`.
- Files a terminal command changes are locked for that agent. If the command changed a file someone
  else holds, the agent is told and the collision is logged. **This is detected afterwards, not prevented.**
- If the check itself fails, the edit is blocked.

Agents are identified by `PAPERCLIP_AGENT_ID`, then by teammate or subagent ID, then by session.
Locks cover all worktrees of one repository. **Separate clones do not share locks.**

## Set up

In `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [{ "matcher": "Edit|Write|MultiEdit|NotebookEdit|Bash", "hooks": [{ "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR/tools/file-locks/file-locks.mjs\" hook" }] }],
    "PostToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR/tools/file-locks/file-locks.mjs\" hook" }] }],
    "PostToolUseFailure": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR/tools/file-locks/file-locks.mjs\" hook" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR/tools/file-locks/file-locks.mjs\" hook" }] }],
    "SubagentStop": [{ "hooks": [{ "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR/tools/file-locks/file-locks.mjs\" hook" }] }]
  }
}
```

Optional, in `.claude/file-locks.json`: files only the lead may change. The rules file itself is always lead-only.

```json
{ "leads": ["<agent id>"], "leadOnly": ["**/package.json", "**/package-lock.json", "src/shared/**"] }
```

## Commands

```bash
node tools/file-locks/file-locks.mjs status           # current locks and recent collisions, as JSON
node tools/file-locks/file-locks.mjs release <file>   # clear a lock left by an agent that is gone
node --test tools/file-locks/file-locks.test.mjs
```

## Known test gap

Two safeguards against split-second races are not covered: the re-check after a lock is written, and
renewing old locks through a new record. Removing either one still passes the tests.
