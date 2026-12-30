# Installs the company on this PC, asleep, up to the point where the owner starts it. Safe to run again after a failure.
# usage, in this folder: powershell -ExecutionPolicy Bypass -File install.ps1
# With -PrepareOnly it stops before the two steps only the owner can do: making an account and signing in to Claude.
param([string]$Image = '', [string]$PhoneName = '', [switch]$PrepareOnly)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

function Run([string]$What, [scriptblock]$Command) {
  Write-Host "`n== $What" -ForegroundColor Green
  & $Command
  if ($LASTEXITCODE -ne 0) { throw "$What did not work. Nothing of the old company was changed. Send Claude the lines above." }
}

function Works([scriptblock]$Command) {
  $ErrorActionPreference = 'Continue' # older PowerShell takes any message for a failure
  & $Command *> $null
  return $LASTEXITCODE -eq 0
}

Run 'Checking Docker' { docker version --format 'Docker {{.Server.Version}}' }

$names = @(docker ps -a --format '{{.Names}}')
if (-not $Image) {
  if ($names -notcontains 'paperclip') { throw 'There is no container named paperclip here. Give its image: install.ps1 -Image NAME' }
  $Image = docker inspect --format '{{.Config.Image}}' paperclip
}
if (@(docker ps --format '{{.Names}}') -contains 'paperclip') { Run 'Stopping the old company' { docker stop paperclip } }

if (-not (Test-Path .env)) {
  $bytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $secret = -join ($bytes | ForEach-Object { $_.ToString('x2') })
  $lines = "PAPERCLIP_IMAGE=$Image`nSECRET=$secret`n"
  if ($PhoneName) { $lines += "PHONE_NAME=$PhoneName`n" }
  [IO.File]::WriteAllText((Join-Path $PSScriptRoot '.env'), $lines)
}

Run 'Preparing the images (several minutes the first time)' { docker compose build }

$ready = $false
if (@(docker volume ls --format '{{.Name}}') -contains 'roots_company') {
  $ready = Works { docker compose run --rm --no-deps --entrypoint test set-up -e /company/.set-up }
  # Without that mark an earlier try stopped half-way. It never ran, so it holds no work.
  if (-not $ready) { Run 'Clearing the earlier try' { docker compose --profile set-up down --volumes } }
}
if (-not $ready) { Run 'Loading the company, asleep' { docker compose run --rm set-up } }
Run 'Opening Paperclip' { docker compose up -d }

if ($PrepareOnly) {
  Write-Host "`nPrepared, and asleep. The owner finishes by running install.ps1 again without -PrepareOnly." -ForegroundColor Green
  exit 0
}

$link = ''
foreach ($try in 1..60) {
  Start-Sleep -Seconds 2
  $log = (docker compose logs --no-color paperclip) -join "`n"
  $found = [regex]::Matches($log, 'board-claim/\w+\?code=\w+')
  if ($found.Count) { $link = 'http://localhost:3100/' + $found[$found.Count - 1].Value; break }
  if ($log -match 'Server listening' -and $ready) { break }
}
if ($link) {
  Write-Host "`nMake your account and claim the company here:`n$link" -ForegroundColor Yellow
  if ($env:OS -eq 'Windows_NT') { Start-Process $link }
  Read-Host 'Press Enter when that is done'
}

if (-not (Works { docker compose exec -T -u node paperclip claude auth status })) { Run 'Signing in to Claude, on your plan' { docker compose exec -u node paperclip claude auth login --claudeai } }
Run 'Reading how full the plan is' { docker compose exec -T -u node paperclip python3 /rules/usage-guard/usage_check.py }
Write-Host "`nInstalled, and still asleep. Next: 'Try one agent' in START-HERE.md." -ForegroundColor Green
