#!/bin/bash
# One slow, capped way out to the approved source sites, and a guard that refuses every other way.
cat > /usr/local/bin/roots-fetch <<'PY'
#!/usr/bin/python3 -I
import fcntl, json, os, re, subprocess, sys, tempfile, time, urllib.parse, urllib.robotparser
GAP, PER_HOST, TOTAL, MAX_BYTES, AGENT = 15, 10, 30, 3000000, 'RootsPlantResearch'
STATE, SCHEME = '/var/lib/roots-fetch.json', 'https'
def stop(s, host, why):
    s['stopped'][host] = why
    save(s)
    sys.exit('STOPPED %s for the rest of this wake: %s' % (host, why))
def save(s):
    with open(STATE, 'w') as f: json.dump(s, f)
def get(s, url, gap):
    host = urllib.parse.urlsplit(url).netloc
    if host in s['stopped']: sys.exit('STOPPED %s: %s' % (host, s['stopped'][host]))
    if s['count'].get(host, 0) >= PER_HOST or sum(s['count'].values()) >= TOTAL:
        sys.exit('LIMIT reached for %s. Leave it for a later wake.' % host)
    time.sleep(max(0, min(gap, s['last'].get(host, 0) + gap - time.time())))
    s['count'][host] = s['count'].get(host, 0) + 1
    s['last'][host] = time.time()
    save(s)
    d = tempfile.mkdtemp()
    r = subprocess.run(['curl', '-q', '-sS', '--max-time', '40', '--max-filesize', str(MAX_BYTES), '-A', AGENT,
        '-o', d + '/b', '-w', '%{http_code} %{redirect_url}', '--', url], capture_output=True, text=True)
    s['last'][host] = time.time()
    save(s)
    if r.returncode == 63: sys.exit('TOO LARGE: ' + url)
    if r.returncode: stop(s, host, 'no answer (%s)' % r.stderr.strip()[:150])
    code, _, to = r.stdout.partition(' ')
    body = open(d + '/b', 'rb').read() if os.path.exists(d + '/b') else b''
    if int(code) in (401, 403, 406, 418, 429) or int(code) >= 500: stop(s, host, 'it answered ' + code)
    if len(body) < 60000 and re.search(rb'captcha|cf-chl|unusual traffic|access denied|too many requests', body, re.I):
        stop(s, host, 'it showed a robot check')
    return int(code), to.strip(), body
def allowed(s, url):
    host = urllib.parse.urlsplit(url).netloc
    if host not in s['robots']:
        code, to, body = get(s, '%s://%s/robots.txt' % (SCHEME, host), GAP)
        s['robots'][host] = body.decode('utf-8', 'replace') if code == 200 and b'<html' not in body[:500].lower() else ''
        save(s)
    p = urllib.robotparser.RobotFileParser()
    p.parse(s['robots'][host].splitlines())
    if not p.can_fetch(AGENT, url): sys.exit('REFUSED: robots.txt of %s does not allow %s' % (host, url))
    gap = max(GAP, float(p.crawl_delay(AGENT) or 0))
    if gap > 90: sys.exit('REFUSED: %s asks for %d seconds between visits' % (host, gap))
    return gap
def main(a):
    lock = open(STATE + '.lock', 'w')
    fcntl.flock(lock, fcntl.LOCK_EX)
    s = {'count': {}, 'last': {}, 'stopped': {}, 'robots': {}, 'saved': {}}
    if os.path.exists(STATE): s = json.load(open(STATE))
    if a[0] == '--count': return print(json.dumps({'count': s['count'], 'stopped': s['stopped']}))
    if a[0] == '--stop':
        s['stopped'][a[1]] = 'still resting from an earlier wake'
        return save(s)
    url, out = a
    if url in s['saved']: return print('ALREADY FETCHED: ' + s['saved'][url])
    first = url
    for _ in range(4):
        if urllib.parse.urlsplit(url).scheme != SCHEME: sys.exit('REFUSED: not https: ' + url)
        code, to, body = get(s, url, allowed(s, url))
        if not (300 <= code < 400 and to): break
        url = to
    else: sys.exit('REFUSED: too many redirects')
    with open(out, 'wb') as f: f.write(body)
    if code == 200: s['saved'][first] = out
    save(s)
    print(json.dumps({'status': code, 'url': url, 'bytes': len(body), 'file': out}))
if __name__ == '__main__': main(sys.argv[1:])
PY
cat > /usr/local/bin/roots-guard <<'PY'
#!/usr/bin/python3 -I
import json, re, sys
d = json.load(sys.stdin)
c = str((d.get('tool_input') or {}).get('command', '')).strip()
OK = r"roots-fetch (--count|--stop [\w.-]+|'https://[^'\s]+' [\w./-]+)"
OUT = r'https?:|ftp:|curl|wget|urllib|requests|http\.|httpx|socket|/dev/tcp|\bnc\b|git\b|npm|npx|node|pip|perl|ruby|php'
BAD = OUT + r'|openssl|ssh|telnet|roots-|settings|\.claude|/usr/local|base64|eval|exec|\bat\b|cron'
if d.get('tool_name') in ('WebFetch', 'Agent', 'Task') or not re.fullmatch(OK, c) and re.search(BAD, c, re.I):
    print('Only roots-fetch may contact a website here.', file=sys.stderr)
    sys.exit(2)
PY
chmod 755 /usr/local/bin/roots-fetch /usr/local/bin/roots-guard
mkdir -p /root/.claude /var/lib
cat > /root/.claude/settings.json <<'J'
{"hooks":{"PreToolUse":[{"matcher":"Bash|WebFetch|Agent|Task","hooks":[{"type":"command","command":"/usr/local/bin/roots-guard"}]}]}}
J
