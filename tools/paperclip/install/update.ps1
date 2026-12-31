# The one command for every change to the company: double-click update.cmd, or run update.ps1.
# It fetches the newest version, tests it inside the company's own container beside the one in use, and switches only
# if everything passes. If the company is not well afterwards, it puts the old version back by itself.
# What is the owner's own is never touched: the handbook, plan-shares.json (the limits set in the usage panel), sites.json
# apart from its first opening, and .env.
#   -Force installs again although nothing is new; -Review also replaces a review skill that was improved here.
param([string]$Kit = $PSScriptRoot, [string]$Branch = 'claude/keen-faraday-lb2k7z', [string]$Zip = '', [string]$Page = 'http://localhost:3100', [switch]$Force, [switch]$Review)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-Location $Kit
$repo = 'FalxeAxiomKSC/Roots'
$work = Join-Path $Kit 'update'
$next = Join-Path $Kit 'rules/next' # the container sees it as /rules/next
$old = Join-Path $work 'before'
$skill = 'rules/paperclip/company-review'
$mark = Join-Path $Kit 'version.json'
$have = if (Test-Path $mark) { [IO.File]::ReadAllText($mark) | ConvertFrom-Json }

function Step($text) { Write-Host "`n== $text" -ForegroundColor Green }
function Clear-Folder($path) { if (Test-Path $path) { Remove-Item $path -Recurse -Force }; $null = New-Item -ItemType Directory -Force $path }
function Get-Mark($folder) { (Get-ChildItem $folder -File | Sort-Object Name | ForEach-Object { (Get-FileHash $_.FullName).Hash }) -join '' }
function New-Secret {
  $bytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  -join ($bytes | ForEach-Object { $_.ToString('x2') })
}

Step 'Fetching the newest version'
if ($Zip) { $id = (Get-FileHash $Zip).Hash.ToLower(); $what = 'a local file' }
else {
  $newest = Invoke-RestMethod "https://api.github.com/repos/$repo/commits/$([uri]::EscapeDataString($Branch))" -UseBasicParsing
  $id = $newest.sha; $what = ($newest.commit.message -split "`n")[0]
}
if ($have -and $have.id -eq $id -and -not $Force) { Write-Host 'Nothing new. The company already has the newest version.'; exit 0 }
Write-Host $what
Clear-Folder $work
if (-not $Zip) { $Zip = Join-Path $work 'new.zip'; Invoke-WebRequest "https://codeload.github.com/$repo/zip/$id" -OutFile $Zip -UseBasicParsing }
Expand-Archive $Zip (Join-Path $work 'new') -Force
$new = Join-Path (Get-ChildItem (Join-Path $work 'new') -Directory | Select-Object -First 1).FullName 'tools'

Step 'Testing it inside your Docker, beside the version in use'
if (-not "$(docker compose ps --status running -q paperclip)".Trim()) { throw 'The company is not running. Start it in Docker Desktop, then run this again. Nothing was changed.' }
Clear-Folder $next
Copy-Item (Join-Path $new 'paperclip'), (Join-Path $new 'usage-guard') $next -Recurse
if ($env:OS -ne 'Windows_NT') { chmod -R a+rX $next; chmod a+x "$next/paperclip/plan-gate/gate.mjs" }
Copy-Item (Join-Path $new 'paperclip/install/compose.yml') 'compose.next.yml' -Force
docker compose -f compose.next.yml config --quiet
$good = $LASTEXITCODE -eq 0
Remove-Item 'compose.next.yml'
if ($good) {
  docker compose exec -T -u node paperclip sh -c 'cd /rules/next/paperclip && test -x plan-gate/gate.mjs && env -u HTTPS_PROXY -u HTTP_PROXY node --test --test-reporter=dot plan-gate/*.test.mjs way-out/*.test.mjs company-review/*.test.mjs'
  $good = $LASTEXITCODE -eq 0
}
if (-not $good) { Remove-Item $next -Recurse -Force; throw 'The new version did not pass its tests here. Nothing was changed. Send Claude the lines above.' }

Step 'Switching over'
$gate = 'rules/paperclip/plan-gate/gate.mjs'
$reader = 'rules/paperclip/way-out/way-out.mjs'
$leaked = -not (Select-String -Path $gate -Pattern 'BETTER_AUTH_SECRET' -Quiet) -or -not (Select-String -Path .env -Pattern '^AGENT_SECRET=' -Quiet)
# Gates from before that change can wait for ever behind a marker that a restart left behind.
$stuck = -not (Select-String -Path $gate -Pattern 'startOf' -Quiet)
# The review skill may have been improved here. Then it stays, unless -Review asks for the new one.
$shipped = 'B5F733F8C0714F42FD9488F847AC297A65C84F20EE95176924F94CB2F277A00B', '9AFEE89590E0', 'EEA93FB2BBC769D1'
$own = $false
if (Test-Path "$skill/checks.mjs") {
  if ($have) { $own = $have.skill -ne (Get-Mark $skill) }
  else { $now = (Get-FileHash "$skill/checks.mjs").Hash; $own = -not ($shipped | Where-Object { $now.StartsWith($_) }) }
}
if ($Review) { $own = $false }

$null = New-Item -ItemType Directory -Force $old, '.claude/skills/company-review'
$scripts = 'install.ps1', 'preview.ps1', 'update.ps1', 'update.cmd'
$touched = @('compose.yml', 'sites.json', '.env', 'review.ps1', '.claude/skills/company-review/SKILL.md') + $scripts
$kept = @($touched | Where-Object { Test-Path $_ })
Copy-Item $kept $old
Copy-Item 'rules/paperclip', 'rules/usage-guard' $old -Recurse
$oldReader = (Get-FileHash $reader).Hash
$composeChanged = (Get-FileHash 'compose.yml').Hash -ne (Get-FileHash "$next/paperclip/install/compose.yml").Hash

