# Brings an installed company up to date: newer rules, and new secrets if the old single one is still in use.
# Best run while no agent is working; Paperclip restarts, and a run that was under way starts again.
param([Parameter(Mandatory = $true)][string]$From, [string]$Kit = 'E:\roots-kit')
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-Location $Kit

$files = @(
  @('paperclip/plan-gate/gate.mjs', 'rules/paperclip/plan-gate/gate.mjs', '72a2f3da04de3a0234127db49c5d989e38cc3a8397dfd95d9655f7fb95db20d1'),
  @('usage-guard/usage_check.py', 'rules/usage-guard/usage_check.py', 'a8de9728703de59268d06abee0f02de5182194adacc2ba8084e7c5d23e737222'),
  @('paperclip/install/compose.yml', 'compose.yml', '8d751425c10beaed52e341ac2ed4e4b4ce366d3db273225809955c9460347e6a'),
  @('paperclip/install/install.ps1', 'install.ps1', '4134b286c05a3a92b14cc85e9f4fd30953fdea34fc7136aa1e4a47f50cf76b84')
)
foreach ($file in $files) {
  Invoke-WebRequest "$From/$($file[0])" -OutFile "$($file[1]).new" -UseBasicParsing
  if ((Get-FileHash "$($file[1]).new").Hash -ne $file[2]) { throw "$($file[0]) did not arrive intact. Nothing was changed." }
}

# Agents are started through the gate, so it must be allowed to run before it replaces the one in use.
if ($env:OS -ne 'Windows_NT') { chmod +x "$($files[0][1]).new" }
docker compose exec -T -u node paperclip test -x "/$($files[0][1]).new"
if ($LASTEXITCODE -ne 0) { throw 'The new gate could not be run inside Paperclip. Nothing was changed.' }

function New-Secret {
  $bytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  -join ($bytes | ForEach-Object { $_.ToString('x2') })
}
$settings = @(Get-Content .env | Where-Object { $_ -notmatch '^(SECRET|AUTH_SECRET|AGENT_SECRET)=' })
$settings += "AUTH_SECRET=$(New-Secret)", "AGENT_SECRET=$(New-Secret)"
[IO.File]::WriteAllText((Join-Path $Kit '.env'), ($settings -join "`n") + "`n")
foreach ($file in $files) { Move-Item "$($file[1]).new" $file[1] -Force }

docker compose up -d
if ($LASTEXITCODE -ne 0) { throw 'Paperclip did not start again. Send Claude the lines above.' }
foreach ($try in 1..60) {
  Start-Sleep -Seconds 2
  try { $null = Invoke-WebRequest 'http://localhost:3100/api/health' -UseBasicParsing -TimeoutSec 5; $up = $true; break } catch { $up = $false }
}
if (-not $up) { throw 'Paperclip does not answer yet. Wait a minute and open http://localhost:3100.' }

# Starts "env" exactly as an agent would be started, and counts the secrets it was given.
$seen = "$(docker compose exec -T -u node paperclip sh -c 'ROOTS_CLAUDE=env node /rules/paperclip/plan-gate/gate.mjs | grep -cE ^BETTER_AUTH_SECRET=\|^PAPERCLIP_AGENT_JWT_SECRET=')".Trim()
if ($seen -ne '0') { throw "Agents may still receive the secrets (answer: $seen). Send Claude this line." }
Write-Host "`nDone. Both secrets are new, and agents no longer receive them. Sign in to Paperclip again." -ForegroundColor Green
