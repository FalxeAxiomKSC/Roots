# Opens websites for the agents' slow reader. Approving in Paperclip records your answer; this puts it into effect.
#   sites.ps1                    shows the sites you approved that are still closed, and asks about each one
#   sites.ps1 -Add www.site.org  opens a site you name
#   sites.ps1 -Remove www.site.org
param([string]$Add, [string]$Remove, [string]$Kit = 'E:\roots-kit')
$ErrorActionPreference = 'Stop'
Set-Location $Kit
$file = Join-Path $Kit 'sites.json'
$list = [IO.File]::ReadAllText($file) | ConvertFrom-Json
$before = @($list.sources)
$sites = $before

function Test-Site($name) { if ($name -notmatch '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$') { throw "'$name' is not a site name. Give only the name, such as www.site.org." } }

if ($Remove) { $sites = @($sites | Where-Object { $_ -ne $Remove.ToLower() }) }
elseif ($Add) { Test-Site $Add.ToLower(); $sites += $Add.ToLower() }
else {
  $company = "$(docker compose ps -q paperclip)".Trim()
  if (-not $company) { throw 'The company is not running.' }
  $answer = docker run --rm --network "container:$company" -u node --cap-drop ALL --entrypoint node -v "$(Join-Path $Kit 'rules'):/rules:ro" roots-paperclip /rules/paperclip/way-out/approved.mjs
  if ($LASTEXITCODE -ne 0) { throw 'The approvals could not be read. Nothing was changed.' }
  $approved = "$answer" | ConvertFrom-Json
  $closed = @($approved | Where-Object { $_ -and $sites -notcontains $_.host })
  if (-not $closed) { Write-Host 'Every site named in an approved request is already open.' }
  foreach ($site in $closed) {
    Write-Host "`n$($site.host)" -ForegroundColor Cyan
    Write-Host "  from the approved request: $($site.asked)"
    if ((Read-Host '  Open it for reading? (y/n)') -eq 'y') { Test-Site $site.host; $sites += $site.host }
  }
}

$sites = @($sites | Select-Object -Unique)
if (($sites -join ' ') -ne ($before -join ' ')) {
  Copy-Item $file "$file.before" -Force
  $list.sources = $sites
  [IO.File]::WriteAllText($file, ($list | ConvertTo-Json -Depth 5) + "`n")
}
# The gate is asked for its own list, so that "open" is what it does and not only what the file says.
function Get-Open { "$(docker compose exec -T -u node paperclip curl -s --noproxy '*' http://way-out:8118/sites)" }
function Test-Open { $now = Get-Open; if ($now -notmatch '"sites"') { return $false }; $real = @(($now | ConvertFrom-Json).sites); ($real -join ' ') -eq ($sites -join ' ') }
$ok = Test-Open
if (-not $ok) { # a gate from before this command reads its list only when it starts
  docker compose restart way-out
  foreach ($try in 1..20) { Start-Sleep -Seconds 1; $ok = Test-Open; if ($ok) { break } }
}
if (-not $ok) { throw "The gate does not show the new list. The old one is saved as sites.json.before. Send Claude this line." }
Write-Host "`nDone. The gate now reads $($sites.Count) sites." -ForegroundColor Green
$new = @($sites | Where-Object { $before -notcontains $_ })
if ($new) { Write-Host "New: $($new -join ', '). Tell the agent that asked, in a comment on its task, so it tries again." }
