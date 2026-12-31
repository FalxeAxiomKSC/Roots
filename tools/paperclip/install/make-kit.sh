#!/bin/sh
# Gathers everything the owner's PC needs into one folder.
# usage: make-kit.sh <board export> <private folder: HANDBOOK.md, options.json, sites.json and more> <product id> <new kit folder>
set -e
export_dir=$1; private=$2; product=$3; kit=$4; here=$(cd "$(dirname "$0")/.." && pwd)
[ -e "$kit" ] && { echo "$kit exists already"; exit 1; }
mkdir -p "$kit/start/export" "$kit/rules/paperclip"
node "$here/move-company/pack.mjs" "$export_dir" "$kit/start/company" "$product"
for part in agents playbooks goals tasks; do cp "$export_dir/$part.jsonl" "$kit/start/export/"; done
for part in plan-gate company-rules move-company way-out screens install company-review container-settings.json; do cp -r "$here/$part" "$kit/rules/paperclip/"; done
cp -r "$here/../usage-guard" "$here/../file-locks" "$kit/rules/"
cp "$here/install/compose.yml" "$here/install/install.ps1" "$here/install/preview.ps1" "$here/install/update.ps1" "$here/install/update.cmd" "$kit/"
mkdir -p "$kit/.claude/skills/company-review"; cp "$here/company-review/SKILL.md" "$kit/.claude/skills/company-review/"; cp "$here/company-review/review.ps1" "$kit/"
cp "$here/install/README.md" "$kit/START-HERE.md"
for file in "$private"/*; do
  case $(basename "$file") in
    options.json) cp "$file" "$kit/start/" ;;
    sites.json|preview-parts.txt) cp "$file" "$kit/" ;;
    *) cp -r "$file" "$kit/rules/" ;;
  esac
done
echo "Kit ready: $kit"
