"""Codex review of round 2: one regression test per finding (1-9)."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest import mock
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_motion_qa import CausalBase, qa, px  # noqa: E402  fixtures only
from test_motion_qa_binding import Binding  # noqa: E402  fixtures only
import motion_qa_render as rd  # noqa: E402
import motion_qa_child as child  # noqa: E402

TEXT = '<text x="10" y="150" font-family="Missing" font-size="30" fill="#fff">AB</text>'
LOADER = '''import importlib.util, pathlib
_spec = importlib.util.spec_from_file_location("hidden", pathlib.Path(__file__).with_name("hidden.py"))
_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_mod)
DATA = (pathlib.Path(__file__).parent / "table.txt").read_text()
'''


def item(report, name):
    return next((r for r in report['results'] if r['name'] == name), None)


class TextAndFonts(Binding):
    def test_1_svg_text_with_empty_manifest_fails(self):
        report = self.shot(text=TEXT, texts=[])
        self.assertEqual(item(report, 'text.manifest')['status'], 'fail')
        self.assertEqual(item(report, 'text.font_family')['status'], 'fail')
        self.assertEqual(report['exit_code'], 1)

    def test_2_double_quoted_family_inside_style_is_collected(self):
        svg = '''<svg><g font-family="Good"><text style='font-family:"Missing"'>AB</text></g></svg>'''
        self.assertEqual(child.families(svg), {'"Missing"'})  # the text's effective family

    def test_2_unparseable_svg_is_a_failure(self):
        report = self.shot(text='<text>AB', texts=[])
        self.assertEqual(item(report, 'text.font_family')['status'], 'fail')
        self.assertEqual(item(report, 'causal.render_binding')['status'], 'fail')


class DynamicHelper(CausalBase):
    def test_3_exec_module_helper_and_data_file_must_be_listed(self):
        (self.dir / 'hidden.py').write_text('Y = 1\n')
        (self.dir / 'table.txt').write_text('1 2 3\n')
        path = self.module([{'kind': 'always', 'probe': 'd', 'frames': [0, 10], 'min': 40}])
        path.write_text(LOADER + path.read_text())
        report = self.run_qa(module=path)
        msg = item(report, 'causal.source_binding')['message']
        self.assertIn('hidden.py', msg)
        self.assertIn('table.txt', msg)
        self.assertNotIn('probes.json', msg)
        listed = {p: hashlib.sha256((self.dir / p).read_bytes()).hexdigest()
                  for p in ('anim.py', 'helper.py', 'hidden.py', 'table.txt')}
        self.assertEqual(self.run_qa(module=path, source_files=listed)['exit_code'], 0)


class Pixels(unittest.TestCase):
    def test_4_declared_cut_does_not_hide_a_one_frame_flash(self):
        frames = np.zeros((60, 180, 320, 3), np.uint8)
        frames[20] = 255
        self.assertEqual(px.check_spikes(px.measure(frames))['frames'], [20])

    def test_6_third_grace_frame_is_not_held_to_the_strict_limit(self):
        frames = np.zeros((60, 180, 320, 3), np.uint8)
        for f, v in enumerate((15, 12, 9, 6)):
            frames[f] = v
        self.assertEqual(px.check_holds(px.measure(frames), [[0, 60]])['status'], 'pass')


class Streams(CausalBase):
    def test_5_second_video_stream_is_ignored(self):
        clip = self.clip()
        two = self.dir / 'two.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(clip), '-f', 'lavfi', '-i',
                        'color=c=white:s=320x180:r=30:d=2', '-map', '0:v', '-map', '1:v',
                        '-c:v', 'libx264', '-shortest', str(two)], check=True)
        self.assertEqual(len(px.decode_rgb(two)), len(px.decode_rgb(clip)))
        self.assertLess(float(px.decode_rgb(two)[0].mean()), 200)


class Robustness(CausalBase):
    def test_7_module_overwriting_output_with_a_list_is_reported(self):
        path = self.module([{'kind': 'always', 'probe': 'd', 'frames': [0, 10], 'min': 40}])
        path.write_text('import sys, pathlib\npathlib.Path(sys.argv[3]).write_text("[]")\n'
                        'raise SystemExit(0)\n' + path.read_text())
        report = self.run_qa(module=path)
        self.assertIn('causal.child', report['failed'])
        self.assertIn('不是 JSON 对象', item(report, 'causal.child')['message'])

    def test_8_events_symlink_loop_is_exit_1(self):
        loop = self.dir / 'loop.json'
        os.symlink(loop, loop)
        report = qa.run(self.clip(), loop, None, None)
        self.assertEqual(report['exit_code'], 1)
        self.assertIn('contract.events', report['failed'])

    def test_9_tool_timeouts_fail_the_check(self):
        def slow(*a, **k):
            raise subprocess.TimeoutExpired(a[0], 1)
        rd.installed_families.cache_clear()
        try:
            with mock.patch.object(rd.subprocess, 'run', slow):
                fam = rd.font_family_check({'has_render_svg': True, 'text_runs': [['AB', "'A'"]]}, [])
                with self.assertRaises(RuntimeError) as ctx:
                    rd.rasterize('<svg/>', {'width': 32, 'height': 18})
        finally:
            rd.installed_families.cache_clear()
        self.assertIn('超过', fam['message'])
        self.assertIn('超过', str(ctx.exception))


if __name__ == '__main__':
    unittest.main()
