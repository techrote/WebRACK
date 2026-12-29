#!/usr/bin/env python3
"""Qualify real center-pointer piano interaction at representative desktop sizes.

No product hooks or simulated audio adapters are used. This checks browser
rendering/interaction and native AudioWorklet output, not physical listening.
"""
import argparse
import datetime
import functools
import hashlib
import json
import subprocess
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument('--browser', required=True, help='Installed Chromium executable')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    root, output = args.root.resolve(), args.output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=root))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    report = {
        'evaluatedAtUTC': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'sourceCommit': subprocess.check_output(['git', '-C', str(root), 'rev-parse', 'HEAD'], text=True).strip(),
        'sourceFilesSha256': {name: hashlib.sha256((root / name).read_bytes()).hexdigest() for name in ['index.html', 'style.css', 'src/app.js', 'src/audio.js']},
        'scope': 'Actual center-pointer interaction and native browser AudioWorklet output; no physical audio qualification',
        'cases': [],
    }
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=args.browser, headless=True, args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required'])
            report['browser'] = browser.version
            for width, height in [(1440, 1000), (1920, 1080)]:
                case = {'viewport': {'width': width, 'height': height}, 'pageErrors': [], 'passed': False}
                report['cases'].append(case)
                page = browser.new_page(viewport=case['viewport'])
                page.set_default_timeout(12000)
                page.on('pageerror', lambda error, case=case: case['pageErrors'].append(str(error)))
                try:
                    page.goto(f'http://127.0.0.1:{server.server_port}/')
                    page.wait_for_function('typeof window.__webrackDiagnostics === "function"')
                    key = page.locator('.piano-key[data-key-note="48"]')
                    key.scroll_into_view_if_needed()
                    target = key.evaluate('''key => {
                        const r=key.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2;
                        const hit=document.elementFromPoint(x,y), footer=document.querySelector('.status-bar');
                        return {rect:{x:r.x,y:r.y,width:r.width,height:r.height},center:{x,y},
                            centerHitsKey:hit===key||key.contains(hit),hit:{tag:hit?.tagName,id:hit?.id,className:hit?.className},
                            footerPosition:getComputedStyle(footer).position,footerRect:footer.getBoundingClientRect().toJSON()};
                    }''')
                    case['hitTest'] = target
                    if not target['centerHitsKey']:
                        raise AssertionError('Piano-key center is occluded')
                    center = target['center']
                    page.mouse.move(center['x'], center['y'])
                    page.mouse.down()
                    page.wait_for_function('document.querySelector(\'.piano-key[data-key-note="48"]\').classList.contains("held")')
                    page.wait_for_function('window.__webrackDiagnostics().engine.stats.voices>0 && window.__webrackDiagnostics().engine.stats.frames>2048')
                    case['pressed'] = page.evaluate('window.__webrackDiagnostics().engine')
                    case['pressedClass'] = 'held' in key.get_attribute('class').split()
                    page.mouse.up()
                    page.wait_for_function('!document.querySelector(\'.piano-key[data-key-note="48"]\').classList.contains("held")')
                    case['releaseObserved'] = True
                    page.screenshot(path=str(output.with_name(f'{output.stem}-{width}x{height}.png')), full_page=True)
                    page.locator('#stop').click()
                    page.wait_for_function('window.__webrackDiagnostics().engine.state==="closed" && !document.querySelector("#play").disabled')
                    case['stopObserved'] = True
                    case['passed'] = case['pressedClass'] and case['pressed']['state'] == 'running' and not case['pageErrors']
                except Exception as error:
                    case['error'] = str(error)
                    page.screenshot(path=str(output.with_name(f'{output.stem}-{width}x{height}-failure.png')), full_page=True)
                finally:
                    page.mouse.up()
                    page.close()
                print(('PASS ' if case['passed'] else 'FAIL ') + f'{width}x{height} piano center', flush=True)
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
        report['passed'] = bool(report['cases']) and all(case['passed'] for case in report['cases'])
        output.write_text(json.dumps(report, indent=2) + '\n')
    return 0 if report['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
