# Running the Roots Paperclip company on Claude

Moves the company's agents from a local GPU model to Claude Code, using your Claude plan. Rehearsed on
Paperclip 0.3.1 (commit `5d1ed717`) against a copy of the company's structure, with real Claude agents.

## Order of work

Commands are for PowerShell on the PC that runs Docker, in the folder holding these files.
**`paperclip` stays stopped until step 4.** `paperclip-postgres` must be running.

1. **Back up the database**, and check the file is several MB.
   ```powershell
   docker exec paperclip-postgres sh -c 'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f /tmp/before-claude.dump'
   docker cp paperclip-postgres:/tmp/before-claude.dump E:\paperclip\before-claude.dump
   ```
2. **Switch the agents.** Ends with all of them on Claude and paused. A paused agent cannot be woken by anything.
   ```powershell
   Get-Content -Raw switch-to-claude.sql | docker exec -i paperclip-postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
   ```
3. **Install the file locks.** Copy `../file-locks/file-locks.mjs` to `E:\paperclip\data\file-locks\`, and
   `container-settings.json` to `E:\paperclip\data\.claude\settings.json`. If that settings file already
   exists, merge the `hooks` section into it instead.
4. **Start Paperclip:** `docker start paperclip`. Nothing should run by itself.
5. **Sign in to Claude inside the container.** Only the owner can do this, with their own Claude plan. The blank
   key matters: the container has an API key set, and this keeps the sign-in on the plan.
   ```powershell
   docker exec -it -u node -e ANTHROPIC_API_KEY= paperclip claude auth login --claudeai
   docker exec -u node -e ANTHROPIC_API_KEY= paperclip claude auth status --text
   ```
   It also works away from the PC: the command prints a claude.ai link and waits for a code on standard input.
   Open the link on a phone, sign in, and give the one-time code to that same waiting command.
6. **Give each task its own worktree** with `use-worktrees.sql`, run the same way as step 2. File locks cannot stop
   one agent switching the branch under another; separate worktrees do.
7. **Test one agent.** Resume only Cairn Builder and give it a small task that edits and commits a file without
   pushing. Check the commit itself, that the run's billing type is `subscription_included`, and that the
   lock hook ran without errors.
8. **Go live** with `go-live.sql`, run the same way as step 2.

To go back, stop `paperclip` and run `undo-switch.sql`. The agents return to their old settings, paused.

## What the rehearsal showed

- With the API key present in the server, agents still used the plan. With the guard removed, the next run used the key.
- Two agents given the same file at once: the second was refused, said who held it, waited, then finished on its own branch.
- A wake averaged about $0.24 at API prices. That comes out of plan limits rather than money, but the old timers
  (two agents every 5 minutes) meant about 750 wakes a day. `go-live.sql` sets 14.
- **Not rehearsed:** the real database's contents, the Windows folder mount, the Claude version inside the
  container, and pushing to GitHub. Step 7 covers the first three.

Paperclip records plan usage as $0, so **its budgets will not stop these agents.** The timers and per-run limits do.
