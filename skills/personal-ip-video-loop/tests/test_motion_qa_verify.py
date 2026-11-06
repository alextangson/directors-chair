"""Verifier edge tests for motion_qa (2026-11-06).

Tests marked FINDING encode the spec's expected verdict and currently FAIL on purpose:
they document a real bug, not a test to be bent until green. Everything else passes and
pins behaviour checked against spec §5 / §9.
"""
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import numpy as np

spec = importlib.util.spec_from_file_location(
    'motion_qa_verify_target', Path(__file__).resolve().parents[1] / 'scripts/motion_qa.py')
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)

W, H = 640, 360           # 1/3 of 1920x1080; band rows scale to y300-337
BG = np.array([20, 54, 110], np.uint8)
GRID = np.array([31, 74, 140], np.uint8)
S18_DIR = Path('/tmp/mqa-cal/v005')


def canvas():
    img = np.empty((H, W, 3), np.uint8)
    img[:] = BG
    img[::20, :] = GRID
    img[:, ::20] = GRID
    return img


def encode(frames, path, extra=('-preset', 'fast', '-crf', '18')):
    cmd = ['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}',
           '-framerate', '30', '-i', '-', '-c:v', 'libx264', *extra, '-pix_fmt', 'yuv420p', str(path)]
    subprocess.run(cmd, input=np.ascontiguousarray(frames).tobytes(), check=True)


def box(img, x, y, w, h, color=(242, 239, 230)):
    x0, y0 = max(0, int(round(x))), max(0, int(round(y)))
    x1, y1 = min(W, int(round(x + w))), min(H, int(round(y + h)))
    if x1 > x0 and y1 > y0:
        img[y0:y1, x0:x1] = color
    return img


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.src = self.dir / 'shot.py'
        self.src.write_text('X = 1\n')

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, frames, moving, holds, events=(), texts=(), fonts=None, module_text=None):
        if module_text is not None:
            self.src.write_text(module_text)
        encode(frames, self.dir / 'c.mp4')
        data = {'clip': 'c.mp4', 'fps': 30, 'events': list(events), 'moving': moving,
                'holds': holds, 'texts': list(texts),
                'source_files': {'shot.py': hashlib.sha256(self.src.read_bytes()).hexdigest()}}
        if fonts:
            data['fonts'] = fonts
        (self.dir / 'c.motion-events.json').write_text(json.dumps(data, ensure_ascii=False))

    def run_qa(self, module=False):
        return qa.run(self.dir / 'c.mp4', self.dir / 'c.motion-events.json',
                      str(self.src) if module else None, self.dir / 'out' / 'r.json')

    def status(self, report, name):
        return next(r for r in report['results'] if r['name'] == name)


class LegitMotionFalsePositives(Base):
    """Spec §3/§5.6: continuous motion is not a hard cut; only single-frame jumps are."""

    def ease_out_frames(self, n_move, dist, w=140, h=100):
        frames = []
        for i in range(10 + n_move + 30):
            t = min(max(0, i - 10) / n_move, 1)
            frames.append(box(canvas(), 100 + dist * (1 - (1 - t) ** 3), 100, w, h))
        return np.stack(frames), 10 + n_move

    def test_finding_cubic_ease_out_move_is_not_a_hard_cut(self):
        """FINDING P1: a 420x300 card easing out over 300px in 10 frames (1080p terms)."""
        frames, end = self.ease_out_frames(10, 100)
        self.write(frames, [[0, end]], [[end, len(frames)]])
        cut = self.status(self.run_qa(), 'pixel.hard_cut')
        self.assertEqual(cut['status'], 'pass', cut)

    def test_finding_pop_in_scale_over_12_frames_is_not_a_hard_cut(self):
        """FINDING P1: a 600x400 panel popping in with ease-out-back over 12 frames."""
        frames = []
        for i in range(10 + 12 + 30):
            t = min(max(0.0, (i - 10) / 12), 1.0)
            s = 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2 if t > 0 else 0
            w, h = 200 * s, 133 * s
            frames.append(box(canvas(), 320 - w / 2, 150 - h / 2, w, h))
        self.write(np.stack(frames), [[0, 22]], [[22, 52]])
        cut = self.status(self.run_qa(), 'pixel.hard_cut')
        self.assertEqual(cut['status'], 'pass', cut)

    def test_slow_ease_in_out_cross_is_not_flagged(self):
        frames = []
        for i in range(10 + 12 + 30):
            t = min(max(0, i - 10) / 12, 1)
            frames.append(box(canvas(), 30 + 430 * (0.5 - 0.5 * np.cos(np.pi * t)), 100, 140, 100))
        self.write(np.stack(frames), [[0, 22]], [[22, 52]])
        report = self.run_qa()
        self.assertEqual(report['failed'], [], report['failed'])
        self.assertEqual(report['exit_code'], 3)


