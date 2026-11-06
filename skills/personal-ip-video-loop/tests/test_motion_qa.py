import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import numpy as np

spec = importlib.util.spec_from_file_location('motion_qa',
    Path(__file__).resolve().parents[1] / 'scripts/motion_qa.py')
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)
px = qa.px

W, H, N = 320, 180, 60


def background():
    rng = np.random.default_rng(7)
    base = np.full((H, W), 90, np.float32) + rng.normal(0, 12, (H, W))
    base[::20, :] = 140
    base[:, ::20] = 140
    return np.clip(base, 0, 255).astype(np.uint8)


def frames_with_box(n=N, xs=None, y=30):
    """Box moves along xs[f] for each frame; default: moves for 30 frames then holds."""
    bg = background()
    xs = xs if xs is not None else [min(f, 30) * 4 + 10 for f in range(n)]
    out = np.repeat(bg[None], n, axis=0)
    for f in range(n):
        out[f, y:y + 30, xs[f]:xs[f] + 30] = 230
    return out


def encode(frames, path, extra=()):
    cmd = ['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray',
           '-s', f'{W}x{H}', '-framerate', '30', '-i', '-', *extra, '-c:v', 'libx264',
           '-crf', '18', '-pix_fmt', 'yuv420p', str(path)]
    subprocess.run(cmd, input=np.ascontiguousarray(frames).tobytes(), check=True)


def rgb(frames):
    return np.repeat(frames[..., None], 3, axis=-1)


def make_font(path, chars='AB!'):
    from fontTools.fontBuilder import FontBuilder
    from fontTools.pens.ttGlyphPen import TTGlyphPen
    names = ['.notdef'] + [f'g{ord(c)}' for c in chars]
    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder(names)
    fb.setupCharacterMap({ord(c): f'g{ord(c)}' for c in chars})
    pen = TTGlyphPen(None)
    pen.moveTo((0, 0)); pen.lineTo((500, 0)); pen.lineTo((500, 500)); pen.closePath()
    fb.setupGlyf({n: pen.glyph() for n in names})
    fb.setupHorizontalMetrics({n: (600, 0) for n in names})
    fb.setupHorizontalHeader(ascent=800, descent=-200)
    fb.setupNameTable({'familyName': 'QA', 'styleName': 'Regular'})
    fb.setupOS2(); fb.setupPost()
    fb.save(str(path))


