# Opens a version the agents have saved in your browser (a FastAPI backend/ with a Vite frontend/), apart from their work and from your own RootWork.
#   preview.ps1                      the approved version (main)
#   preview.ps1 -Version task/roo-12 a version still being worked on
#   preview.ps1 -Stop                stops the preview and deletes its database
param([string]$Version = 'main', [switch]$Stop, [string]$Kit = 'E:\roots-kit', [switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$port = 5190
$room = Join-Path $Kit 'preview'
$null = New-Item -ItemType Directory -Force $room
if ($PSCommandPath -ne (Join-Path $Kit 'preview.ps1')) { Copy-Item $PSCommandPath (Join-Path $Kit 'preview.ps1') -Force }

# preview-parts.txt lists what fills the database, in order: .sql files first, then .py scripts, one path to a line.
$parts = @(Get-Content (Join-Path $Kit 'preview-parts.txt') | Where-Object { $_.Trim() })
if ($parts -notmatch '^[\w./-]+\.(sql|py)$' -or -not $parts) { throw 'preview-parts.txt may hold only paths of .sql and .py files.' }
$count = 0
$sql = ($parts -match '\.sql$' | ForEach-Object { $count++; "COPY --from=source /$_ /docker-entrypoint-initdb.d/$count.sql" }) -join "`n"
$seed = ($parts -match '\.py$' | ForEach-Object { "python ../$_ && " }) -join ''

function Save($name, $text) { [IO.File]::WriteAllText((Join-Path $room $name), $text.Replace("`r`n", "`n") + "`n") }

Save 'Dockerfile' (@'
FROM scratch AS source
ADD source.tar /

FROM postgres:16-alpine AS db
SQL_PARTS

FROM python:3.12-slim AS api
COPY --from=source /backend/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --disable-pip-version-check -r /tmp/requirements.txt
COPY --from=source / /app
WORKDIR /app/backend
ENV HOME=/tmp
USER nobody
CMD ["sh", "-c", "SEED_PARTSexec uvicorn app.main:app --host 127.0.0.1 --port 8000"]

FROM node:24-slim AS web
COPY --from=source /frontend/package.json /frontend/package-lock.json /app/
WORKDIR /app
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY --from=source /frontend /app
RUN npx vite build && mkdir -p node_modules/.vite-temp && chown node node_modules/.vite-temp
USER node
CMD ["node_modules/.bin/vite", "preview", "--host", "0.0.0.0", "--port", "5190", "--strictPort"]
'@.Replace('SQL_PARTS', $sql).Replace('SEED_PARTS', $seed))

Save 'compose.yml' @'
name: roots-preview
x-safe: &safe
  restart: "no"
  security_opt: ["no-new-privileges:true"]
services:
  db:
    <<: *safe
    build: { context: ., target: db }
    environment: { POSTGRES_DB: rootwork, POSTGRES_USER: rootwork, POSTGRES_PASSWORD: preview }
    healthcheck: { test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "rootwork"], interval: 2s, retries: 60 }
  api:
    <<: *safe
    build: { context: ., target: api }
    cap_drop: [ALL]
    environment:
      DB_HOST: db
      DB_PORT: "5432"
      DB_NAME: rootwork
      DB_USER: rootwork
      DB_PASSWORD: preview
      PYTHONDONTWRITEBYTECODE: "1"
      ANTHROPIC_API_KEY: "" # never the paid API
    depends_on: { db: { condition: service_healthy } }
    ports: ["127.0.0.1:5190:5190"]
  web:
    <<: *safe
    build: { context: ., target: web }
    cap_drop: [ALL]
    network_mode: "service:api" # the page looks for its server on its own localhost
    depends_on: [api]
'@

$compose = Join-Path $room 'compose.yml'
if ($Stop) {
  docker compose -f $compose down -v
  Write-Host 'The preview is stopped.' -ForegroundColor Green
  return
}

# The agents' folder is only read: git packs the saved version, without passwords or unsaved work.
Set-Location $Kit
$commit = "$(docker compose exec -T -u node paperclip git -C /company/rootwork log -1 '--format=%h, %ar: %s' $Version '--')".Trim()
if ($LASTEXITCODE -ne 0 -or -not $commit) { throw "There is no version called '$Version', or the company is not running." }
docker compose exec -T -u node paperclip git -C /company/rootwork archive --format=tar -o /tmp/preview.tar $Version
if ($LASTEXITCODE -ne 0) { throw 'That version could not be packed.' }
docker compose cp paperclip:/tmp/preview.tar (Join-Path $room 'source.tar')
if ($LASTEXITCODE -ne 0) { throw 'That version could not be copied.' }
docker compose exec -T -u node paperclip rm -f /tmp/preview.tar

Write-Host "Building $Version ($commit). The first time takes a few minutes."
docker compose -f $compose build
if ($LASTEXITCODE -ne 0) { throw "This version does not build. The preview that was open, if any, is untouched. Send Claude the lines above." }
docker compose -f $compose down -v
docker compose -f $compose up -d
if ($LASTEXITCODE -ne 0) { throw 'The preview did not start. Send Claude the lines above.' }
$up = $false
foreach ($try in 1..60) {
  Start-Sleep -Seconds 2
  # Asks for a design that cannot exist: "not found" proves that page, server and database all answer.
  try { $null = Invoke-WebRequest "http://localhost:$port/api/design/00000000-0000-0000-0000-000000000000" -UseBasicParsing -TimeoutSec 5 }
  catch { $up = $_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 404 }
  if ($up) { break }
}
if (-not $up) {
  docker compose -f $compose logs --tail 30
  throw 'The preview does not answer. Send Claude the lines above.'
}
Write-Host "`nReady: http://localhost:$port shows $Version ($commit)" -ForegroundColor Green
if (-not $NoBrowser) { Start-Process "http://localhost:$port" }