class DeclaredCut(Base):
    def cut_frames(self):
        a = box(canvas(), 100, 100, 140, 100)
        b = canvas()
        b[:] = (58, 29, 11)               # second scene: different background, same layout
        box(b, 380, 120, 140, 100)
        return np.stack([a] * 40 + [b] * 40)

    def test_finding_declared_full_scene_cut_passes(self):
        """FINDING P2: §5.4 says a cut declared with phase=cut is allowed, but the caption
        band compares every frame with frame 0, so any cut to a new background fails."""
        ev = [{'frame': 40, 'phase': 'cut', 'label': '切景', 'force': 'normal'}]
        self.write(self.cut_frames(), [], [[0, 40], [40, 80]], events=ev)
        report = self.run_qa()
        self.assertEqual(report['failed'], [], report['failed'])

    def test_undeclared_cut_fails(self):
        self.write(self.cut_frames(), [], [[0, 40], [40, 80]])
        report = self.run_qa()
        self.assertIn('pixel.hard_cut', report['failed'])
        self.assertEqual(self.status(report, 'pixel.hard_cut')['frames'], [40])

    def test_cut_declared_one_frame_early_still_fails(self):
        """Pins current semantics: the cut frame must be the first frame of the new shot."""
        a = box(canvas(), 100, 100, 140, 100)
        b = box(canvas(), 400, 100, 140, 100)
        ev = [{'frame': 39, 'phase': 'cut', 'label': '切景', 'force': 'normal'}]
        self.write(np.stack([a] * 40 + [b] * 40), [], [[0, 40], [40, 80]], events=ev)
        self.assertIn('pixel.hard_cut', self.run_qa()['failed'])


class SingleFrameFlip(Base):
    @unittest.skipUnless((S18_DIR / 'S18.mp4').exists(), 'calibration copy /tmp/mqa-cal/v005 missing')
    def test_finding_s18_style_body_flip_on_real_footage_is_caught(self):
        """FINDING P1: mirror the left character (crop 260x560 at 560,290) on frame 209 of the
        approved S18 v005, i.e. the spec §1 defect. steps 3.34/3.23, return diff 1.54 > 0.35*3.23."""
        clip = self.dir / 'S18.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(S18_DIR / 'S18.mp4'), '-filter_complex',
                        "[0]split[a][b];[b]crop=260:560:560:290,hflip[f];[a][f]overlay=560:290:enable='eq(n,209)'",
                        '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', str(clip)],
                       check=True)
        (self.dir / 'source').symlink_to(S18_DIR / 'source')
        ev = self.dir / 'S18.motion-events.json'
        ev.write_text((S18_DIR / 'S18.motion-events.json').read_text())
        report = qa.run(clip, ev, None, self.dir / 'out' / 'r.json')
        flagged = set(report['failed']) & {'pixel.single_frame_spike', 'pixel.hard_cut'}
        self.assertTrue(flagged, f'209 flip passed L1: exit {report["exit_code"]}')

    def test_large_one_frame_flip_is_caught(self):
        frames = []
        for i in range(80):
            img = canvas()
            x = 100 + i if i < 50 else 150
            if i == 30:
                box(img, x + 100, 60, 100, 160, (240, 240, 230))   # wrong side for one frame
            else:
                box(img, x, 60, 100, 160, (240, 240, 230))
            frames.append(img)
        self.write(np.stack(frames), [[0, 50]], [[50, 80]])
        self.assertIn('pixel.single_frame_spike', self.run_qa()['failed'])


PROBE_MODULE = '''import numpy as np
DURATION = 60


def probes(frame):
    return {{"count": {expr}}}


INVARIANTS = [{{"kind": "always", "probe": "count", "frames": [0, 60], "min": 0}}]
'''


