"""Round-2 fix spec §C (render binding), §D (real font resolution) and §E (small fixes)."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import unittest
from unittest import mock
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_motion_qa import CausalBase, make_font, qa, N  # noqa: E402  fixtures only
import motion_qa_render as rd  # noqa: E402  (scripts/ is on sys.path via motion_qa)
import motion_qa_child as child  # noqa: E402

W, H = 320, 180
BOX_MODULE = '''DURATION = 60
SHIFT = {shift}
TEXT = {text!r}


def x(frame):
    return 20 + min(frame, 30) * 4 + SHIFT


def probes(frame):
    return {{"x": x(frame)}}


def render_svg(frame):
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">'
            '<rect width="320" height="180" fill="#1e3c64"/>'
            f'<rect x="{{x(frame)}}" y="40" width="40" height="40" fill="#f0e6c8"/>' + TEXT + '</svg>')


INVARIANTS = [{{"kind": "always", "probe": "x", "frames": [0, 60], "min": 0}}]
'''


def box_frames(shift=0):
    frames = np.empty((N, H, W, 3), np.uint8)
    frames[:] = (0x1e, 0x3c, 0x64)
    for f in range(N):
        x = 20 + min(f, 30) * 4 + shift
        frames[f, 40:80, x:x + 40] = (0xf0, 0xe6, 0xc8)
    return frames


class Binding(CausalBase):
    def encode_rgb(self, frames):
        cmd = ['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}',
               '-framerate', '30', '-i', '-', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
               '-pix_fmt', 'yuv420p', str(self.dir / 'c.mp4')]
        subprocess.run(cmd, input=frames.tobytes(), check=True)

    def shot(self, video_shift=0, shift=0, text='', **over):
        path = self.dir / 'anim.py'
        path.write_text(BOX_MODULE.format(shift=shift, text=text))
        self.encode_rgb(box_frames(video_shift))
        over.setdefault('source_files', {'anim.py': hashlib.sha256(path.read_bytes()).hexdigest()})
        return qa.run(self.dir / 'c.mp4', self.events(**over), str(path), self.dir / 'out' / 'r.json')

    def item(self, report, name):
        return next(r for r in report['results'] if r['name'] == name)


class RenderBindingTests(Binding):
    def test_clip_rendered_from_this_source_passes(self):
        report = self.shot()
        self.assertEqual(self.item(report, 'causal.render_binding')['status'], 'pass')
        self.assertEqual(report['exit_code'], 0, report['failed'])

    def test_stale_clip_fails_with_frames_and_sheet(self):
        report = self.shot(video_shift=12)
        item = self.item(report, 'causal.render_binding')
        self.assertEqual(item['status'], 'fail')
        self.assertEqual(item['frames'], [0, 5, 45, 59])  # the box is 12px off on every keyframe
        self.assertTrue(all(Path(p).exists() for p in item['sheets']))

    def test_missing_rsvg_convert_is_a_failure_not_a_skip(self):
        real = shutil.which
        with mock.patch.object(rd.shutil, 'which', lambda t: None if t == 'rsvg-convert' else real(t)):
            report = self.shot()
        item = self.item(report, 'causal.render_binding')
        self.assertEqual(item['status'], 'fail')
        self.assertIn('rsvg-convert', item['message'])

    def test_render_svg_error_on_a_keyframe_fails(self):
        path = self.dir / 'anim.py'
        report = self.shot()
        path.write_text(path.read_text().replace('def render_svg(frame):\n',
                        'def render_svg(frame):\n    if frame == 59:\n        raise ValueError("x")\n'))
        sha = hashlib.sha256(path.read_bytes()).hexdigest()
        report = qa.run(self.dir / 'c.mp4', self.events(source_files={'anim.py': sha}), str(path), None)
        self.assertEqual(self.item(report, 'causal.render_binding')['frames'], [59])

    def test_module_without_render_svg_warns(self):
        path = self.module([{'kind': 'always', 'probe': 'd', 'frames': [0, 10], 'min': 40}])
        report = self.run_qa(module=path)
        self.assertEqual(self.item(report, 'causal.render_binding')['status'], 'warn')

    def test_no_module_skips_binding_with_exit_3(self):
        report = qa.run(self.clip(), self.events(), None, None)
        self.assertFalse([r for r in report['results'] if r['name'] == 'causal.render_binding'])
        self.assertEqual(report['exit_code'], 3)

    def test_keyframes_are_first_last_impacts_hold_midpoints_capped_at_12(self):
        data = {'events': [{'frame': 5, 'phase': 'impact'}, {'frame': 7, 'phase': 'settle'}],
                'holds': [[31, 60]]}
        self.assertEqual(rd.keyframes(data, 60), [0, 5, 45, 59])
        many = {'events': [{'frame': f, 'phase': 'impact'} for f in range(1, 40)], 'holds': []}
        self.assertEqual(len(rd.keyframes(many, 60)), rd.MAX_KEYFRAMES)


TEXT = '<text x="10" y="150" font-family="{fam}" font-size="30" fill="#fff">AB</text>'


class FontFamilyTests(Binding):
    def font_shot(self, fam):
        make_font(self.dir / 'f.ttf')
        return self.shot(text=TEXT.format(fam=fam), texts=[{'text': 'AB', 'px': 30}], fonts=['f.ttf'])

    def test_family_from_declared_font_but_not_installed_fails(self):
        item = self.item(self.font_shot("'QA'"), 'text.font_family')
        self.assertEqual(item['status'], 'fail')
        self.assertIn('找不到', item['message'])

    def test_family_not_in_declared_name_table_fails(self):
        item = self.item(self.font_shot("'Xinqingnian Ti','Noto Sans SC',sans-serif"), 'text.font_family')
        self.assertIn('name 表', item['message'])

    def test_generic_first_family_and_missing_font_family_fail(self):
        self.assertIn('通用族', self.item(self.font_shot('sans-serif'), 'text.font_family')['message'])
        report = self.shot(texts=[{'text': 'AB', 'px': 30}], fonts=['f.ttf'])
        self.assertIn('没写 font-family', self.item(report, 'text.font_family')['message'])

    def test_family_problem_rules(self):
        declared, installed = {'qa sans', 'x (y)'}, frozenset({'qa sans', 'x (y)'})
        self.assertIsNone(rd.family_problem("'QA Sans', serif", declared, installed))
        self.assertIsNone(rd.family_problem('qa  sans', declared, installed))
        self.assertIn('没加引号', rd.family_problem('X (Y)', declared, installed))
        self.assertIn('找不到', rd.family_problem("'QA Sans'", declared, frozenset()))

    def test_style_and_attribute_families_are_collected(self):
        svg = ('<svg><text font-family="&apos;A B&apos;, serif">x</text><g style="fill:red; font-family: '
               "'C', sans-serif;\"><text>y</text></g><text font-family='D'>z</text></svg>")
        self.assertEqual(child.families(svg), {"'A B', serif", "'C', sans-serif", 'D'})

    def test_missing_pango_list_is_reported(self):
        rd.installed_families.cache_clear()
        try:
            with mock.patch.object(rd.shutil, 'which', lambda t: None):
                item = rd.font_family_check({'has_render_svg': True, 'text_runs': [['AB', "'A'"]]}, [])
        finally:
            rd.installed_families.cache_clear()
        self.assertIn('pango-list', item['message'])

    @unittest.skipUnless(shutil.which('rsvg-convert') and shutil.which('pango-list'), 'needs rsvg')
    def test_pango_list_lookup_agrees_with_what_rsvg_actually_renders(self):
        """§D: the lookup must match rsvg's real resolution, case and blanks included."""
        installed = rd.installed_families()
        real = 'wenyue xinqingnianti (non-commercial use)'
        if real not in installed:
            self.skipTest('WenYue XinQingNianTi not installed on this machine')
        fallback = self.raster("'motion qa no such family'")
        for fam, expect in [("'WenYue XinQingNianTi (Non-Commercial Use)'", True),
                            ("'wenyue xinqingnianti (non-commercial use)'", True),
                            ("'WenYueXinQingNianTi(Non-CommercialUse)'", False),
                            ("'Xinqingnian Ti'", False), ("'文悦新青年体 (非商用)'", False),
                            ("'WenYue XinQingNianTi (Non-Commercial Use) W8'", False)]:
            resolved = bool(np.any(self.raster(fam) != fallback))
            self.assertEqual(resolved, expect, fam)
            self.assertEqual(rd.split_families(fam)[0][0].casefold() in installed, expect, fam)

    def raster(self, fam):
        svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="80"><text x="5" y="60" '
               f'font-family="{fam}" font-size="48">撞击AB</text></svg>')
        return subprocess.run(['rsvg-convert', '-f', 'png'], input=svg.encode(), capture_output=True,
                              check=True).stdout


