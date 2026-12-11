#!/usr/bin/env python3
"""Run a qualification subprocess with file-backed output and a wall deadline.

The Windows PowerShell gate previously reached the browser probe's final PASS
but did not regain control. Files and close_fds=True keep descendant standard
handles separate from PowerShell's native-command capture pipes. This wrapper
reports process exit independently of the browser's own qualification receipt.
"""
import argparse
import json
import os
import signal
import subprocess
import time
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stdout', type=Path, required=True)
    parser.add_argument('--stderr', type=Path, required=True)
    parser.add_argument('--result', type=Path, required=True)
    parser.add_argument('--timeout', type=float, required=True)
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if args.command[:1] == ['--']:
        args.command = args.command[1:]
    if not args.command or not 0 < args.timeout <= 3600:
        parser.error('Supply a command and a deadline between zero and 3600 seconds')
    for path in [args.stdout, args.stderr, args.result]:
        path.parent.mkdir(parents=True, exist_ok=True)
    began = time.monotonic()
    report = {'timeoutSeconds': args.timeout, 'timedOut': False, 'exitCode': None,
              'scope': 'Subprocess lifecycle only; audio qualification is a separate receipt'}
    process = None
    code = 1
    try:
        with args.stdout.open('wb') as stdout, args.stderr.open('wb') as stderr:
            process = subprocess.Popen(args.command, stdin=subprocess.DEVNULL,
                                       stdout=stdout, stderr=stderr, close_fds=True,
                                       start_new_session=os.name != 'nt')
            report['pid'] = process.pid
            try:
                code = process.wait(timeout=args.timeout)
            except subprocess.TimeoutExpired:
                report['timedOut'] = True
                if os.name == 'nt':
                    try:
                        subprocess.run(['taskkill.exe', '/PID', str(process.pid), '/T', '/F'],
                                       stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr,
                                       close_fds=True, timeout=10, check=False)
                    except (OSError, subprocess.TimeoutExpired) as error:
                        report['cleanupError'] = str(error)
                else:
                    try:
                        os.killpg(process.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                if process.poll() is None:
                    process.kill()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    report['cleanupError'] = 'Owned process did not exit after termination'
                code = 124
            report['exitCode'] = code
            report['processExited'] = process.poll() is not None
    except Exception as error:
        report['error'] = type(error).__name__ + ': ' + str(error)
    finally:
        report['wallSeconds'] = time.monotonic() - began
        args.result.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(report), flush=True)
    raise SystemExit(code if 0 <= code <= 255 else 1)


if __name__ == '__main__':
    main()