class ProbeValues(Base):
    def still(self):
        return np.stack([box(canvas(), 100, 100, 140, 100)] * 60)

    def test_finding_numpy_int_probe_value_is_a_number(self):
        """FINDING P2: §9 says probes -> dict[str, number]; np.int64 is rejected on every frame
        as '缺少数值键 count' even though the key is present (np.float64 happens to work)."""
        self.write(self.still(), [], [[0, 60]], module_text=PROBE_MODULE.format(expr='np.int64(frame)'))
        report = self.run_qa(module=True)
        self.assertEqual(report['failed'], [], report['failed'])

    def test_numpy_float64_probe_value_is_accepted(self):
        self.write(self.still(), [], [[0, 60]], module_text=PROBE_MODULE.format(expr='np.float64(frame)'))
        self.assertEqual(self.run_qa(module=True)['exit_code'], 0)

    def test_probe_exception_reports_exact_frame(self):
        expr = '(1 / (frame - 17)) if frame == 17 else frame'
        self.write(self.still(), [], [[0, 60]], module_text=PROBE_MODULE.format(expr=expr))
        report = self.run_qa(module=True)
        self.assertEqual(self.status(report, 'causal.probes')['frames'], [17])


COUNTER_MODULE = '''DURATION = 60


def probes(frame):
    return {{"count": {expr}}}


INVARIANTS = [{{"kind": "changes", "probe": "count", "event": "加一", "within": 2, "delta": 1}}]
'''


class ChangesSemantics(Base):
    def run_counter(self, expr):
        ev = [{'frame': 30, 'phase': 'impact', 'label': '加一', 'force': 'light'}]
        self.write(np.stack([box(canvas(), 100, 100, 140, 100)] * 60), [], [[0, 60]], events=ev,
                   module_text=COUNTER_MODULE.format(expr=expr))
        return self.run_qa(module=True)

    def test_increment_at_event_passes(self):
        self.assertEqual(self.run_counter('1 if frame >= 30 else 0')['exit_code'], 0)

    def test_increment_at_edge_of_within_passes(self):
        self.assertEqual(self.run_counter('1 if frame >= 32 else 0')['exit_code'], 0)

    def test_increment_one_frame_too_late_fails(self):
        self.assertEqual(self.run_counter('1 if frame >= 33 else 0')['exit_code'], 1)

    def test_increment_before_event_fails(self):
        self.assertEqual(self.run_counter('1 if frame >= 29 else 0')['exit_code'], 1)

    def test_jump_by_two_with_delta_one_fails(self):
        self.assertEqual(self.run_counter('2 if frame >= 30 else 0')['exit_code'], 1)


class TextEdges(Base):
    def run_texts(self, texts, fonts):
        self.write(np.stack([canvas()] * 30), [], [[0, 30]], texts=texts, fonts=fonts)
        return self.run_qa()

    def make_font(self, chars):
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
        path = self.dir / f'f{len(list(self.dir.glob("*.ttf")))}.ttf'
        fb.save(str(path))
        return path.name

    def test_nbsp_tab_newline_are_skipped(self):
        font = self.make_font('AB')
        report = self.run_texts([{'text': 'A B\tA\nB　', 'px': 24}], [font])
        self.assertEqual(self.status(report, 'text.glyphs')['status'], 'pass')
        self.assertEqual(self.status(report, 'text.min_px')['status'], 'pass')

    def test_fullwidth_punctuation_is_checked(self):
        font = self.make_font('AB')
        report = self.run_texts([{'text': 'A，B', 'px': 30}], [font])
        missing = self.status(report, 'text.glyphs')['measured']['missing']
        self.assertEqual([m['codepoint'] for m in missing], ['U+FF0C'])

    def test_glyph_found_in_second_font_counts(self):
        report = self.run_texts([{'text': 'AZ', 'px': 30}], [self.make_font('A'), self.make_font('Z')])
        self.assertEqual(self.status(report, 'text.glyphs')['status'], 'pass')

    def test_fractional_px_below_24_fails(self):
        report = self.run_texts([{'text': 'A', 'px': 23.99}], [self.make_font('A')])
        self.assertEqual(self.status(report, 'text.min_px')['status'], 'fail')


if __name__ == '__main__':
    unittest.main()
