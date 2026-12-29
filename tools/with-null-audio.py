#!/usr/bin/env python3
"""Run a Linux browser evaluator against a private 48 kHz PulseAudio null sink.

The native TCP protocol binds only to loopback. This avoids dependence on a
session UNIX socket, which this executor cannot create. The selected browser
still runs its actual live Web Audio path, but no physical audio is produced or
qualified. Only the child command receives the private PULSE_SERVER setting.
"""
import argparse
import datetime
import json
import os
import shutil
import signal
import socket
import subprocess
import tempfile
import time
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', type=Path, required=True)
    parser.add_argument('--timeout', type=float, default=300)
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if args.command[:1] == ['--']:
        args.command = args.command[1:]
    if not args.command or not 0 < args.timeout <= 3600:
        parser.error('Supply a command and a deadline between zero and 3600 seconds')
    args.report.parent.mkdir(parents=True, exist_ok=True)
    report = {'evaluatedAtUTC': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'scope': 'Private software audio sink; no physical output, listening or end-to-end latency qualification',
              'sink': {'name': 'webrack_null', 'sampleRate': 48000, 'channels': 2, 'transport': 'native TCP on 127.0.0.1'},
              'globalAudioConfigurationChanged': False, 'passed': False}
    code = 1
    pulse = command = None
    try:
        executable = shutil.which('pulseaudio')
        if not executable:
            raise RuntimeError('PulseAudio must already be installed for this optional software-audio evaluator')
        with tempfile.TemporaryDirectory(prefix='webrack-null-audio-') as directory:
            root = Path(directory)
            for name in ['runtime', 'state']:
                (root / name).mkdir(mode=0o700)
            with socket.socket() as listener:
                listener.bind(('127.0.0.1', 0)); port = listener.getsockname()[1]
            config = root / 'pulse.pa'
            config.write_text('load-module module-null-sink sink_name=webrack_null rate=48000 channels=2\n'
                              'set-default-sink webrack_null\n'
                              f'load-module module-native-protocol-tcp listen=127.0.0.1 port={port} auth-anonymous=1\n')
            client = root / 'client.conf'
            client.write_text('autospawn = no\nenable-shm = no\n')
            environment = {**os.environ, 'PULSE_RUNTIME_PATH': str(root / 'runtime'),
                           'PULSE_STATE_PATH': str(root / 'state'), 'XDG_RUNTIME_DIR': str(root / 'runtime')}
            log = root / 'pulse.log'
            with log.open('wb') as stream:
                pulse = subprocess.Popen([executable, '-n', '--file=' + str(config), '--daemonize=no',
                                          '--use-pid-file=no', '--disable-shm=yes', '--disallow-module-loading=yes',
                                          '--exit-idle-time=-1', '--log-level=info', '--log-target=stderr'],
                                         env=environment, stdin=subprocess.DEVNULL, stdout=stream, stderr=subprocess.STDOUT)
                try:
                    ready = False
                    for _ in range(60):
                        if pulse.poll() is not None:
                            break
                        try:
                            with socket.create_connection(('127.0.0.1', port), timeout=.1):
                                ready = True; break
                        except OSError:
                            time.sleep(.05)
                    report['serverListening'] = ready
                    if not ready:
                        raise RuntimeError('Private PulseAudio TCP null sink did not start')
                    child_environment = {**environment, 'PULSE_SERVER': f'tcp:127.0.0.1:{port}',
                                         'PULSE_CLIENTCONFIG': str(client), 'WEBRACK_SOFTWARE_AUDIO_SINK': 'PulseAudio48k-null-TCP-loopback'}
                    began = time.monotonic()
                    command = subprocess.Popen(args.command, env=child_environment, start_new_session=True)
                    try:
                        code = command.wait(timeout=args.timeout)
                    except subprocess.TimeoutExpired:
                        report['commandTimedOut'] = True
                        os.killpg(command.pid, signal.SIGKILL); command.wait(timeout=5); code = 124
                    report['commandSeconds'] = time.monotonic() - began
                    report['commandExitCode'] = code
                    report['passed'] = code == 0
                finally:
                    pulse.terminate()
                    try:
                        pulse.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        pulse.kill(); pulse.wait(timeout=3)
                    report['serverTerminated'] = pulse.poll() is not None
            # Retain relevant device/stream observations without host identifiers.
            report['serverObservations'] = [line for line in log.read_text(errors='replace').splitlines()
                                            if any(text in line for text in ['Created sink ', 'Created input ', 'sample spec ', 'Loaded "module-', 'Daemon startup', 'Daemon terminated', 'Failed to acquire'])]
    except Exception as error:
        report['error'] = type(error).__name__ + ': ' + str(error)
    finally:
        args.report.write_text(json.dumps(report, indent=2) + '\n')
        print(json.dumps(report), flush=True)
    raise SystemExit(code if 0 <= code <= 255 else 1)


if __name__ == '__main__':
    main()
