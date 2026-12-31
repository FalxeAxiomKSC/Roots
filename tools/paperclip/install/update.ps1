# Brings an installed company up to date and says why agents were waiting. If agents could see the secrets until now, it
# also makes new ones. Paperclip restarts only if it has to; a run that was under way then starts again.
param([Parameter(Mandatory = $true)][string]$From, [string]$Kit = 'E:\roots-kit', [switch]$Review)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-Location $Kit

$files = @(
  @('paperclip/plan-gate/pace.mjs', 'rules/paperclip/plan-gate/pace.mjs', 'ab3cf77e87b4c55c5038484e8425358abcf3d1e83023ad2ec2b93ba0fb2411a6'),
  @('paperclip/plan-gate/why.mjs', 'rules/paperclip/plan-gate/why.mjs', 'edc8f42d5dc1838ef0f29adb75075cccd696874035608729833e5333aacbbd17'),
  @('paperclip/plan-gate/gate.mjs', 'rules/paperclip/plan-gate/gate.mjs', '6d321f055231e70b587f72135215334b23fbced4a49701da0bcca4965f75c772'),
  @('paperclip/way-out/way-out.mjs', 'rules/paperclip/way-out/way-out.mjs', '2d3b19deb61dfd83b02fa10274e50342adcd9bfdb0de38e948f30cae53900f4f'),
  @('usage-guard/usage_check.py', 'rules/usage-guard/usage_check.py', 'a8de9728703de59268d06abee0f02de5182194adacc2ba8084e7c5d23e737222'),
  @('paperclip/install/compose.yml', 'compose.yml', '8d751425c10beaed52e341ac2ed4e4b4ce366d3db273225809955c9460347e6a'),
  @('paperclip/install/install.ps1', 'install.ps1', '4134b286c05a3a92b14cc85e9f4fd30953fdea34fc7136aa1e4a47f50cf76b84')
)
# The review skill may have been improved here since. Its scripts are renewed only while they are still as they first came.
$skill = 'rules/paperclip/company-review'
$first = @(
  @('review.mjs', '0274f13214661b7892bffdaaefe25493f1bdba3d4866c538b0fd847943df1d9f'),
  @('checks.mjs', 'b5f733f8c0714f42fd9488f847ac297a65c84f20ee95176924f94cb2f277a00b'),
  @('ledger.mjs', '6f61ebfa813aa3c5a8b1d59ed332f98dbdf8b4e9816c791ca6379480e8f24498'),
  @('collect.mjs', '84e6bae836f9a6d59f761996dace826b2b0411d4fec8e15cb03edd4a9b162f28'),
  @('cases.mjs', '4f02e5e2581ffc73f375339dc3fef0421c60a93e7273ae21dabc1d3182dff241')
)
$missing = -not (Test-Path "$skill/review.mjs")
$asItCame = -not $missing -and -not ($first | Where-Object { (Get-FileHash "$skill/$($_[0])").Hash -ne $_[1] })
if ($Review -or $missing -or $asItCame) {
  $files += @(
    @('paperclip/company-review/review.mjs', 'rules/paperclip/company-review/review.mjs', 'd217bfff02ae1e018d715f535db5e6ccb03a05ac6286301d382c368ff42bc7c0'),
    @('paperclip/company-review/checks.mjs', 'rules/paperclip/company-review/checks.mjs', '9afee89590e0b88507dba245f2f54f1ecc2c85abfcd506b67adaee8c0a0cd5d7'),
    @('paperclip/company-review/ledger.mjs', 'rules/paperclip/company-review/ledger.mjs', 'a3cdae73594ee52c3a13abc24f180394d42c816c2500c275a54a9d9ab61c4648'),
    @('paperclip/company-review/collect.mjs', 'rules/paperclip/company-review/collect.mjs', 'b451624af850df9251f84368103f9886f3dc4fd84b2b6d4494f5cd47b24aa834'),
    @('paperclip/company-review/cases.mjs', 'rules/paperclip/company-review/cases.mjs', 'f6a633d0b0075a9f8ae79b03a37df5c55ababc0a807c34ae0b280739759a5b8c')
  )
}
if ($Review -or $missing) {
  $files += @(
    @('paperclip/company-review/SKILL.md', '.claude/skills/company-review/SKILL.md', 'bf16520dddcec9477f8b2f6aa9b1fcece99956d4bb221645a43e2b269eebbfdc'),
    @('paperclip/company-review/review.ps1', 'review.ps1', '540fd1dc06595c7258d8684c18af2350cb6650f3274b2e9b8c326a0cf4893ffb')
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
$reader = 'rules/paperclip/way-out/way-out.mjs'
$oldReader = (Get-FileHash $reader).Hash
foreach ($file in $files) { Move-Item "$($file[1]).new" $file[1] -Force }

# Websites no longer wait for approval. A list that already has "blocked" was opened before, and is left as the owner has it.
$sites = Join-Path $Kit 'sites.json'
$list = [IO.File]::ReadAllText($sites) | ConvertFrom-Json
$opening = $list.PSObject.Properties.Name -notcontains 'blocked'
if ($opening) {
  Copy-Item $sites "$sites.before" -Force
  $list.sources = @('*')
  $list | Add-Member -NotePropertyName blocked -NotePropertyValue @()
  [IO.File]::WriteAllText($sites, ($list | ConvertTo-Json -Depth 5) + "`n")
  foreach ($old in 'sites.ps1', 'rules/paperclip/way-out/approved.mjs') { if (Test-Path $old) { Remove-Item $old } }
}

Write-Host "`nBefore the update:"
docker compose exec -T -u node paperclip node /rules/paperclip/plan-gate/why.mjs
docker compose up -d
if ($stuck -and -not $leaked) { docker compose restart paperclip }
if ($LASTEXITCODE -eq 0 -and (Get-FileHash $reader).Hash -ne $oldReader) { docker compose restart way-out }
if ($LASTEXITCODE -ne 0) { throw 'Paperclip did not start again. Send Claude the lines above.' }
foreach ($try in 1..60) {
  Start-Sleep -Seconds 2
  try { $null = Invoke-WebRequest 'http://localhost:3100/api/health' -UseBasicParsing -TimeoutSec 5; $up = $true; break } catch { $up = $false }
}
if (-not $up) { throw 'Paperclip does not answer yet. Wait a minute and open http://localhost:3100.' }

# Asked of the reader itself, so that this is what it does and not only what the file says.
$now = "$(docker compose exec -T -u node paperclip curl -s --noproxy '*' --max-time 10 http://way-out:8118/sites)"
if ($opening -and $now -notmatch '"sites":\["\*"\]') { throw "The reader did not open (answer: $now). Send Claude this line." }

# Starts "env" exactly as an agent would be started, and counts the secrets it was given.
$seen = "$(docker compose exec -T -u node paperclip sh -c 'ROOTS_CLAUDE=env node /rules/paperclip/plan-gate/gate.mjs | grep -cE ^BETTER_AUTH_SECRET=\|^PAPERCLIP_AGENT_JWT_SECRET=')".Trim()
if ($seen -ne '0') { throw "Agents may still receive the secrets (answer: $seen). Send Claude this line." }
if ($opening) { Write-Host "`nAgents can now read any public website, at the same slow pace and daily limits. No approval is needed." }
if ($leaked) { Write-Host "`nDone. Both secrets are new, and agents do not receive them. Sign in to Paperclip again." -ForegroundColor Green }
elseif ($stuck) { Write-Host "`nDone. Paperclip has restarted, and agents do not receive the secrets." -ForegroundColor Green }
else { Write-Host "`nDone. Agents do not receive the secrets, and Paperclip did not have to restart." -ForegroundColor Green }
