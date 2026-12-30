# Installing the company on the PC

This makes a **new** Paperclip beside the old one. The old one is only stopped; starting it again undoes the move.

You need the kit folder made by `make-kit.sh`, Docker Desktop, and the Paperclip image the PC already has.
Commands are for PowerShell, in the kit folder.

1. **Stop the old company.** `docker stop paperclip`
2. **Settings.** This writes the image name and a random secret to `.env`:
   ```powershell
   $image = docker inspect -f '{{.Config.Image}}' paperclip
   $secret = -join ((1..40) | ForEach-Object { '{0:x}' -f (Get-Random -Maximum 16) })
   [IO.File]::WriteAllText("$PWD\.env", "PAPERCLIP_IMAGE=$image`nSECRET=$secret`n")
   ```
3. **Load the company, asleep.** `docker compose build`, then `docker compose run --rm set-up`
4. **Open Paperclip.** `docker compose up -d`, then `docker compose logs paperclip` shows a `board-claim` link. Open it on
   the PC, make your account, and claim the company. Use `localhost:3100` if the link shows another address.
5. **Sign in to Claude, on your plan.**
   ```powershell
   docker compose exec -it -u node paperclip claude auth login --claudeai
   docker compose exec -u node paperclip python3 /rules/usage-guard/usage_check.py
   ```
   The second command must print how full the plan is. Until it does, no agent starts.
6. **Try one agent.** Resume Cairn Builder in Paperclip and give it one small task. Check that it finishes.
7. **Switch over.** Make sure the board is off, then start the company here and approve the link it prints:
   ```powershell
   docker compose exec -u node paperclip node /rules/paperclip/move-company/move.mjs start /company/map.json
   ```
   Then turn off the board's scheduled tasks in Claude.

**If step 3 fails,** `docker compose --profile set-up down -v` clears the new install, and only that, so it can be run again.
Never use it after step 7: it deletes the company's work.

## What protects what

- The container has no road to the internet except `way-out`, which connects only to the hosts under `open` in `sites.json`.
- Websites under `sources` are read only through `way-out`: 15 seconds apart, at most 40 visits a site and 100 in all a day,
  obeying robots.txt, and resting for a day, then a week, then for good after a refusal.
- Agents can read `/rules` but not change it. To change a rule or a site, edit the file in the kit folder; for `sites.json`
  then run `docker compose restart way-out`.
- Paperclip answers only on this PC. Nothing is open to the network.
