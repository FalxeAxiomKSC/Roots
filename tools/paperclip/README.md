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

## Keeping within the plan: `plan-gate/`

Paperclip shows plan usage but does not hold agents back. Set `plan-gate/gate.mjs` as each agent's `command` and it
stands in front of `claude`:

- It starts an agent only while the 5-hour limit is under 75% used and the agents' own use of the week is under 85%.
- The other 15 points are the owner's, and for runs that end a little late. The owner's use does not hold the agents until
  it passes 10 points; then they get less, so that everyone together stays under 95%. `share.mjs` tells the two apart from
  what each run cost. Until it can, or if the runs cannot be read, all use counts as the agents' own.
- These numbers are the standard. The owner can set others in `rules/plan-shares.json` (see `limits.mjs`), which the usage
  panel writes. Agents can read that file, not change it, and no update touches it.
- Otherwise the wake waits and goes on by itself after the reset. No wake is lost.
- At most three agents run together (`ROOTS_MAX_RUNNING`), and one at a time from 60% used.
- `pace.mjs` spreads what is left of the week over the hours until the reset. A point costs (hours left) / (points left),
  worked out anew at every reading. Up to 3 hours ahead of that, agents work together; then one at a time; from 5 hours
  ahead nothing starts until time catches up. Unused hours are saved up, 15 at most, and the last hour is free.
  The aim is to reach the limit just before the reset.
- The 5-hour window is paced the same way, up to 75%: from 15 minutes ahead one at a time, from 30 minutes ahead nothing
  starts. The slower of the two paces counts.
- Paperclip hands its whole environment to every run. The gate takes out the secrets that sign keys and sign-ins.
- If the plan cannot be read, or an API key is set, nothing starts.
- An agent woken for a task that still waits for another task is not started.

It needs `../usage-guard/usage_check.py` at the same relative place, and Python 3, which Paperclip's image has.
One reading is shared for five minutes, and a failed one for one minute. Each reading is a very small Claude request.

## Company rules: `company-rules/`

A Paperclip plugin. When an agent finishes a task, its supervisor is woken; Paperclip itself wakes only the owner of
a parent task. When an approval is waiting, it asks `way-out` for a phone alert with no company details, which goes to the
`alerts` address in `sites.json`, if one is set.

Install by local path. The folder needs `node_modules/@paperclipai/plugin-sdk`, linked to `packages/plugins/sdk`.

## Moving the company off the board

This makes a new company in a new Paperclip. It is separate from "Order of work" above, which switches the old one.

- `move-company/pack.mjs` makes the company's folder from an export of the board: the product as a git repository with
  the approved patches applied, findings, saved pages, resting sites, and old messages as a record.
- `move-company/move.mjs load` brings over agents with their souls and heartbeats, goals, all tasks with their links and
  reviewers, and wake times. Everything arrives asleep. `move.mjs start` wakes it, after the owner approves by a link.
- `way-out/` is the container's only road out: a short list of hosts, and slow, limited reading of public websites.
- `screens/see.mjs` lets agents see the pages they build, through a browser service without a network.
- `install/` puts it all together. `make-kit.sh` makes the folder for the PC, `install.ps1` installs it there; the guide is
  `install/README.md`.

An export folder holds `agents`, `playbooks`, `goals`, `tasks`, `feed`, `asks`, `control`, `findings`, `pages`, `limits`,
`patches` and `code` as `.jsonl` files, one `{id, data}` a line. The private folder holds `HANDBOOK.md`, `options.json`
and `sites.json`; `options.json` has `name`, `project`, `chief`, `gate`, `cwd`, and optionally `readFirst`, `models`,
`roles` and `env`.

Tests: `node --test */*.test.mjs`

The install was rehearsed with the real Paperclip image in Docker on Linux: loading, claiming, starting, the closed
network, resting sites, working copies, alerts to a stand-in address, screenshots, and reaching Claude through `way-out`.
`install.ps1` was run with PowerShell 7 on Linux. **Not tried:** Windows itself, finishing the Claude sign-in, ntfy and
Tailscale.
