#!/usr/bin/env python3
"""Exercise real WebRACK controls and inspect their observable result.

Requires Python Playwright and a matching installed browser; no dependency
installation or downloads are performed by this evaluator.
"""
import argparse
import datetime
import functools
import hashlib
import json
import os
import struct
import subprocess
import tempfile
import threading
import traceback
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def main():
    global ROOT
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, default=ROOT, help='Checkout to serve and qualify')
    parser.add_argument('--browser', choices=['chromium', 'firefox'], default='chromium')
    parser.add_argument('--executable')
    parser.add_argument('--output', default='evidence/rack/musical-ui.json')
    parser.add_argument('--offline-only', action='store_true', help='Qualify actual OfflineAudioContext/AudioWorklet and editing; explicitly omit live output')
    args = parser.parse_args()
    ROOT = args.root.resolve()
    output = ROOT / args.output
    output.parent.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=ROOT))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    report = {'browser': args.browser, 'viewport': '1440x1080', 'mode': 'offline AudioWorklet and UI' if args.offline_only else 'live browser output and UI', 'checks': [], 'pageErrors': []}
    if os.environ.get('WEBRACK_SOFTWARE_AUDIO_SINK'):
        report['softwareAudioSink'] = os.environ['WEBRACK_SOFTWARE_AUDIO_SINK']
        report['physicalOutputQualified'] = False
    report['evaluatedAtUTC'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    report['sourceCommit'] = subprocess.check_output(['git', '-C', str(ROOT), 'rev-parse', 'HEAD'], text=True).strip()
    report['sourceFilesSha256'] = {str(path.relative_to(ROOT)): hashlib.sha256(path.read_bytes()).hexdigest() for path in sorted([ROOT / 'index.html', ROOT / 'style.css', *ROOT.joinpath('src').rglob('*.js')])}
    failure = None

    def record(name, passed, detail=None):
        report['checks'].append({'name': name, 'passed': bool(passed), 'detail': detail})
        print(('PASS ' if passed else 'FAIL ') + name, flush=True)
        if not passed:
            raise AssertionError(name)

    with tempfile.TemporaryDirectory(prefix='webrack-musical-ui-') as temp, sync_playwright() as playwright:
        options = {'headless': True}
        if args.executable:
            options['executable_path'] = args.executable
        if args.browser == 'chromium':
            options['args'] = ['--no-sandbox', '--autoplay-policy=no-user-gesture-required']
        else:
            options['firefox_user_prefs'] = {'media.autoplay.default': 0}
        browser = getattr(playwright, args.browser).launch(**options)
        report['browserVersion'] = browser.version
        page = browser.new_page(viewport={'width': 1440, 'height': 1080}, accept_downloads=True)
        page.set_default_timeout(12000)
        page.on('pageerror', lambda error: report['pageErrors'].append(str(error)))
        project = lambda: page.evaluate('window.__webrackDiagnostics().project')
        diagnostics = lambda: page.evaluate('window.__webrackDiagnostics()')
        try:
            page.goto(f'http://127.0.0.1:{server.server_port}')
            if args.offline_only:
                offline = page.evaluate('''async () => {
                  const {defaultProject} = await import('./src/graph.js');
                  const {renderOffline} = await import('./src/dsp/core.js');
                  const project = defaultProject(), context = new OfflineAudioContext(2, 48000, 48000);
                  await context.audioWorklet.addModule('./src/dsp/worklet.js');
                  const node = new AudioWorkletNode(context, 'webrack-dsp', {numberOfInputs:0, numberOfOutputs:1, outputChannelCount:[2], processorOptions:{project,origin:0,transport:true}});
                  let meter = null; node.port.onmessage = ({data}) => { if(data.type === 'meter') meter = data; };
                  node.connect(context.destination);
                  const buffer = await context.startRendering(), expected = renderOffline(project, {seconds:1,blockSize:128});
                  let peak = 0, squares = 0, maximumError = 0, finite = true;
                  for(let ch = 0; ch < 2; ch++) {
                    const samples = buffer.getChannelData(ch), reference = ch ? expected.right : expected.left;
                    for(let i=0;i<samples.length;i++) { const v=samples[i]; peak=Math.max(peak,Math.abs(v)); squares+=v*v; finite &&= Number.isFinite(v); maximumError=Math.max(maximumError,Math.abs(v-reference[i])); }
                  }
                  node.disconnect(); node.port.close();
                  return {sampleRate:buffer.sampleRate,frames:buffer.length,peak,rms:Math.sqrt(squares/(buffer.length*2)),maximumError,finite,meter};
                }''')
                record('actual offline AudioWorklet matches scalar reference', offline['frames'] == 48000 and offline['sampleRate'] == 48000 and offline['finite'] and offline['peak'] > 0 and offline['maximumError'] < 1e-6, offline)
                report['notRun'] = ['Live AudioContext playback', 'Live output recording', 'Physical audible assessment', 'Live Web Audio reference path']
            else:
                page.locator('#play').click()
                page.wait_for_function("window.__webrackDiagnostics().engine.stats.frames > 4096")
                record('live worklet renders actual frames', diagnostics()['engine']['state'] == 'running')
            slider = page.locator('[data-node="f1"][data-param="cutoff"]')
            slider.fill('3200')
            slider.dispatch_event('input')
            slider.dispatch_event('change')
            record('filter control updates saved model', next(n for n in project()['nodes'] if n['id'] == 'f1')['params']['cutoff'] == 3200)
            page.locator('[data-view=rear]').click()
            page.get_by_label('Patch source', exact=True).select_option('s1|out|audio')
            page.get_by_label('Patch destination', exact=True).select_option('out|in')
            page.get_by_role('button', name='Connect', exact=True).click()
            page.wait_for_function('window.__webrackDiagnostics().project.edges.length === 9')
            record('typed audio patch changes' if args.offline_only else 'audio patch changes while transport plays', len(project()['edges']) == 9 and (args.offline_only or diagnostics()['playing']))
            page.get_by_label('Select cable', exact=True).select_option('8')
            page.get_by_label('Patch source', exact=True).select_option('fm1|out|audio')
            page.get_by_label('Patch destination', exact=True).select_option('out|in')
            page.get_by_role('button', name='Reroute', exact=True).click()
            page.wait_for_function("window.__webrackDiagnostics().project.edges[8].from === 'fm1'")
            record('selected cable rerouting', project()['edges'][8]['from'] == 'fm1')
            page.locator('#disconnect-cable').click()
            page.wait_for_function('window.__webrackDiagnostics().project.edges.length === 8')
            record('selected cable removal', len(project()['edges']) == 8 and page.locator('#disconnect-cable').is_disabled())
            page.locator('[data-view=graph]').click()
            node = page.locator('[data-graph-node="seq"] .node-handle')
            box = node.bounding_box()
            page.mouse.move(box['x'] + 20, box['y'] + 15)
            page.mouse.down()
            page.mouse.move(box['x'] + 90, box['y'] + 45, steps=4)
            page.mouse.up()
            record('graph drag persists spatial coordinates', next(n for n in project()['nodes'] if n['id'] == 'seq')['position']['x'] == 130)
            node.focus()
            node.press('ArrowRight')
            record('graph header keyboard movement', next(n for n in project()['nodes'] if n['id'] == 'seq')['position']['x'] == 140)
            source = page.locator('.jack[data-node="mod1"][data-direction="outputs"]')
            source.click()
            record('connected output jack remains clickable', page.locator('#status').inner_text().startswith('Selected mod1.out'))
            page.locator('.jack[data-node="f1"][data-port="cv:q"]').click()
            page.wait_for_function('window.__webrackDiagnostics().project.edges.length === 9')
            record('CV patch preserves distinct port identities', page.locator('.jack[data-node="f1"][data-port="cv:q"]').count() == 1 and page.locator('.jack[data-node="f1"][data-port="cv:cutoff"]').count() == 1 and project()['edges'][8]['input'] == 'cv:q')
            page.get_by_label('Select cable', exact=True).select_option('8')
            page.locator('#disconnect-cable').click()
            page.wait_for_function('window.__webrackDiagnostics().project.edges.length === 8')
            page.locator('#track').select_option('fm1')
            page.locator('[data-editor=piano]').click()
            page.get_by_role('button', name='C4 step 2', exact=True).click()
            page.get_by_role('button', name='G4 step 2', exact=True).click()
            record('polyphonic piano-roll editing', next(n for n in project()['nodes'] if n['id'] == 'fm1')['pattern'][1] == [60, 67])
            page.locator('[data-editor=automation]').click()
            page.get_by_role('button', name='Add lane', exact=True).click()
            slider = page.get_by_label('f1 cutoff automation step 1', exact=True)
            slider.fill('800')
            slider.dispatch_event('input')
            slider.dispatch_event('change')
            record('automation lane edit', project()['automation'][0]['values'][0] == 800)
            with page.expect_download(timeout=30000) as pending:
                page.locator('#bounce').click()
            wav = Path(temp) / 'four-bars.wav'
            pending.value.save_as(wav)
            header = wav.read_bytes()[:44]
            record('offline stereo 48k WAV download', header[:4] == b'RIFF' and header[8:12] == b'WAVE' and struct.unpack_from('<I', header, 24)[0] == 48000 and struct.unpack_from('<H', header, 22)[0] == 2 and wav.stat().st_size > 100000, {'bytes': wav.stat().st_size})
            if not args.offline_only:
                page.locator('#record').click()
                page.wait_for_timeout(800)
                with page.expect_download(timeout=10000) as pending:
                    page.locator('#record').click()
                recording = Path(temp) / pending.value.suggested_filename
                pending.value.save_as(recording)
                record('live output recording download', recording.stat().st_size > 1000, {'name': recording.name, 'bytes': recording.stat().st_size})
            with page.expect_download() as pending:
                page.locator('#save').click()
            saved_path = Path(temp) / 'session.json'
            pending.value.save_as(saved_path)
            saved = json.loads(saved_path.read_text())
            record('portable project export', saved == project())
            page.locator('#factory').select_option('glass')
            page.locator('#load-factory').click()
            page.wait_for_function("window.__webrackDiagnostics().project.name === 'Glass observatory'")
            record('factory session swap', len(project()['nodes']) == 10)
            page.locator('#file').set_input_files(saved_path)
            page.wait_for_function("window.__webrackDiagnostics().project.name === 'Copper at midnight'")
            record('project import restores complete state', project() == saved)
            invalid = dict(saved)
            invalid['tempo'] = 0
            invalid_path = Path(temp) / 'invalid-session.json'
            invalid_path.write_text(json.dumps(invalid))
            page.locator('#file').set_input_files(invalid_path)
            page.wait_for_function("document.querySelector('#status').textContent.startsWith('Import rejected:')")
            record('invalid import preserves active project', project() == saved)
            unavailable = json.loads(json.dumps(saved))
            unavailable['nodes'].append({'id': 'retained', 'type': 'missing-fixture', 'backend': 'qemu-wine', 'enabled': True, 'name': 'Missing plugin fixture', 'params': {}, 'ports': {'inputs': [], 'outputs': [{'id': 'out', 'kind': 'audio', 'channels': 2}]}, 'state': {'opaque': 'retained-state-001', 'plugin': 'not-installed'}})
            unavailable['edges'].append({'from': 'retained', 'output': 'out', 'to': 'out', 'input': 'in', 'kind': 'audio'})
            unavailable_path = Path(temp) / 'missing-session.json'
            unavailable_path.write_text(json.dumps(unavailable))
            page.locator('#file').set_input_files(unavailable_path)
            page.wait_for_function("window.__webrackDiagnostics().project.nodes.some(n => n.id === 'retained')")
            page.locator('[data-view=front]').click()
            retained = next(n for n in project()['nodes'] if n['id'] == 'retained')
            record('missing backend state and routing are preserved explicitly', retained['state'] == unavailable['nodes'][-1]['state'] and 'UNAVAILABLE' in page.locator('[data-node-id="retained"] .backend-badge').inner_text() and project()['edges'][-1]['from'] == 'retained')
            page.locator('#file').set_input_files(saved_path)
            page.wait_for_function('window.__webrackDiagnostics().project.nodes.length === 9')
            page.locator('[data-view=front]').click()
            page.get_by_role('button', name='Duplicate VOLT', exact=True).click()
            page.wait_for_function('window.__webrackDiagnostics().project.nodes.length === 10')
            record('device duplication', len(project()['nodes']) == 10)
            page.locator('#undo').click()
            page.wait_for_function('window.__webrackDiagnostics().project.nodes.length === 9')
            record('undo graph edit', len(project()['nodes']) == 9)
            if not args.offline_only:
                page.locator('#stop').click()
                page.locator('#engine-mode').select_option('reference')
                page.locator('#play').click()
                page.wait_for_timeout(1200)
                state = diagnostics()['engine']
                record('explicit Web Audio reference playback', state['mode'] == 'Web Audio reference' and state['state'] == 'running' and state['stats'].get('peak', 0) > 0, state)
                page.locator('#factory').select_option('relay')
                page.locator('#load-factory').click()
                page.wait_for_function("window.__webrackDiagnostics().project.name === 'The relay room'")
                fx = next(n for n in project()['nodes'] if n['type'] == 'fx05')
                record('AudioWorklet-only FX05 is explicitly unavailable in the reference UI', page.locator(f'[data-node-id="{fx["id"]}"] .backend-badge').inner_text() == 'REQUIRES AUDIOWORKLET · SILENT')
                page.locator('#stop').click()
                page.wait_for_function("window.__webrackDiagnostics().engine.state === 'closed' && !document.querySelector('#play').disabled")
                record('audio context shutdown', diagnostics()['engine']['state'] == 'closed')
            before_unsafe = project()
            unsafe = json.loads(json.dumps(before_unsafe))
            unsafe['name'] = 'Rejected physical-send fixture'
            unsafe['nodes'].extend([
                {'id': 'return_fixture', 'type': 'audio-input', 'backend': 'usb-audio', 'params': {}, 'ports': {'inputs': [], 'outputs': [{'id': 'out', 'kind': 'audio', 'channels': 2}]}},
                {'id': 'send_fixture', 'type': 'audio-send', 'backend': 'usb-audio', 'params': {}, 'ports': {'inputs': [{'id': 'in', 'kind': 'audio', 'channels': 2}], 'outputs': []}},
            ])
            unsafe['edges'].append({'from': 'return_fixture', 'output': 'out', 'to': 'send_fixture', 'input': 'in', 'kind': 'audio'})
            unsafe_path = Path(temp) / 'unsafe-send.json'
            unsafe_path.write_text(json.dumps(unsafe))
            page.locator('#file').set_input_files(unsafe_path)
            page.wait_for_function("document.querySelector('#status').textContent.includes('physical audio return')")
            record('unsafe send import preserves the stopped project and controls', project() == before_unsafe and not page.locator('#play').is_disabled() and page.locator('#stop').is_disabled())
            # Inject in the new document: the old document deliberately saves its
            # current project in beforeunload, so a pre-reload write is overwritten.
            page.add_init_script("localStorage.setItem('webrack-project-v2', " + json.dumps(json.dumps(unsafe)) + ");")
            page.reload()
            page.wait_for_function("typeof window.__webrackDiagnostics === 'function'")
            record('unsafe local recovery opens an operable factory', not any(n['id'] == 'return_fixture' for n in project()['nodes']) and not page.locator('#play').is_disabled() and 'could not be restored' in page.locator('#status').inner_text())
            if not args.offline_only:
                # Firefox restores form-control selections across reloads.
                # Select the engine whose frame counter this assertion reads.
                page.locator('#engine-mode').select_option('worklet')
                page.locator('#play').click()
                page.wait_for_function("window.__webrackDiagnostics().engine.stats.frames > 4096")
                page.locator('#stop').click()
                page.wait_for_function("window.__webrackDiagnostics().engine.state === 'closed' && !document.querySelector('#play').disabled")
                record('recovered factory starts and stops actual audio', not page.locator('#play').is_disabled())
            record('no uncaught page errors', not report['pageErrors'], report['pageErrors'])
            page.screenshot(path=str(output.with_suffix('.png')), full_page=True)
        except Exception as error:
            failure = error
            report['failure'] = traceback.format_exc()
            try:
                report['lastDiagnostics'] = diagnostics()
                report['lastStatus'] = page.locator('#status').inner_text()
            except Exception:
                pass
            page.screenshot(path=str(output.with_name(output.stem + '-failure.png')), full_page=True)
        finally:
            browser.close()
    server.shutdown()
    output.write_text(json.dumps(report, indent=2))
    if failure:
        raise failure


if __name__ == '__main__':
    main()
