"""Round-3 review regressions for motion_qa (split out: test_motion_qa.py is at the 500-line cap)."""
import contextlib
import io
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_motion_qa import CausalBase, qa  # noqa: E402  shared fixtures only, no test classes

DATACLASS_MODULE = '''from __future__ import annotations
from dataclasses import dataclass


@dataclass
class State:
    x: float


DURATION = 60


def probes(frame):
    return {"d": State(50 - frame).x}


INVARIANTS = [{"kind": "always", "probe": "d", "frames": [0, 10], "min": 40}]
'''


class Round3Tests(CausalBase):
    def test_dataclass_module_is_not_rejected(self):
        path = self.dir / 'anim.py'
        path.write_text(DATACLASS_MODULE)
        report = self.run_qa(module=path)
        self.assertEqual(report['failed'], [])
        self.assertEqual(report['exit_code'], 0)

    def test_nul_module_path_reports_instead_of_raising(self):
        report = qa.run(self.clip(), self.events(), 'anim\x00.py', self.dir / 'r.json')
        self.assertEqual(report['exit_code'], 1)
        self.assertIn('causal.child', report['failed'])

    def test_bad_cli_arguments_exit_1_and_help_exits_0(self):
        sink = io.StringIO()
        with contextlib.redirect_stderr(sink), contextlib.redirect_stdout(sink):
            self.assertEqual(qa.main(['--clip', 'c.mp4', '--out', str(self.dir / 'q.json')]), 1)
            self.assertEqual(qa.main(['--help']), 0)


if __name__ == '__main__':
    unittest.main()