function Test-Company {
  foreach ($try in 1..60) {
    try { $null = Invoke-WebRequest "$Page/api/health" -UseBasicParsing -TimeoutSec 5; break } catch { if ($try -eq 60) { return 'Paperclip does not answer' } }
    Start-Sleep -Seconds 2
  }
  $sites = "$(docker compose exec -T -u node paperclip curl -s --noproxy '*' --max-time 10 http://way-out:8118/sites)"
  if ($sites -notmatch '"sites"') { return 'the website reader does not answer' }
  # Starts "env" exactly as an agent would be started, and counts the secrets it was given.
  $seen = "$(docker compose exec -T -u node paperclip sh -c 'ROOTS_CLAUDE=env node /rules/paperclip/plan-gate/gate.mjs | grep -cE ^BETTER_AUTH_SECRET=\|^PAPERCLIP_AGENT_JWT_SECRET=')".Trim()
  if ($seen -ne '0') { return "agents may receive the secrets (answer: $seen)" }
  docker compose exec -T -u node paperclip /rules/paperclip/plan-gate/gate.mjs --version | Out-Host
  if ($LASTEXITCODE -ne 0) { return 'agents cannot start Claude' }
}
function Start-Company([bool]$Restart, [bool]$RestartReader, [bool]$Build = $composeChanged) {
  # Other lines in compose.yml can mean other images. What has not changed is not built again.
  if ($Build) { docker compose build }
  docker compose up -d
  if ($LASTEXITCODE -ne 0) { throw 'Docker could not start the company' }
  if ($Restart) { docker compose restart paperclip }
  if ($RestartReader) { docker compose restart way-out }
}

try {
  foreach ($folder in Get-ChildItem "$next/paperclip" -Directory) {
    if ($own -and $folder.Name -eq 'company-review') { continue }
    $null = New-Item -ItemType Directory -Force "rules/paperclip/$($folder.Name)"
    Copy-Item "$($folder.FullName)/*" "rules/paperclip/$($folder.Name)" -Recurse -Force
  }
  Copy-Item "$next/usage-guard/*" 'rules/usage-guard' -Recurse -Force
  Copy-Item "$next/paperclip/install/compose.yml" 'compose.yml' -Force
  if (-not $own) {
    Copy-Item "$next/paperclip/company-review/SKILL.md" '.claude/skills/company-review/SKILL.md' -Force
    Copy-Item "$next/paperclip/company-review/review.ps1" 'review.ps1' -Force
  }
  if ($leaked) {
    $settings = @(Get-Content .env | Where-Object { $_ -notmatch '^(SECRET|AUTH_SECRET|AGENT_SECRET)=' })
    $settings += "AUTH_SECRET=$(New-Secret)", "AGENT_SECRET=$(New-Secret)"
    [IO.File]::WriteAllText((Join-Path $Kit '.env'), ($settings -join "`n") + "`n")
  }
  # Websites no longer wait for approval. A list that already has "blocked" is left as the owner has it.
  $list = [IO.File]::ReadAllText((Join-Path $Kit 'sites.json')) | ConvertFrom-Json
  if ($list.PSObject.Properties.Name -notcontains 'blocked') {
    $list.sources = @('*')
    $list | Add-Member -NotePropertyName blocked -NotePropertyValue @()
    [IO.File]::WriteAllText((Join-Path $Kit 'sites.json'), ($list | ConvertTo-Json -Depth 5) + "`n")
  }
  Start-Company ($stuck -and -not $leaked) ((Get-FileHash $reader).Hash -ne $oldReader)
  $wrong = Test-Company
} catch { $wrong = "$_" }

if ($wrong) {
  Step "Putting the old version back, because: $wrong"
  Copy-Item "$old/paperclip", "$old/usage-guard" 'rules' -Recurse -Force
  # Written into the same files, because Docker holds on to the file it was given.
  foreach ($name in $kept) { [IO.File]::WriteAllBytes((Join-Path $Kit $name), [IO.File]::ReadAllBytes((Join-Path $old (Split-Path $name -Leaf)))) }
  # What only the new version had goes away again.
  foreach ($name in $touched) { if ($kept -notcontains $name -and (Test-Path $name)) { Remove-Item $name } }
  foreach ($folder in 'paperclip', 'usage-guard') {
    foreach ($file in Get-ChildItem "rules/$folder" -Recurse -File) {
      $within = $file.FullName.Substring((Get-Item "rules/$folder").FullName.Length)
      if (-not (Test-Path ("$old/$folder" + $within))) { Remove-Item $file.FullName }
    }
  }
  Remove-Item $next -Recurse -Force
  Start-Company $false $true
  $still = Test-Company
  if ($still) { throw "The old version is back, but $still. Send Claude all the lines above." }
  throw 'The old version is back and running. Send Claude the lines above.'
}

foreach ($name in $scripts) { Copy-Item "$next/paperclip/install/$name" $name -Force }
Remove-Item $next -Recurse -Force
foreach ($name in 'new', 'new.zip') { if (Test-Path "$work/$name") { Remove-Item "$work/$name" -Recurse -Force } }
$skillMark = if ($own) { 'changed here' } else { Get-Mark $skill }
[IO.File]::WriteAllText($mark, (@{ id = $id; skill = $skillMark } | ConvertTo-Json) + "`n")
docker compose exec -T -u node paperclip node /rules/paperclip/plan-gate/why.mjs
if ($own) { Write-Host 'Your own improvements to the review skill were kept.' }
if ($leaked) { Write-Host 'Both secrets are new. Sign in to Paperclip again.' }
Write-Host "`nDone: $what" -ForegroundColor Green