class SmallFixes(CausalBase):
    def item(self, report, name):
        return next(r for r in report['results'] if r['name'] == name)

    def test_probe_numbers_accept_numbers_real_but_not_bool(self):  # P2-4
        from fractions import Fraction
        self.assertEqual(child.number_or_none(Fraction(1, 2)), 0.5)
        self.assertEqual(child.number_or_none(np.float32(1.5)), 1.5)
        self.assertIsNone(child.number_or_none(True))
        self.assertIsNone(child.number_or_none(np.True_))
        self.assertNotRegex(Path(child.__file__).read_text(), r'(?m)^\s*(import|from) numpy')

    def test_sometime_window_must_be_narrow_and_hold_an_impact(self):  # P2-6
        events = [{'frame': 5, 'phase': 'impact', 'force': 'heavy'}]
        for frames, reason in (([0, 6], '不得超过'), ([10, 15], 'impact')):
            inv = [{'kind': 'sometime', 'probe': 'd', 'frames': frames, 'max': 99}]
            report = self.run_qa(module=self.module(inv), events=events)
            self.assertIn(reason, self.item(report, 'causal[0].sometime')['message'])

    def test_unlisted_helper_and_subpackage_fail_binding(self):  # P2-7
        (self.dir / 'pkg').mkdir()
        (self.dir / 'pkg' / '__init__.py').write_text('K = 0\n')
        path = self.module([{'kind': 'always', 'probe': 'd', 'frames': [0, 10], 'min': 40}])
        path.write_text('import pkg\n' + path.read_text())
        sha = hashlib.sha256(path.read_bytes()).hexdigest()
        report = self.run_qa(module=path, source_files={'anim.py': sha})
        item = self.item(report, 'causal.source_binding')
        self.assertEqual(item['status'], 'fail')
        self.assertIn('helper.py', item['message'])
        self.assertIn('__init__.py', item['message'])

    def test_user_site_packages_import_but_pythonpath_does_not(self):  # P3-4
        home = self.dir / 'home'
        env = {**os.environ, 'HOME': str(home)}
        user_site = subprocess.run([sys.executable, '-E', '-c', 'import site; print(site.getusersitepackages())'],
                                   env=env, capture_output=True, text=True, check=True).stdout.strip()
        Path(user_site).mkdir(parents=True)
        (Path(user_site) / 'qa_user_pkg.py').write_text('V = 0\n')
        (self.dir / 'pp').mkdir()
        (self.dir / 'pp' / 'qa_pp_pkg.py').write_text('V = 0\n')
        inv = [{'kind': 'always', 'probe': 'd', 'frames': [0, 10], 'min': 40}]
        for imp, ok in (('qa_user_pkg', True), ('qa_pp_pkg', False)):
            path = self.module(inv)
            path.write_text(f'import {imp}\n' + path.read_text())
            with mock.patch.dict(os.environ, {'HOME': str(home), 'PYTHONPATH': str(self.dir / 'pp')}):
                report = self.run_qa(module=path)
            self.assertEqual('causal.import' not in report['failed'], ok, (imp, report['failed']))

    def test_zero_width_and_format_chars_are_skipped(self):  # P3-5
        make_font(self.dir / 'f.ttf')
        report = qa.run(self.clip(), self.events(texts=[{'text': '\u200bA\u200bB\ufeff\u2060', 'px': 30}],
                                                 fonts=['f.ttf']), None, None)
        self.assertEqual(self.item(report, 'text.glyphs')['status'], 'pass')

    def test_invalid_events_give_one_causal_skip_line(self):  # P3-6
        path = self.module([{'kind': 'always', 'probe': 'd', 'frames': [0, 10], 'min': 40}])
        report = qa.run(self.clip(), self.dir / 'missing.json', str(path), None)
        causal = [r for r in report['results'] if r['layer'] == 3]
        self.assertEqual([(r['name'], r['status']) for r in causal], [('causal', 'skipped')])
        self.assertIn('事件表无效', causal[0]['message'])
        self.assertEqual(report['exit_code'], 1)

    def test_vfr_coverage_message_has_no_misleading_frame_count(self):  # P3-7
        data = json.loads(self.events().read_text())
        item = qa.contract_checks(data, self.dir / 'c.mp4', 135, None, self.dir)[0]
        self.assertEqual((item['name'], item['status']), ('contract.coverage', 'skipped'))
        self.assertNotIn('135', item['message'])


if __name__ == '__main__':
    unittest.main()
