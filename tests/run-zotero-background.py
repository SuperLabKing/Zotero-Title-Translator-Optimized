"""Isolated headless Zotero runtime test. Never opens the user's profile."""
from pathlib import Path
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from datetime import datetime, timedelta, timezone
import argparse, json, os, socket, subprocess, threading, time, zipfile

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--app', default=r'D:\Applications\C-OfficeSoftware\Zotero\zotero.exe')
parser.add_argument('--work', required=True)
args = parser.parse_args()
work = Path(args.work).resolve()
work.mkdir(parents=True, exist_ok=True)
profile = work / 'profile'
if profile.exists():
    raise SystemExit('Use a new isolated --work directory; refusing to reuse any existing profile')
(profile / 'extensions').mkdir(parents=True)
data = work / 'data'; data.mkdir()
state = {'total': 6, 'calls': 0, 'failNext': 0, 'feedChecks': 0}
class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def send(self, value, content_type='application/json', status=200):
        body = value.encode() if isinstance(value, str) else json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status); self.send_header('Content-Type', content_type); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        if self.path == '/control': return self.send(state)
        if self.path == '/feed':
            state['feedChecks'] += 1
            entries = []
            for n in range(1, state['total'] + 1):
                title = f'fixture-{n} English research paper' if n != 6 else 'fixture-6 中文研究文献标题测试'
                date = (datetime.now(timezone.utc) - timedelta(days={2: 3, 3: 7, 4: 30, 5: 90}.get(n, 0))).strftime('%a, %d %b %Y %H:%M:%S GMT')
                entries.append(f'<item><guid isPermaLink="false">urn:test:{n}</guid><title>{title}</title><link>http://127.0.0.1/paper/{n}</link><pubDate>{date}</pubDate><description>Local test only</description></item>')
            return self.send('<rss version="2.0"><channel><title>Local fixture</title><link>http://127.0.0.1/</link><description>Test</description>' + ''.join(entries) + '</channel></rss>', 'application/rss+xml; charset=utf-8')
        self.send({}, status=404)
    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or '{}')
        if self.path == '/control': state.update(payload); return self.send(state)
        if self.path == '/v1/chat/completions':
            state['calls'] += 1
            instruction = payload['messages'][0]['content']
            state['natural'] = all(term in instruction for term in (
                '中文学术标题', '调控基因组学', '药物反应预测框架', '组织再生的细胞起源'))
            state['custom'] = instruction.startswith('TEST_TITLE_ONLY') and '调控基因组学' not in instruction
            state['example'] = instruction.count('TEST_EXAMPLE') == 1 and '调控基因组学' not in instruction
            state['thinking'] = payload.get('thinking')
            if state.pop('truncateNext', False):
                return self.send({'choices': [{'finish_reason': 'length', 'message': {'content': '不能保存的半句'}}]})
            if state.pop('mixedNext', False):
                return self.send({'choices': [{'finish_reason': 'stop', 'message': {'content': '<think>模拟思考</think>有效中文译题'}}]})
            if state['failNext']:
                state['failNext'] -= 1; return self.send({'error': {'message': 'Local simulated failure'}}, status=500)
            return self.send({'choices': [{'message': {'content': '本地模拟研究标题译文'}}]})
        self.send({}, status=404)
