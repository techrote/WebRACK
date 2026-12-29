#!/usr/bin/env python3
"""Adversarial main-rack lifecycle tests using an explicitly injected adapter.

The test replaces only binary.js in this browser context. It uses actual native
Web Audio and the actual app/panel/RackAudio code, but DOES NOT execute a Windows
plugin. Genuine binary evidence is produced separately by probe_lab.py.
"""
import argparse
import datetime
import functools
import hashlib
import json
import subprocess
import tempfile
import threading
import traceback
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
COMMIT = 'e6e262b3c3b6f2ed23ea7d1e49f29018e6b71a82'
ARCHIVE = 'f8f3646c62c9ae4ca34b2ffcb0d05055f3d22325aced37955d4713f47d52aed4'
ADAPTER = r'''
export const BINARY_CANDIDATE = Object.freeze({commit: 'e6e262b3c3b6f2ed23ea7d1e49f29018e6b71a82', runtimeSha256: 'f8f3646c62c9ae4ca34b2ffcb0d05055f3d22325aced37955d4713f47d52aed4'});
export function binaryCapabilities() { return {available: true, missing: []}; }
window.__fixtureGuest = {instances: [], parameterThrows: false, deferCapture: false};
export class EmulatedVST {
  constructor({onStatus}) {
    this.onStatus = onStatus; this.node = null; this.disposed = false;
    this.calls = []; this.metrics = {bufferingFrames: 4096, stream: {underrunBlocks: 0}};
    this.index = window.__fixtureGuest.instances.push(this) - 1;
  }
  async boot() {
    this.onStatus({state: 'initializing', reason: 'Injected lifecycle fixture awaiting release'});
    await new Promise(resolve => { this.releaseBoot = resolve; });
    this.bootSettled = true;
    if (this.disposed) throw Error('Injected cancelled boot');
    this.onStatus({state: 'ready', reason: 'Injected lifecycle fixture released'});
  }
  async load() {
    return {name: 'Injected lifecycle fixture', latency: 0, params: [{name: 'Gain', value: .2}]};
  }
  async createAudioNode(context) {
    this.node = context.createGain(); this.node.gain.value = .02;
    this.oscillator = context.createOscillator(); this.oscillator.frequency.value = 440;
    this.oscillator.connect(this.node); this.oscillator.start();
    this.onStatus({state: 'active', reason: 'Injected source created; application must still attach it'});
    return this.node;
  }
  parameter(index, value) {
    this.calls.push({kind: 'parameter', index, value});
    if (window.__fixtureGuest.parameterThrows) throw Error('Injected parameter acknowledgement failure');
  }
  note(note, on, velocity, options) { this.calls.push({kind: 'note', note, on, velocity, options}); }
  allNotesOff() { this.calls.push({kind: 'panic'}); }
  async restoreParameters(values) { this.calls.push({kind: 'restoreParameters', values}); }
  async setState(bytes) { this.calls.push({kind: 'setState', bytes: [...bytes]}); }
  async getState() {
    if (window.__fixtureGuest.deferCapture) return new Promise(resolve => { this.releaseCapture = () => resolve(Uint8Array.of(7, 8, 9)); });
    return Uint8Array.of(1, 2, 3);
  }
  dispose() {
    if (this.disposed) return; this.disposed = true;
    try { this.oscillator?.stop(); } catch {}
    this.oscillator?.disconnect(); this.node?.disconnect(); this.node = null;
    this.onStatus({state: 'disabled', reason: 'Injected adapter disposed'});
  }
}
'''


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        super().end_headers()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=ROOT)
    parser.add_argument('--executable')
    parser.add_argument('--output', type=Path, default=Path('evidence/rack/plugin-panel-fixture.json'))
    args = parser.parse_args()
    root = args.root.resolve()
    output = args.output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=root))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    paths = [root / 'src/app.js', root / 'src/audio.js', root / 'src/dsp/core.js', root / 'src/dsp/worklet.js', root / 'src/runtime/plugin-rack-panel.js', root / 'src/runtime/external-devices.js']
    hashes = lambda: {str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}
    report = {'scope': 'Injected binary adapter lifecycle fixture; actual native Web Audio and application UI; no Windows or emulated DSP execution',
              'evaluatedAtUTC': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'sourceCommit': subprocess.check_output(['git', '-C', str(root), 'rev-parse', 'HEAD'], text=True).strip(),
              'workingTreeChangesAtStart': subprocess.check_output(['git', '-C', str(root), 'status', '--porcelain', '--', *[str(p.relative_to(root)) for p in paths]], text=True).splitlines(),
              'sourceFilesSha256': hashes(), 'fixtureSha256': hashlib.sha256(ADAPTER.encode()).hexdigest(),
              'checks': [], 'pageErrors': []}
    failure = None
    installed = False

    def check(name, passed, detail=None):
        report['checks'].append({'name': name, 'passed': bool(passed), 'detail': detail})
        print(('PASS ' if passed else 'FAIL ') + name, flush=True)
        if not passed:
            raise AssertionError(name)

    with tempfile.TemporaryDirectory(prefix='webrack-plugin-panel-') as temp, sync_playwright() as playwright:
        options = {'headless': True, 'args': ['--no-sandbox', '--autoplay-policy=no-user-gesture-required']}
        if args.executable:
            options['executable_path'] = args.executable
        browser = playwright.chromium.launch(**options)
        report['browserVersion'] = browser.version
        page = browser.new_page(viewport={'width': 1440, 'height': 1080})
        page.set_default_timeout(12000)
        page.on('pageerror', lambda error: report['pageErrors'].append(str(error)))
        page.route('**/src/backends/binary.js', lambda route: route.fulfill(status=200, content_type='text/javascript', body=ADAPTER))

        def receipt(route):
            route.fulfill(status=200 if installed else 404, content_type='application/json', body=json.dumps({'commit': COMMIT, 'archiveSha256': ARCHIVE} if installed else {'error': 'Deliberate missing-runtime fixture'}))

        page.route('**/optional/vstloader/webrack-receipt.json', receipt)
        start = page.get_by_role('button', name='Start Windows instrument', exact=True)
        stop = page.get_by_role('button', name='Stop Windows instrument', exact=True)
        capture = page.get_by_role('button', name='Capture plugin state', exact=True)
        diagnostic = lambda: page.evaluate('window.__webrackDiagnostics()')
        project = lambda: diagnostic()['project']
        instances = lambda: page.evaluate('window.__fixtureGuest.instances.length')

        def open_bay():
            if not page.locator('#drawer').evaluate('(n) => n.open'):
                page.locator('[data-drawer=binary]').click()

        def close_bay():
            if page.locator('#drawer').evaluate('(n) => n.open'):
                page.locator('#close-drawer').click()

        def launch():
            open_bay()
            before = instances()
            start.click()
            page.wait_for_function('n => window.__fixtureGuest.instances.length === n + 1', arg=before)
            page.wait_for_function('n => !!window.__fixtureGuest.instances[n].releaseBoot', arg=before)
            return before

        def release(index):
            page.evaluate('n => window.__fixtureGuest.instances[n].releaseBoot()', index)

        def ready():
            page.wait_for_function("window.__webrackDiagnostics().binary.state === 'active'")

        try:
            page.goto(f'http://127.0.0.1:{server.server_port}/')
            open_bay()
            page.wait_for_function("window.__webrackDiagnostics().binary?.state === 'missing'")
            check('missing runtime requires explicit installation', start.is_disabled() and instances() == 0)
            installed = True
            close_bay(); open_bay()
            page.wait_for_function("window.__webrackDiagnostics().binary?.runtimeInstalled === true")
            check('reopening the idle bay detects a newly installed receipt', not start.is_disabled())

            old = launch()
            check('booting adapter cannot capture state or play test notes', capture.is_disabled() and page.get_by_role('button', name='Play test C3', exact=True).is_disabled())
            stop.click()
            page.wait_for_function("window.__webrackDiagnostics().binary.state === 'disabled'")
            current = launch()
            release(old)
            page.wait_for_function('n => window.__fixtureGuest.instances[n].bootSettled', arg=old)
            check('late cancelled boot cannot overwrite a newer initializing instance', diagnostic()['binary']['state'] == 'initializing' and not any(n.get('backend') == 'boxedwine' for n in project()['nodes']))
            release(current); ready()
            saved_id = diagnostic()['binary']['deviceId']
            check('newer instance attaches to the actual selected graph', any(b['id'] == saved_id and b['binding']['state'] == 'active' and b['binding']['attached'] for b in diagnostic()['engine']['bindings']) and page.evaluate('n => window.__fixtureGuest.instances[n].disposed', old))

            close_bay()
            page.locator('[data-editor=automation]').click()
            page.get_by_role('button', name='Add lane', exact=True).click()
            before_transaction = project()
            attempted = page.evaluate('''id => {
              const dispatchValue = (selector, value, event='change') => {
                const node=document.querySelector(selector); node.value=value;
                node.dispatchEvent(new Event(event,{bubbles:true})); return node.value;
              };
              document.querySelector(`.module[data-node-id="${id}"] .module-switch`).click();
              const tempo=dispatchValue('#tempo','137'), name=dispatchValue('#project-name','Rejected race title');
              const cutoff=dispatchValue('[data-node="f1"][data-param="cutoff"]','9999','input');
              const preset=dispatchValue('.module[data-node-id="s1"] .module-preset','1');
              document.querySelector('.module[data-node-id="s1"] [aria-label^="Collapse or expand"]').click();
              document.querySelector('[data-editor=steps]').click();
              document.querySelector('[aria-label="Toggle step 1"]').click();
              dispatchValue('[aria-label="MIDI pitch step 1"]','70');
              const pitch=document.querySelector('[aria-label="MIDI pitch step 1"]').value;
              document.querySelector('[data-editor=piano]').click(); document.querySelector('.piano-cell').click();
              document.querySelector('[data-editor=automation]').click();
              const automation=dispatchValue('[aria-label="f1 cutoff automation step 1"]','7777','input');
              [...document.querySelectorAll('#editor button')].find(n=>n.textContent==='Disable lane').click();
              [...document.querySelectorAll('#editor button')].find(n=>n.textContent==='Remove').click();
              dispatchValue('[aria-label="Automation target"]','f1|q');
              [...document.querySelectorAll('#editor button')].find(n=>n.textContent==='Add lane').click();
              document.querySelector('[data-view=graph]').click();
              document.querySelector('[data-graph-node="seq"] .node-handle').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
              document.querySelector('[data-view=front]').click();
              document.querySelector('[data-drawer=binary]').click();
              const plugin=dispatchValue('[data-plugin-param="p0"]','.9','input');
              return {tempo,name,cutoff,preset,pitch,automation,plugin,status:document.querySelector('#status').textContent,panelStatus:document.querySelector('#binary-panel .external-status').textContent};
            }''', saved_id)
            page.wait_for_function('id => window.__webrackDiagnostics().project.nodes.find(n => n.id === id).enabled === false', arg=saved_id)
            expected_transaction = json.loads(json.dumps(before_transaction))
            next(n for n in expected_transaction['nodes'] if n['id'] == saved_id)['enabled'] = False
            check('staging rejects pattern, automation, preset and layout edits without changing the selected project', project() == expected_transaction)
            check('rejected tempo, name and parameter inputs restore their displayed saved values',
                  float(attempted['tempo']) == before_transaction['tempo']
                  and attempted['name'] == before_transaction['name']
                  and float(attempted['cutoff']) == next(n for n in before_transaction['nodes'] if n['id'] == 'f1')['params']['cutoff']
                  and attempted['preset'] == ''
                  and float(attempted['automation']) == before_transaction['automation'][0]['values'][0]
                  and float(attempted['plugin']) == next(n for n in before_transaction['nodes'] if n['id'] == saved_id)['params']['p0']
                  and 'not applied' in attempted['panelStatus'], attempted)
            open_bay(); stop.click()
            muted = launch(); release(muted); ready()
            close_bay()
            page.wait_for_function('id => window.__webrackDiagnostics().engine.stats.nodes?.find(n => n.id === id)?.peak === 0', arg=saved_id)
            check('stopped and restarted disabled instrument remains muted in the actual graph', next(n for n in project()['nodes'] if n['id'] == saved_id)['enabled'] is False and 'DEVICE MUTED' in page.locator(f'[data-node-id="{saved_id}"] .backend-badge').inner_text())

            page.locator(f'.module[data-node-id="{saved_id}"] .module-switch').click()
            page.wait_for_function('id => window.__webrackDiagnostics().engine.bindings.find(n => n.id === id)?.binding?.state === "active"', arg=saved_id)
            page.evaluate('window.__fixtureGuest.parameterThrows = true')
            parameter = page.locator(f'[data-node="{saved_id}"][data-param="p0"]')
            parameter.fill('0.7'); parameter.dispatch_event('input'); parameter.dispatch_event('change')
            page.wait_for_function('id => window.__webrackDiagnostics().engine.bindings.find(n => n.id === id)?.binding?.state === "failed"', arg=saved_id)
            check('parameter failure disposes audio and preserves an explicitly failed saved device', page.evaluate('n => window.__fixtureGuest.instances[n].disposed', muted) and 'FAILED' in page.locator(f'[data-node-id="{saved_id}"] .backend-badge').inner_text() and next(n for n in project()['nodes'] if n['id'] == saved_id)['params']['p0'] == .7)

            page.evaluate('window.__fixtureGuest.parameterThrows = false')
            capturing = launch(); release(capturing); ready()
            page.evaluate('window.__fixtureGuest.deferCapture = true')
            capture.click()
            page.wait_for_function('n => !!window.__fixtureGuest.instances[n].releaseCapture', arg=capturing)
            stop.click()
            page.evaluate('n => window.__fixtureGuest.instances[n].releaseCapture()', capturing)
            page.wait_for_timeout(80)
            check('late state capture after Stop cannot overwrite saved state or status', 'opaqueStateBase64' not in next(n for n in project()['nodes'] if n['id'] == saved_id)['state'] and diagnostic()['binary']['state'] == 'disabled' and 'Captured' not in page.locator('#binary-panel .external-status').inner_text())

            final = launch()
            close_bay(); page.locator('#stop').click()
            page.wait_for_function("window.__webrackDiagnostics().engine.state === 'closed'")
            release(final)
            page.wait_for_function('n => window.__fixtureGuest.instances[n].bootSettled', arg=final)
            check('main Stop fences a late guest boot and leaves controls operable', diagnostic()['engine']['state'] == 'closed' and not page.locator('#play').is_disabled() and page.locator('#stop').is_disabled() and page.evaluate('n => window.__fixtureGuest.instances[n].disposed', final))

            preserved = project()
            retained = next(n for n in preserved['nodes'] if n['id'] == saved_id)
            retained['enabled'] = False; retained['state']['opaqueStateBase64'] = 'AQID'
            imported = Path(temp) / 'retained.json'; imported.write_text(json.dumps(preserved))
            count = instances()
            page.locator('#file').set_input_files(imported)
            page.wait_for_function('id => window.__webrackDiagnostics().project.nodes.find(n => n.id === id)?.state?.opaqueStateBase64 === "AQID"', arg=saved_id)
            check('import preserves disabled opaque state without starting an adapter', instances() == count and diagnostic()['engine']['state'] == 'closed' and 'DEVICE MUTED' in page.locator(f'[data-node-id="{saved_id}"] .backend-badge').inner_text())
            check('no uncaught page errors', not report['pageErrors'], report['pageErrors'])
            report['sourceFilesUnchanged'] = hashes() == report['sourceFilesSha256']
            report['passed'] = True
        except Exception:
            failure = traceback.format_exc(); report['failure'] = failure; report['passed'] = False
            try:
                report['lastDiagnostics'] = diagnostic()
            except Exception:
                pass
        finally:
            browser.close()
    server.shutdown()
    output.write_text(json.dumps(report, indent=2))
    if failure:
        print(failure, flush=True)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
