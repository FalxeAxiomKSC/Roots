#!/bin/sh
# Runs once, inside the company's container, before Paperclip is opened. Loads everything asleep.
set -e
if [ -e /company/.set-up ]; then echo "This company is already set up."; exit 1; fi

cp -r /start/company/. /company/
mv /company/way-out/* /way-out/ && rmdir /company/way-out
mkdir -p /paperclip/.claude /paperclip/plugins/company-rules/node_modules/@paperclipai
cp -r /rules/paperclip/company-rules/package.json /rules/paperclip/company-rules/src /paperclip/plugins/company-rules/
ln -s /app/packages/plugins/sdk /paperclip/plugins/company-rules/node_modules/@paperclipai/plugin-sdk
sed 's#/paperclip/file-locks/#/rules/file-locks/#g' /rules/paperclip/container-settings.json > /paperclip/.claude/settings.json
chown -R node:node /company /way-out /paperclip
# Files that come from a Windows folder all look executable, which git would take for changes.
for repo in /company/*/.git; do gosu node git -C "${repo%/.git}" reset -q --hard; done

cd /app
gosu node node --import ./server/node_modules/tsx/dist/loader.mjs server/dist/index.js > /tmp/server.log 2>&1 &
server=$!
export PAPERCLIP_API_URL=http://127.0.0.1:3100
for _ in $(seq 90); do curl -sf --noproxy '*' $PAPERCLIP_API_URL/api/health > /dev/null && break; sleep 1; done
gosu node node /rules/paperclip/move-company/move.mjs load /start/export /start/options.json /company/map.json || { tail -20 /tmp/server.log; exit 1; }
curl -sf --noproxy '*' -X POST -H 'content-type: application/json' \
  -d '{"packageName":"/paperclip/plugins/company-rules","isLocalPath":true}' $PAPERCLIP_API_URL/api/plugins/install > /dev/null
kill $server; wait $server 2> /dev/null || true
touch /company/.set-up
echo "Set up. Everything is asleep."
