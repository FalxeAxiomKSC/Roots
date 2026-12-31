# Runs the company review. Everything after the name goes to review.mjs, for example: review.ps1 look
$kit = if ($env:ROOTS_KIT) { $env:ROOTS_KIT } else { 'E:\roots-kit' }
$room = Join-Path $kit 'review'
$null = New-Item -ItemType Directory -Force $room
$company = "$(docker compose -f (Join-Path $kit 'compose.yml') ps -q paperclip)".Trim()
if (-not $company) { Write-Host 'STOP: the company is not running.'; exit 1 }
# It shares only the company's network, to reach its database. The company's files and the rules are read-only here.
docker run --rm --network "container:$company" -u node --cap-drop ALL --entrypoint node `
  -v roots_home:/paperclip:ro -v "$(Join-Path $kit 'rules'):/rules:ro" -v "${room}:/review" `
  roots-paperclip /rules/paperclip/company-review/review.mjs @args
exit $LASTEXITCODE
