# Installing the company on the PC

This makes a **new** Paperclip beside the old one. The old one is only stopped; starting it again undoes the move.

You need this kit folder and Docker Desktop, running. Commands are for PowerShell, in the kit folder.

1. **Install.** This stops the old company, loads the new one asleep, opens the page where you make your account and claim
   the company, and signs in to Claude on your plan. Running it again is safe. If it
   says an earlier install stopped half-way, add `-StartOver`; that never clears a finished one.
   ```powershell
   powershell -ExecutionPolicy Bypass -File install.ps1
   ```
   The last thing it prints must be how full your plan is. Until that can be read, no agent starts.
2. **Try one agent.** Open http://localhost:3100, resume Cairn Builder and give it one small task. Check that it finishes.
3. **Start the company.** Make sure the board is off, then run this and approve the link it prints:
   ```powershell
   docker compose exec -u node paperclip node /rules/paperclip/move-company/move.mjs start /company/map.json
   ```
   Then turn off the board's scheduled tasks in Claude.

**To go back:** `docker compose stop`, then `docker start paperclip-postgres paperclip`.

Never run `docker compose down` with `-v` or `--volumes`: it deletes the company's work.

## On your phone

- **Alerts.** Install the ntfy app and subscribe to a long, made-up topic name that nobody could guess. Put
  `https://ntfy.sh/THAT-NAME` after `alerts` in `sites.json`, then `docker compose restart way-out`. The alert only ever says
  "Your company has a question for you."
- **Opening Paperclip.** Install Tailscale on the PC and the phone, with the same account. On the PC run
  `tailscale serve --bg 3100`, which prints an address. Add `PHONE_NAME=that-address-without-https` to `.env`, then
  `docker compose up -d`. Only your own devices can reach it.

## Updating

`update.cmd` is the one command for every change: it fetches the newest version, tests it inside the company's own container,
switches, and puts the old version back if the company is not well afterwards. It never touches the handbook, `.env`, the
limits you set (`rules/plan-shares.json`) or the sites you closed. Changes made to other tools on this PC are replaced, so
send them to the source first; a review skill improved here stays unless you add `-Review`.

To see why agents wait: `docker compose exec -u node paperclip node /rules/paperclip/plan-gate/why.mjs`.

`preview.ps1` opens a version the agents have saved in the browser, with its own database and away from their work.
`preview-parts.txt` beside it lists the files that fill that database.

`company-review` is a skill for a Claude session opened in the kit's folder: it finds bottlenecks, proposes changes, measures
whether they helped, and says when it should be better itself.

## What protects what

- The container has no road to the internet except `way-out`, which connects only to the hosts under `open` in `sites.json`.
- Agents may read any public website without asking, but only through `way-out`: 15 seconds apart, at most 40 visits a site
  and 100 in all a day, obeying robots.txt, and resting for a day, then a week, then for good after a refusal. It reads nothing
  on this PC or your home network, and sends no address that is very long or holds what looks like a key.
- To close a site, put its exact name under `blocked` in `sites.json`. To allow only some, name them under `sources` instead of
  `*`. Both count at once; other changes to that file need `docker compose restart way-out`.
- Agents can read `/rules` but not change it. To change a rule, edit the file in the kit folder.
- Agents do not receive the secrets that sign keys and sign-ins. They do run as the same user as Paperclip, so this stops
  accidents, not an agent that goes looking.
- Agents see the screens they build through a browser that has no network of its own.
- Paperclip answers only on this PC, and on your own devices if you set up Tailscale.