server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f'http://127.0.0.1:{server.server_port}'
prefs = {
    'extensions.zotero.useDataDir': True, 'extensions.zotero.dataDir': str(data),
    'extensions.zotero.firstRun2': False, 'extensions.zotero.firstRun.skipFirefoxProfileAccessCheck': True,
    'extensions.zotero.sync.autoSync': False, 'extensions.zotero.httpServer.enabled': False,
    'extensions.zotero.titleTranslator.rssBackfillEnabled': False,
    'extensions.zotero.titleTranslator.libraryBackfillEnabled': False,
    'extensions.zotero.titleTranslator.rssFixedRefreshEnabled': False,
    'extensions.zotero.titleTranslator.showCompletionNotification': False,
    'extensions.zttTest.base': base, 'extensions.zttTest.output': str(work / 'phase1.json'),
    'extensions.autoDisableScopes': 0, 'extensions.enabledScopes': 15,
    'extensions.startupScanScopes': 15, 'extensions.sideloadScopes': 15,
    'extensions.logging.enabled': True,
    'browser.dom.window.dump.enabled': True,
    'extensions.zotero.streaming.enabled': False,
    'extensions.zoteroWinWordIntegration.skipInstallation': True,
    'extensions.zoteroOpenOfficeIntegration.skipInstallation': True,
    'devtools.debugger.remote-enabled': True, 'devtools.chrome.enabled': True,
    'devtools.debugger.prompt-connection': False, 'devtools.debugger.force-local': True,
    'app.update.auto': False, 'app.update.enabled': False, 'extensions.update.enabled': False,
    'toolkit.telemetry.enabled': False, 'datareporting.policy.dataSubmissionEnabled': False,
}
(profile / 'user.js').write_text('\n'.join(f'user_pref({json.dumps(k)}, {json.dumps(v)});' for k,v in prefs.items()), encoding='utf-8')
xpi = ROOT / ('dist/zotero-title-translator-' + json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))['version'] + '.xpi')
env = dict(os.environ, MOZ_HEADLESS='1', MOZ_NO_REMOTE='1')
launcher = work / 'runner.xhtml'
launcher.write_text(r'''<?xml version="1.0"?>
<window xmlns="http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul" onload="launchTest()">
<script><![CDATA[
async function launchTest() {
    const { Zotero } = ChromeUtils.importESModule('chrome://zotero/content/zotero.mjs');
    globalThis.Zotero = Zotero;
    const output = OUTPUT_PATH;
    try {
        await IOUtils.writeJSON(output, {stage: 'launcher loaded'});
        while (!Zotero.initializationPromise) await new Promise(resolve => setTimeout(resolve, 100));
        await Zotero.initializationPromise;
        const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
        if (!await AddonManager.getAddonByID('zotero-title-translator@zhouyi654.github.io')) {
            const file = Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile);
            file.initWithPath(XPI_PATH);
            const install = await AddonManager.getInstallForFile(file);
            if (install.error) throw new Error('XPI validation error ' + install.error + ': ' + Services.console.getMessageArray().slice(-30).map(m => m.message).join('\n'));
            await install.install();
        }
        Services.scriptloader.loadSubScript(DRIVER_URI, globalThis);
        startup();
    } catch (error) { await IOUtils.writeJSON(output, {passed: false, error: String(error), stack: error.stack}); }
}
]]></script></window>'''.replace('OUTPUT_PATH', json.dumps(str(work / 'launcher.json'))).replace('XPI_PATH', json.dumps(str(xpi))).replace('DRIVER_URI', json.dumps((ROOT / 'tests/runtime-driver.js').as_uri())), encoding='utf-8')
results = []
for phase in (1, 2):
    output = work / f'phase{phase}.json'
    if phase == 2:
        # Stop overriding app-written preferences on the second real process start.
        (profile / 'user.js').write_text('user_pref("extensions.zttTest.output", ' + json.dumps(str(output)) + ');', encoding='utf-8')
    with (work / f'console{phase}.txt').open('w', encoding='utf-8') as log:
        with socket.socket() as reserve:
            reserve.bind(('127.0.0.1', 0)); debug_port = reserve.getsockname()[1]
        proc = subprocess.Popen([args.app, '-no-remote', '-profile', str(profile), '-headless', '-ZoteroDebugText', '-start-debugger-server', str(debug_port)], env=env, stdout=log, stderr=log, creationflags=subprocess.CREATE_NO_WINDOW)
        print(f'phase {phase}: isolated process {proc.pid}, headless, mock server localhost', flush=True)
        try:
            conn = None
            for tick in range(50):
                try: conn = socket.create_connection(('127.0.0.1', debug_port), timeout=2); break
                except OSError: time.sleep(1)
            if conn is None: raise RuntimeError('Local isolated debugger did not start')
            conn.settimeout(30)
            def packet():
                size = b''
                while not size.endswith(b':'): size += conn.recv(1)
                count = int(size[:-1]); body = b''
                while len(body) < count: body += conn.recv(count-len(body))
                return json.loads(body)
            def request(payload):
                body = json.dumps(payload).encode(); conn.sendall(str(len(body)).encode()+b':'+body)
                while True:
                    value = packet()
                    if value.get('from') == payload['to']: return value
            greeting = packet()
            target = request({'to': greeting['from'], 'type': 'getProcess', 'id': 0})
            if 'processDescriptor' in target:
                target = request({'to': target['processDescriptor']['actor'], 'type': 'getTarget'})
            print('Local isolated debugger connected', flush=True)
            console = (target.get('form') or target.get('process') or target.get('target') or {}).get('consoleActor')
            if not console: raise RuntimeError('No isolated browser console actor')
            code = launcher.read_text(encoding='utf-8').split('<![CDATA[',1)[1].split(']]>',1)[0]
            response = request({'to': console, 'type': 'evaluateJSAsync', 'text': code + '\nlaunchTest();'})
            print('background test dispatched: ' + json.dumps(response), flush=True)
            evaluation = packet()
            print('Evaluation dispatched' if not evaluation.get('hasException') else json.dumps(evaluation), flush=True)
            for tick in range(180):
                if output.exists():
                    try: result = json.loads(output.read_text(encoding='utf-8'))
                    except (ValueError, OSError): result = {}
                    if 'passed' in result:
                        results.append(result); print(json.dumps(result, ensure_ascii=False), flush=True); break
                launch_result = work / 'launcher.json'
                if launch_result.exists():
                    launch_status = json.loads(launch_result.read_text(encoding='utf-8'))
                    if launch_status.get('passed') is False:
                        result = launch_status; print(json.dumps(result, ensure_ascii=False), flush=True); break
                if proc.poll() is not None: raise RuntimeError(f'Isolated Zotero exited: {proc.returncode}')
                time.sleep(1)
            else: raise TimeoutError('Isolated Zotero did not finish in 180 seconds')
        finally:
            # Only this exact isolated process is stopped; the user's Zotero is untouched.
            proc.terminate()
            try: proc.wait(timeout=10)
            except subprocess.TimeoutExpired: proc.kill(); proc.wait()
    if not result.get('passed'): break
(work / 'server-counts.json').write_text(json.dumps(state), encoding='utf-8')
server.shutdown()
if len(results) != 2 or not all(r.get('passed') for r in results): raise SystemExit(1)
print('All isolated Zotero runtime checks passed.', flush=True)
