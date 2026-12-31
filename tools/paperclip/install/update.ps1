# Brings an installed company up to date and says why agents were waiting. If agents could see the secrets until now, it
# also makes new ones. Paperclip restarts only if it has to; a run that was under way then starts again.
param([Parameter(Mandatory = $true)][string]$From, [string]$Kit = 'E:\roots-kit', [switch]$Review)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-Location $Kit

$files = @(
  @('paperclip/plan-gate/pace.mjs', 'rules/paperclip/plan-gate/pace.mjs', '97aa04c7e5b099993a81ec9702e4599998a217dda41fecf30559e2b6ffcaeb4b'),
  @('paperclip/plan-gate/why.mjs', 'rules/paperclip/plan-gate/why.mjs', 'dcfa0e493b96dde58cd535daf02fb431fabf52234594333d0307902026679081'),
  @('paperclip/plan-gate/gate.mjs', 'rules/paperclip/plan-gate/gate.mjs', 'adc1aeb6fb710ae4911188f34d9c6c3f75d771159a82472e97eacdc758c61175'),
  @('paperclip/way-out/way-out.mjs', 'rules/paperclip/way-out/way-out.mjs', '78deff4d5e01e82596ebf1c90455b1bfb8d4a04f4162571eff88bf6c7c547bcf'),
  @('paperclip/way-out/approved.mjs', 'rules/paperclip/way-out/approved.mjs', '7cf871a1eccdaad458ea0a3543ad5ad90e7a73c99b2d1f603f6429500c1f250c'),
  @('paperclip/install/sites.ps1', 'sites.ps1', '5834506d32e17e8406eaab37d8bf54c2610ca3e07e771e7a109dfb067fe2a202'),
  @('usage-guard/usage_check.py', 'rules/usage-guard/usage_check.py', 'a8de9728703de59268d06abee0f02de5182194adacc2ba8084e7c5d23e737222'),
  @('paperclip/install/compose.yml', 'compose.yml', '8d751425c10beaed52e341ac2ed4e4b4ce366d3db273225809955c9460347e6a'),
  @('paperclip/install/install.ps1', 'install.ps1', '4134b286c05a3a92b14cc85e9f4fd30953fdea34fc7136aa1e4a47f50cf76b84')
)
# The review skill may have been improved here since, so it is only brought when it is missing, or asked for with -Review.
if ($Review -or -not (Test-Path 'rules/paperclip/company-review/review.mjs')) {
  $files += @(
    @('paperclip/company-review/SKILL.md', '.claude/skills/company-review/SKILL.md', 'bf16520dddcec9477f8b2f6aa9b1fcece99956d4bb221645a43e2b269eebbfdc'),
    @('paperclip/company-review/review.ps1', 'review.ps1', '540fd1dc06595c7258d8684c18af2350cb6650f3274b2e9b8c326a0cf4893ffb'),
    @('paperclip/company-review/review.mjs', 'rules/paperclip/company-review/review.mjs', '0274f13214661b7892bffdaaefe25493f1bdba3d4866c538b0fd847943df1d9f'),
    @('paperclip/company-review/checks.mjs', 'rules/paperclip/company-review/checks.mjs', 'b5f733f8c0714f42fd9488f847ac297a65c84f20ee95176924f94cb2f277a00b'),
    @('paperclip/company-review/ledger.mjs', 'rules/paperclip/company-review/ledger.mjs', '6f61ebfa813aa3c5a8b1d59ed332f98dbdf8b4e9816c791ca6379480e8f24498'),
    @('paperclip/company-review/collect.mjs', 'rules/paperclip/company-review/collect.mjs', '84e6bae836f9a6d59f761996dace826b2b0411d4fec8e15cb03edd4a9b162f28'),
    @('paperclip/company-review/cases.mjs', 'rules/paperclip/company-review/cases.mjs', '4f02e5e2581ffc73f375339dc3fef0421c60a93e7273ae21dabc1d3182dff241')
  )
}
foreach ($file in $files) {
  $null = New-Item -ItemType Directory -Force (Join-Path $Kit (Split-Path $file[1]))
  Invoke-WebRequest "$From/$($file[0])" -OutFile "$($file[1]).new" -UseBasicParsing
  if ((Get-FileHash "$($file[1]).new").Hash -ne $file[2]) { throw "$($file[0]) did not arrive intact. Nothing was changed." }
}

$gate = 'rules/paperclip/plan-gate/gate.mjs'
# Agents are started through the gate, so it must be allowed to run before it replaces the one in use.
if ($env:OS -ne 'Windows_NT') { chmod +x "$gate.new" }
docker compose exec -T -u node paperclip test -x "/$gate.new"
if ($LASTEXITCODE -ne 0) { throw 'The new gate could not be run inside Paperclip. Nothing was changed.' }

function New-Secret {
  $bytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  -join ($bytes | ForEach-Object { $_.ToString('x2') })
}
$leaked = -not (Select-String -Path $gate -Pattern 'BETTER_AUTH_SECRET' -Quiet) -or -not (Select-String -Path .env -Pattern '^AGENT_SECRET=' -Quiet)
if ($leaked) {
  $settings = @(Get-Content .env | Where-Object { $_ -notmatch '^(SECRET|AUTH_SECRET|AGENT_SECRET)=' })
  $settings += "AUTH_SECRET=$(New-Secret)", "AGENT_SECRET=$(New-Secret)"
  [IO.File]::WriteAllText((Join-Path $Kit '.env'), ($settings -join "`n") + "`n")
}
# Gates from before this change can wait for ever behind a marker that a restart left behind.
$stuck = -not (Select-String -Path $gate -Pattern 'startOf' -Quiet)
foreach ($file in $files) { Move-Item "$($file[1]).new" $file[1] -Force }

Write-Host "`nBefore the update:"
docker compose exec -T -u node paperclip node /rules/paperclip/plan-gate/why.mjs
docker compose up -d
if ($stuck -and -not $leaked) { docker compose restart paperclip }
if ($LASTEXITCODE -ne 0) { throw 'Paperclip did not start again. Send Claude the lines above.' }
foreach ($try in 1..60) {
  Start-Sleep -Seconds 2
  try { $null = Invoke-WebRequest 'http://localhost:3100/api/health' -UseBasicParsing -TimeoutSec 5; $up = $true; break } catch { $up = $false }
}
if (-not $up) { throw 'Paperclip does not answer yet. Wait a minute and open http://localhost:3100.' }

# Starts "env" exactly as an agent would be started, and counts the secrets it was given.
$seen = "$(docker compose exec -T -u node paperclip sh -c 'ROOTS_CLAUDE=env node /rules/paperclip/plan-gate/gate.mjs | grep -cE ^BETTER_AUTH_SECRET=\|^PAPERCLIP_AGENT_JWT_SECRET=')".Trim()
if ($seen -ne '0') { throw "Agents may still receive the secrets (answer: $seen). Send Claude this line." }
if ($leaked) { Write-Host "`nDone. Both secrets are new, and agents do not receive them. Sign in to Paperclip again." -ForegroundColor Green }
elseif ($stuck) { Write-Host "`nDone. Paperclip has restarted, and agents do not receive the secrets." -ForegroundColor Green }
else { Write-Host "`nDone. Agents do not receive the secrets, and nothing had to restart." -ForegroundColor Green }