class Case(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        (self.dir / 'src.py').write_text('X = 1\n')

    def tearDown(self):
        self.tmp.cleanup()

    def events(self, n=N, **over):
        data = {'clip': 'c.mp4', 'fps': 30,
                'events': [{'frame': 5, 'phase': 'impact', 'label': 'hit', 'force': 'heavy',
                            'primary': True}],
                'moving': [[0, 31]], 'holds': [[31, n]], 'texts': [],
                'source_files': {'src.py': hashlib.sha256(b'X = 1\n').hexdigest()}}
        data.update(over)
        path = self.dir / 'c.motion-events.json'
        path.write_text(json.dumps(data, ensure_ascii=False))
        return path

    def clip(self, frames=None, extra=()):
        path = self.dir / 'c.mp4'
        encode(frames if frames is not None else frames_with_box(), path, extra)
        return path

    def run_qa(self, module=None, **over):
        return qa.run(self.clip(), self.events(**over), module, self.dir / 'report.json')

    def status(self, report, name):
        return [r['status'] for r in report['results'] if r['name'] == name]


class ContractTests(Case):
    def test_good_clip_without_module_is_partial(self):  # edge 11, edge 5 positive
        report = self.run_qa()
        self.assertEqual(report['failed'], [])
        self.assertEqual(report['exit_code'], 3)
        self.assertIn('partial', report['verdict'])

    def test_missing_events_file_fails(self):  # edge 1
        report = qa.run(self.clip(), self.dir / 'nope.json', None, None)
        self.assertEqual(report['exit_code'], 1)
        self.assertIn('contract.events', report['failed'])

    def test_invalid_fields_are_named(self):  # edge 1
        path = self.events(events=[{'frame': 1, 'phase': 'boom', 'force': 'heavy'}])
        data = json.loads(path.read_text())
        del data['texts']
        path.write_text(json.dumps(data))
        report = qa.run(self.clip(), path, None, None)
        msg = report['results'][0]['message']
        self.assertEqual(report['exit_code'], 1)
        self.assertIn('texts', msg)
        self.assertIn('phase', msg)

    def test_coverage_off_by_one_fails(self):  # edge 2
        report = self.run_qa(holds=[[31, N - 1]])
        self.assertEqual(self.status(report, 'contract.coverage'), ['fail'])

    def test_overlap_fails(self):
        report = self.run_qa(moving=[[0, 33]])
        self.assertEqual(self.status(report, 'contract.coverage'), ['fail'])

    def test_event_out_of_range_but_cut_at_end_allowed(self):
        ok = self.run_qa(events=[{'frame': N, 'phase': 'cut', 'force': 'light'}])
        bad = self.run_qa(events=[{'frame': N, 'phase': 'impact', 'force': 'light'}])
        self.assertEqual(self.status(ok, 'contract.event_range'), ['pass'])
        self.assertEqual(self.status(bad, 'contract.event_range'), ['fail'])

    def test_variable_frame_rate_fails(self):  # edge 3
        item, fps = px.cfr_check({'r_frame_rate': '30/1', 'avg_frame_rate': '2700/91'})
        self.assertEqual((item['status'], fps), ('fail', None))
        item, fps = px.cfr_check({'r_frame_rate': '30/1', 'avg_frame_rate': '30/1'})
        self.assertEqual((item['status'], fps), ('pass', 30.0))

    def test_fps_mismatch_fails(self):
        self.assertIn('contract.fps', self.run_qa(fps=25)['failed'])

    def test_source_hash_mismatch_fails(self):  # edge 12
        (self.dir / 'src.py').write_text('X = 2\n')
        report = self.run_qa()
        self.assertEqual(self.status(report, 'contract.source_sha256'), ['fail'])
        self.assertEqual(report['exit_code'], 1)

    def test_empty_source_files_rejected(self):  # edge 12
        self.assertIn('contract.events', self.run_qa(source_files={})['failed'])


class PixelTests(Case):
    def test_encoded_static_hold_passes_and_moving_hold_fails(self):  # edge 5
        frames = frames_with_box(xs=[f * 4 + 10 for f in range(N)])
        report = qa.run(self.clip(frames), self.events(), None, self.dir / 'r.json')
        self.assertEqual(self.status(report, 'pixel.holds'), ['fail'])
        self.assertEqual(self.status(report, 'pixel.tail_still'), ['fail'])
        self.assertTrue(list(self.dir.glob('pixel.holds-f*.png')))

    def test_hold_allows_short_settle_then_must_be_still(self):
        frames = rgb(frames_with_box(40, xs=[40] * 40))
        frames[11:13, 30:40, 41:51] = frames[11:13, 30:40, 40:50]   # 1px settle wobble, grace frames
        self.assertEqual(px.check_holds(px.measure(frames), [[10, 40]])['status'], 'pass')
        frames[20:30] = rgb(frames_with_box(10, xs=[45] * 10))      # 5px off after the grace window
        self.assertEqual(px.check_holds(px.measure(frames), [[10, 40]])['frames'][0], 20)

    def test_tail_rejects_slow_drift(self):
        tail = lambda xs: px.check_tail(px.measure(rgb(frames_with_box(xs=xs))))['status']  # noqa: E731
        self.assertEqual((tail([40] * 60), tail([40] * 55 + [41, 42, 43, 44, 45])), ('pass', 'fail'))

    def test_same_palette_cut_is_caught(self):
        # Real case: S18 v002 frame 330 -> its end frame differs by only 5.21.
        step = np.full(60, 0.1, np.float32)
        step[40] = 5.2
        self.assertEqual(px.check_cuts(step, set())['frames'], [40])
        step[40] = 1.5                # below CUT_MIN: ordinary fast motion
        self.assertEqual(px.check_cuts(step, set())['status'], 'pass')

    def test_holds_longer_than_clip_do_not_crash(self):
        still = px.measure(rgb(frames_with_box(10, xs=[40] * 10)))  # spans past the clip are clamped
        self.assertEqual(px.check_holds(still, [[5, 20]])['status'], 'pass')

    def test_undeclared_cut_fails_declared_cut_passes(self):  # edge 4
        frames = frames_with_box()
        frames[40:] = 255 - frames[40:]
        clip = self.clip(frames)
        cut = {'frame': 40, 'phase': 'cut', 'force': 'heavy'}
        spans = {'moving': [[0, 31], [40, 41]], 'holds': [[31, 40], [41, N]]}
        bad = qa.run(clip, self.events(**spans), None, None)
        good = qa.run(clip, self.events(events=[cut], **spans), None, None)
        self.assertEqual(self.status(bad, 'pixel.hard_cut'), ['fail'])
        self.assertEqual(bad['results'][[r['name'] for r in bad['results']].index(
            'pixel.hard_cut')]['frames'], [40])
        self.assertEqual(self.status(good, 'pixel.hard_cut'), ['pass'])

    def test_fade_and_slow_push_are_not_cuts_or_spikes(self):  # edge 6
        bg = background().astype(np.float32)
        frames = np.stack([np.clip(bg * (1 + 0.6 * f / N), 0, 255) for f in range(N)])
        step = px.steps(rgb(frames.astype(np.uint8)))
        g = rgb(frames.astype(np.uint8))
        self.assertEqual(px.check_cuts(step, set())['status'], 'pass')
        self.assertEqual(px.check_spikes(px.measure(g))['status'], 'pass')

    def test_single_frame_flip_fails(self):  # edge 6 counterpart
        frames = frames_with_box()
        frames[20, 20:150, 100:220] = 255 - frames[20, 20:150, 100:220]
        g = rgb(frames)
        result = px.check_spikes(px.measure(g))
        self.assertEqual((result['status'], result['frames']), ('fail', [20]))

    def test_caption_band_intrusion_fails(self):
        frames = frames_with_box()
        g = rgb(frames)
        self.assertEqual(px.check_band(g)['status'], 'pass')
        for f in range(10, N):
            frames[f, 150:168, 10 + f:60 + f] = 250
        result = px.check_band(rgb(frames))
        self.assertEqual((result['status'], result['frames'][0]), ('fail', 10))

    def test_stall_inside_moving_is_warning_only(self):
        frames = frames_with_box(xs=[min(f, 5) * 4 + 10 for f in range(N)])
        report = qa.run(self.clip(frames), self.events(), None, None)
        self.assertEqual(self.status(report, 'pixel.moving_stall'), ['warn'])
        self.assertEqual(report['exit_code'], 3)


class TextTests(Case):
    def setUp(self):
        super().setUp()
        make_font(self.dir / 'f.ttf')

    def test_whitespace_skipped_and_known_chars_pass(self):  # edge 7
        report = self.run_qa(texts=[{'text': 'A B\n!', 'px': 30}], fonts=['f.ttf'])
        self.assertEqual(self.status(report, 'text.glyphs'), ['pass'])

    def test_punctuation_and_emoji_are_checked(self):  # edge 7
        report = self.run_qa(texts=[{'text': 'A，😀', 'px': 30}], fonts=['f.ttf'])
        missing = [r for r in report['results'] if r['name'] == 'text.glyphs'][0]
        self.assertEqual([m['char'] for m in missing['measured']['missing']], ['，', '😀'])

    def test_any_listed_font_may_supply_a_glyph(self):
        make_font(self.dir / 'g.ttf', 'C')
        report = self.run_qa(texts=[{'text': 'AC', 'px': 30}], fonts=['f.ttf', 'g.ttf'])
        self.assertEqual(self.status(report, 'text.glyphs'), ['pass'])

    def test_missing_or_broken_font_fails(self):  # edge 8
        (self.dir / 'bad.ttf').write_bytes(b'not a font')
        for font in ('absent.ttf', 'bad.ttf'):
            report = self.run_qa(texts=[{'text': 'A', 'px': 30}], fonts=[font])
            self.assertEqual(self.status(report, 'text.glyphs'), ['fail'])

    def test_texts_require_fonts(self):
        self.assertIn('contract.events', self.run_qa(texts=[{'text': 'A', 'px': 30}])['failed'])

    def test_small_text_fails(self):
        report = self.run_qa(texts=[{'text': 'A', 'px': 10}], fonts=['f.ttf'])
        self.assertEqual(self.status(report, 'text.min_px'), ['fail'])


MODULE = '''
from helper import OFFSET
DURATION = 60
def probes(frame):
    {body}
INVARIANTS = {invariants}
'''


class CausalBase(Case):
    def module(self, invariants, body='return {"d": 50 - frame + OFFSET, "count": 1 if frame < 10 else 2}'):
        (self.dir / 'helper.py').write_text('OFFSET = 0\n')
        path = self.dir / 'anim.py'
        path.write_text(MODULE.format(body=body, invariants=repr(invariants)))
        return path

    def causal(self, report):
        return {r['name']: r for r in report['results'] if r['layer'] == 3}

    def run_qa(self, module=None, **over):
        if module is not None and 'source_files' not in over:
            over['source_files'] = {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                                    for p in (self.dir / 'anim.py', self.dir / 'helper.py') if p.exists()}
        return super().run_qa(module, **over)


class CausalTests(CausalBase):
    def test_unlisted_module_fails_source_binding(self):  # review 5
        path = self.module([{'kind': 'always', 'probe': 'd', 'frames': [0, 10], 'min': 40}])
        report = Case.run_qa(self, path)
        self.assertEqual(self.causal(report)['causal.source_binding']['status'], 'fail')
        self.assertEqual(report['exit_code'], 1)

    def test_non_list_invariants_fail(self):  # review 6
        for value in ({}, False, 0):
            path = self.module([])
            path.write_text(path.read_text().replace('INVARIANTS = []', f'INVARIANTS = {value!r}'))
            report = self.run_qa(module=path)
            self.assertEqual(report['exit_code'], 1, value)
            self.assertIn('causal.contract', report['failed'])

    def test_changes_event_type_and_unlabeled_events(self):  # review 4
        events = [{'frame': 10, 'phase': 'impact', 'force': 'light'}]
        for event in ([], None):
            inv = {'kind': 'changes', 'probe': 'count', 'event': event, 'within': 2, 'delta': 1}
            report = self.run_qa(module=self.module([inv]), events=events)
            self.assertEqual(report['exit_code'], 1)
            self.assertIn('causal[0].changes', report['failed'])

    def test_sibling_helper_not_reused_across_runs(self):  # review 8
        inv = [{'kind': 'always', 'probe': 'd', 'frames': [0, 1], 'min': 50, 'max': 50}]
        path = self.module(inv)
        self.assertEqual(self.run_qa(module=path)['exit_code'], 0)
        (self.dir / 'helper.py').write_text('OFFSET = 7\n')
        self.assertEqual(self.run_qa(module=path)['exit_code'], 1)
        self.assertNotIn('helper', __import__('sys').modules)

    def test_sometime_and_always_pass_fail(self):
        events = [{'frame': f, 'phase': 'impact', 'force': 'heavy'} for f in (5, 50)]
        good = self.module([{'kind': 'sometime', 'probe': 'd', 'frames': [48, 53], 'max': 2},
                            {'kind': 'always', 'probe': 'd', 'frames': [0, 10], 'min': 40}])
        report = self.run_qa(module=good, events=events)
        self.assertEqual(report['exit_code'], 0)
        bad = self.module([{'kind': 'sometime', 'probe': 'd', 'frames': [3, 8], 'max': 2},
                           {'kind': 'always', 'probe': 'd', 'frames': [0, 20], 'min': 40}])
        report = self.run_qa(module=bad, events=events)
        results = [r for n, r in self.causal(report).items() if n.startswith('causal[')]
        self.assertEqual([r['status'] for r in results], ['fail', 'fail'])
        self.assertEqual(results[1]['frames'], list(range(11, 20)))

    def test_changes_pass_and_fail(self):
        events = [{'frame': 10, 'phase': 'impact', 'label': 'chip', 'force': 'light'}]
        inv = {'kind': 'changes', 'probe': 'count', 'event': 'chip', 'within': 2, 'delta': 1}
        self.assertEqual(self.run_qa(module=self.module([inv]), events=events)['exit_code'], 0)
        inv['delta'] = 2
        self.assertEqual(self.run_qa(module=self.module([inv]), events=events)['exit_code'], 1)

    def test_changes_unknown_label_fails(self):  # edge 10
        inv = {'kind': 'changes', 'probe': 'count', 'event': 'ghost', 'within': 2, 'delta': 1}
        report = self.run_qa(module=self.module([inv]))
        self.assertIn('ghost', self.causal(report)['causal[0].changes']['message'])
        self.assertEqual(report['exit_code'], 1)

    def test_probe_exception_and_missing_key_report_frames(self):  # edge 9
        body = 'if frame == 7:\n        raise ValueError("x")\n    return {"d": 0} if frame != 9 else {}'
        inv = [{'kind': 'always', 'probe': 'd', 'frames': [0, 20], 'max': 1}]
        report = self.run_qa(module=self.module(inv, body))
        probes = self.causal(report)['causal.probes']
        self.assertEqual((probes['status'], probes['frames']), ('fail', [7, 9]))

    def test_invalid_invariant_fails(self):
        report = self.run_qa(module=self.module([{'kind': 'always', 'probe': 'd', 'frames': [0, 99]}]))
        self.assertEqual(report['exit_code'], 1)

    def test_module_without_invariants_is_partial(self):  # edge 11
        report = self.run_qa(module=self.module([]))
        self.assertEqual(report['exit_code'], 3)


class Round2CausalTests(CausalBase):
    def test_preloaded_sibling_does_not_override_source(self):  # A: sys.modules
        import sys, types
        inv = [{'kind': 'always', 'probe': 'd', 'frames': [0, 1], 'min': 50, 'max': 50}]
        path = self.module(inv)
        sys.modules['helper'] = types.SimpleNamespace(OFFSET=100)
        try:
            self.assertEqual(self.run_qa(module=path)['exit_code'], 0)
        finally:
            del sys.modules['helper']

    def test_stale_pyc_is_not_executed(self):  # A: same size + mtime .pyc
        import os, py_compile, importlib.util as iu
        inv = [{'kind': 'always', 'probe': 'd', 'frames': [0, 1], 'min': 50, 'max': 50}]
        path = self.module(inv)
        helper = self.dir / 'helper.py'
        helper.write_text('OFFSET = 7\n')
        os.utime(helper, (1_700_000_000, 1_700_000_000))
        py_compile.compile(str(helper), cfile=iu.cache_from_source(str(helper)))
        helper.write_text('OFFSET = 0\n')
        os.utime(helper, (1_700_000_000, 1_700_000_000))
        self.assertEqual(self.run_qa(module=path)['exit_code'], 0)

    def test_system_exit_in_module_or_probes_is_a_failure(self):  # A: SystemExit
        inv = [{'kind': 'always', 'probe': 'd', 'frames': [0, 1], 'max': 99}]
        for body in ('raise SystemExit(0)', 'return {"d": 0}'):
            path = self.module(inv, body)
            if body.startswith('return'):
                path.write_text('raise SystemExit(0)\n' + path.read_text())
            out = self.dir / 'qa.json'
            events = self.events(source_files={'anim.py': hashlib.sha256(path.read_bytes()).hexdigest()})
            code = qa.main(['--clip', str(self.clip()), '--events', str(events),
                            '--module', str(path), '--out', str(out)])
            self.assertEqual(code, 1)
            self.assertIn('causal.child', json.loads(out.read_text())['failed'])

    def test_non_serializable_invariants_fail(self):  # A: JSON boundary
        path = self.module([])
        path.write_text(path.read_text().replace('INVARIANTS = []', 'INVARIANTS = [object()]'))
        self.assertIn('causal.contract', self.run_qa(module=path)['failed'])

    def test_changes_event_out_of_range_rejected(self):  # B2
        events = [{'frame': N + 1, 'phase': 'cut', 'label': 'late', 'force': 'light'}]
        inv = {'kind': 'changes', 'probe': 'count', 'event': 'late', 'within': 2, 'delta': 1}
        report = self.run_qa(module=self.module([inv]), events=events)
        self.assertIn('causal[0].changes', report['failed'])

    def test_duplicate_changes_label_rejected(self):  # B6
        events = [{'frame': 3, 'phase': 'impact', 'label': 'chip', 'force': 'light'},
                  {'frame': 10, 'phase': 'impact', 'label': 'chip', 'force': 'light'}]
        inv = {'kind': 'changes', 'probe': 'count', 'event': 'chip', 'within': 2, 'delta': 1}
        report = self.run_qa(module=self.module([inv]), events=events)
        self.assertIn('出现 2 次', self.causal(report)['causal[0].changes']['message'])

    def test_nul_in_module_binding_path_fails(self):  # B4 (binding)
        item = qa.source_binding('a\x00.py', {'source_files': {'a\x00.py': 'x'}}, self.dir)
        self.assertEqual(item['status'], 'fail')


class Round2InputTests(Case):
    def test_clip_name_must_match(self):  # B1
        self.assertIn('contract.events', self.run_qa(clip=None)['failed'])
        self.assertIn('contract.events', self.run_qa(clip='')['failed'])
        self.assertIn('contract.clip_name', self.run_qa(clip='other.mp4')['failed'])

    def test_huge_ints_are_rejected_not_raised(self):  # B3
        huge = 10 ** 400
        self.assertFalse(qa.is_num(huge))
        report = self.run_qa(fps=huge, texts=[{'text': 'A', 'px': huge}])
        self.assertIn('contract.events', report['failed'])

    def test_nul_in_source_path_is_reported(self):  # B4 (hash)
        report = self.run_qa(source_files={'a\x00.py': 'x'})
        self.assertEqual(self.status(report, 'contract.source_sha256'), ['fail'])

    def test_zero_decoded_frames_fail_without_crash(self):  # B5
        from unittest import mock
        empty = np.zeros((0, H, W, 3), np.uint8)
        with mock.patch.object(px, 'decode_rgb', return_value=empty):
            report = self.run_qa()
        self.assertEqual(self.status(report, 'contract.video'), ['fail'])
        self.assertFalse([r for r in report['results'] if r['name'].startswith('pixel.')])

    def test_out_in_missing_directory_is_created(self):  # B7
        frames = frames_with_box(xs=[f * 4 + 10 for f in range(N)])
        out = self.dir / 'new' / 'deeper' / 'qa.json'
        code = qa.main(['--clip', str(self.clip(frames)), '--events', str(self.events()),
                        '--out', str(out)])
        self.assertEqual(code, 1)
        self.assertTrue(out.exists())
        self.assertTrue(list(out.parent.glob('pixel.holds-f*.png')))

    def test_unwritable_out_returns_verdict(self):  # B7
        blocker = self.dir / 'file'
        blocker.write_text('x')
        code = qa.main(['--clip', str(self.clip()), '--events', str(self.events()),
                        '--out', str(blocker / 'qa.json')])
        self.assertEqual(code, 3)


class ReviewTests(Case):
    def test_isoluminant_color_flicker_in_hold_fails(self):  # review 1
        a = np.zeros((N, H, W, 3), np.uint8)
        a[:] = (0, 60, 0)
        a[1::2] = (24, 0, 246)
        m = px.measure(a)
        self.assertEqual(px.check_holds(m, [[0, N]])['status'], 'fail')
        self.assertEqual(px.check_tail(m)['status'], 'fail')

    def test_spans_past_clip_report_instead_of_crash(self):  # review 2
        out = self.dir / 'qa.json'
        code = qa.main(['--clip', str(self.clip()), '--events',
                        str(self.events(moving=[[0, 31]], holds=[[31, N + 1]])), '--out', str(out)])
        self.assertEqual(code, 1)
        self.assertIn('contract.coverage', json.loads(out.read_text())['failed'])
        report = self.run_qa(moving=[[0, N + 1]], holds=[])
        self.assertIn('contract.coverage', report['failed'])

    def test_non_string_phase_force_are_contract_failures(self):  # review 3
        report = self.run_qa(events=[{'frame': 1, 'phase': [], 'force': {}}])
        self.assertIn('contract.events', report['failed'])
        self.assertIn('phase', report['results'][0]['message'])

    def test_exactly_24_still_frames_pass_tail(self):  # review 7
        still = rgb(np.repeat(background()[None], 24, axis=0))
        self.assertEqual(px.check_tail(px.measure(still))['status'], 'pass')
        self.assertEqual(px.check_tail(px.measure(still[:23]))['status'], 'fail')


class CliTests(Case):
    def test_main_writes_report_and_returns_exit_code(self):
        out = self.dir / 'qa.json'
        code = qa.main(['--clip', str(self.clip()), '--events', str(self.events()),
                        '--out', str(out)])
        self.assertEqual(code, 3)
        self.assertEqual(json.loads(out.read_text())['exit_code'], 3)


if __name__ == '__main__':
    unittest.main()
