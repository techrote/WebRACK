#!/usr/bin/env python3
"""Run an owned subprocess with file-backed output and explicit handle ownership.

The Windows PowerShell gate previously reached the browser probe's final PASS
but did not regain control. Files and close_fds=True keep descendant standard
handles separate from PowerShell's native-command capture pipes. This wrapper
reports process exit independently of the browser's own qualification receipt.
--start-only returns an owned server PID without waiting for its lifetime;
the caller must stop that exact process and retain its cleanup result.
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
    lifetime = parser.add_mutually_exclusive_group(required=True)
    lifetime.add_argument('--timeout', type=float)
    lifetime.add_argument('--start-only', action='store_true')
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if args.command[:1] == ['--']:
        args.command = args.command[1:]
    if not args.command or (args.timeout is not None and not 0 < args.timeout <= 3600):
        parser.error('Supply a command and either --start-only or a deadline between zero and 3600 seconds')
    for path in [args.stdout, args.stderr, args.result]:
        path.parent.mkdir(parents=True, exist_ok=True)
    began = time.monotonic()
    report = {'timeoutSeconds': args.timeout, 'startedOnly': args.start_only, 'timedOut': False, 'exitCode': None,
              'scope': 'Subprocess lifecycle only; audio qualification is a separate receipt'}
    process = None
    code = 1
    try:
        with args.stdout.open('wb') as stdout, args.stderr.open('wb') as stderr:
            flags = (subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW) if os.name == 'nt' and args.start_only else 0
            process = subprocess.Popen(args.command, stdin=subprocess.DEVNULL,
                                       stdout=stdout, stderr=stderr, close_fds=True,
                                       start_new_session=os.name != 'nt', creationflags=flags)
            report['pid'] = process.pid
            if args.start_only:
                report['launchSucceeded'] = True
                report['processExited'] = process.poll() is not None
                # An exit code is deliberately unknown: this receipt records
                # process creation, not successful completion of the server.
                code = 0
                return code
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
    return code if 0 <= code <= 255 else 1


if __name__ == '__main__':
    raise SystemExit(main())
