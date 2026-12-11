"""Targeted subprocess lifecycle tests for the Windows optional-runtime gate."""
import json
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

RUNNER = Path(__file__).resolve().parents[1] / 'tools/run-captured-process.py'


class CapturedProcessTest(unittest.TestCase):
    def invoke(self, root, script, timeout=5):
        result = root / 'process.json'
        command = [sys.executable, str(RUNNER), '--stdout', str(root / 'stdout.txt'),
                   '--stderr', str(root / 'stderr.txt'), '--result', str(result),
                   '--timeout', str(timeout), '--', sys.executable, '-c', script]
        began = time.monotonic()
        process = subprocess.run(command, capture_output=True, text=True, timeout=10)
        return process, json.loads(result.read_text()), time.monotonic() - began

    def test_exit_status_and_both_streams_are_preserved(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            process, result, _ = self.invoke(root, "import sys;print('stdout-marker');print('stderr-marker',file=sys.stderr);sys.exit(7)")
            self.assertEqual(process.returncode, 7)
            self.assertEqual(result['exitCode'], 7)
            self.assertTrue(result['processExited'])
            self.assertFalse(result['timedOut'])
            self.assertIn('stdout-marker', (root / 'stdout.txt').read_text())
            self.assertIn('stderr-marker', (root / 'stderr.txt').read_text())

    def test_descendant_output_handle_does_not_hold_the_calling_pipe_open(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            script = "import subprocess,sys;subprocess.Popen([sys.executable,'-c','import time;time.sleep(2)']);print('parent-exited')"
            try:
                process, result, elapsed = self.invoke(root, script)
                self.assertEqual(process.returncode, 0)
                self.assertTrue(result['processExited'])
                self.assertLess(elapsed, 1.5)
                self.assertIn('parent-exited', (root / 'stdout.txt').read_text())
            finally:
                # This fixture deliberately retains file handles in a child.
                # Let its short lifetime end before deleting files on Windows.
                time.sleep(2.1)

    def test_a_stalled_process_is_terminated_and_reported(self):
        with tempfile.TemporaryDirectory() as directory:
            process, result, elapsed = self.invoke(Path(directory), 'import time;time.sleep(30)', .2)
            self.assertEqual(process.returncode, 124)
            self.assertTrue(result['timedOut'])
            self.assertTrue(result['processExited'])
            self.assertLess(elapsed, 5)

    def test_owned_server_launch_returns_while_child_keeps_its_files_open(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            command = [sys.executable, str(RUNNER), '--stdout', str(root / 'stdout.txt'),
                       '--stderr', str(root / 'stderr.txt'), '--result', str(root / 'process.json'),
                       '--start-only', '--', sys.executable, '-c',
                       "import time;print('owned-server-started',flush=True);time.sleep(2)"]
            began = time.monotonic()
            try:
                process = subprocess.run(command, capture_output=True, text=True, timeout=5)
                elapsed = time.monotonic() - began
                result = json.loads((root / 'process.json').read_text())
                self.assertEqual(process.returncode, 0)
                self.assertTrue(result['startedOnly'])
                self.assertTrue(result['launchSucceeded'])
                self.assertFalse(result['processExited'])
                self.assertIsNone(result['exitCode'])
                self.assertLess(elapsed, 1.5)
                for _ in range(30):
                    if 'owned-server-started' in (root / 'stdout.txt').read_text():
                        break
                    time.sleep(.02)
                self.assertIn('owned-server-started', (root / 'stdout.txt').read_text())
            finally:
                time.sleep(2.1)


if __name__ == '__main__':
    unittest.main()
