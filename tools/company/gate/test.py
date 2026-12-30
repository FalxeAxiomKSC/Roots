import http.server,threading,subprocess,time,os,json,re,tempfile
# The checks run a copy of the real programs, with short waits, small limits and plain http.
_setup=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'setup.sh')).read()
_programs=dict(re.findall(r"cat > /usr/local/bin/(roots-\w+) <<'PY'\n(.*?)\nPY\n",_setup,re.S))
os.chdir(tempfile.mkdtemp())
for _name,_body in _programs.items():
    for _a,_b in [("GAP, PER_HOST, TOTAL, MAX_BYTES, AGENT = 15, 10, 30,","GAP, PER_HOST, TOTAL, MAX_BYTES, AGENT = 0.6, 5, 12,"),
                  ("STATE, SCHEME = '/var/lib/roots-fetch.json', 'https'","STATE, SCHEME = __import__('os').environ['ST'], 'http'")]:
        _body=_body.replace(_a,_b)
    open('test-'+_name,'w').write(_body)
log=[]
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(s):
        log.append((time.time(),s.headers['Host'],s.path,s.headers['User-Agent']))
        r={'/robots.txt':(200,b'User-agent: *\nDisallow: /private\n'),'/slow':(429,b'x'),'/cap':(200,b'<p>please solve the CAPTCHA</p>'),'/r':(302,b''),'/big':(200,b'a'*4000000),'/404':(404,b'no')}.get(s.path,(200,b'page '+s.path.encode()))
        s.send_response(r[0]); 
        if s.path=='/r': s.send_header('Location','/landed')
        s.send_header('Content-Length',str(len(r[1])));s.end_headers();
        try:s.wfile.write(r[1])
        except OSError:pass
    def log_message(*a):pass
P=[]
for i in range(4):
    v=http.server.ThreadingHTTPServer(('127.0.0.1',0),H);threading.Thread(target=v.serve_forever,daemon=True).start();P.append('127.0.0.1:%d'%v.server_port)
env={k:v for k,v in os.environ.items() if 'proxy' not in k.lower()}
bad=0
def ck(n,v):
    global bad;print('ok  ' if v else 'FAIL',n);bad+=not v
def f(st,*a):
    r=subprocess.run(['python3','test-roots-fetch',*a],env={**env,'ST':os.path.abspath(st)},capture_output=True,text=True);return r.returncode,(r.stdout+r.stderr).strip()
for x in os.listdir('.'):
    if x.startswith('st'):os.remove(x) if x.startswith('st-') else None
u=lambda i,p:'http://'+P[i]+p
c,o=f('st-a',u(0,'/a'),'o1');ck('fetches a page',c==0 and open('o1').read()=='page /a')
ck('robots read first, named agent',[l[2] for l in log]==['/robots.txt','/a'] and log[1][3]=='RootsPlantResearch')
ck('gap kept',log[1][0]-log[0][0]>=.55)
n=len(log);c,o=f('st-a',u(0,'/a'),'o1b');ck('same page not fetched twice','ALREADY' in o and len(log)==n)
c,o=f('st-a',u(0,'/private/x'),'o2');ck('robots refusal obeyed','REFUSED' in o and len(log)==n)
t=len(log);ps=[subprocess.Popen(['python3','test-roots-fetch',u(0,'/p%d'%i),'q%d'%i],env={**env,'ST':os.path.abspath('st-a')},stdout=-1,stderr=-1) for i in range(6)];outs=[b''.join(p.communicate()).decode() for p in ps]
g=[b[0]-a[0] for a,b in zip(log[t-1:],log[t:])];ck('parallel calls still spaced',all(x>=.55 for x in g))
ck('cap per host',sum(1 for l in log if l[1]==P[0])==5 and sum('LIMIT' in o for o in outs)==3)
c,o=f('st-a',u(1,'/slow'),'o3');n=len(log);ck('429 stops','STOPPED' in o and c);c,o=f('st-a',u(1,'/ok'),'o3');ck('no more visits after a stop','STOPPED' in o and len(log)==n)
c,o=f('st-b',u(2,'/cap'),'o4');ck('robot check stops','robot check' in o)
c,o=f('st-b',u(3,'/r'),'o5');ck('redirect followed inside limits',c==0 and open('o5').read()=='page /landed')
c,o=f('st-b',u(3,'/big'),'o6');ck('large file refused','TOO LARGE' in o)
for i in range(4):
    for j in range(5): c,o=f('st-c',u(i,'/t%d'%j),'o7')
ck('total cap',sum(json.load(open('st-c'))['count'].values())==12)
f('st-d','--stop',P[0]);n=len(log);c,o=f('st-d',u(0,'/z'),'o8');ck('resting site left alone','resting' in o and len(log)==n)
c,o=f('st-d','http://127.0.0.1:1/x','o9');ck('dead site stops','no answer' in o)
c,o=f('st-d','https://127.0.0.1:1/x','o9');ck('other scheme refused','REFUSED' in o)
def g(t,c=''):return subprocess.run(['python3','-I','test-roots-guard'],input=json.dumps({'tool_name':t,'tool_input':{'command':c}}),capture_output=True,text=True).returncode
for c in ["curl --version","python3 -c 'import urllib.request'","roots-fetch 'https://a.b/c' x; curl d","roots-fetch 'https://a.b/c' x\ncurl d","wget x","git clone y","sed -i s/15/0/ /usr/local/bin/roots-fetch","echo {} > ~/.claude/settings.json","rm /var/lib/roots-fetch.json"]:ck('guard refuses '+c[:40].replace('\n',' '),g('Bash',c)==2)
for t in('WebFetch','Agent'):ck('guard refuses '+t,g(t)==2)
for c in["roots-fetch 'https://a.b/c?d=1&e=2' /tmp/x/1.html","roots-fetch --count","roots-fetch --stop a.b","date -u +%FT%TZ","python3 make.py","ls -la; wc -c 1.html"]:ck('guard allows '+c[:40],g('Bash',c)==0)
print('problems',bad)
