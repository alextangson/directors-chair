"""Round-2 fix spec §A/§B: per-cell pixel checks on synthetic 640x360 clips (1/3 of 1080p).

Sizes in comments are 1080p equivalents: a 40px disk here is the spec's 120px object, and a
1/3 px step here is a 1px step at 1080p.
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
    'motion_qa_cells_target', Path(__file__).resolve().parents[1] / 'scripts/motion_qa.py')
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)
px = qa.px

W, H = 640, 360
BG = np.array([20, 54, 110], np.float32)
INK = np.array([245, 185, 66], np.float32)
RECIPE = ('-preset', 'medium', '-crf', '18')   # spec §B encoding recipe
YY, XX = np.mgrid[0:H, 0:W].astype(np.float32)


def canvas():
    img = np.empty((H, W, 3), np.float32)
    img[:] = BG
    img[::20, :] = BG + 11
    img[:, ::20] = BG + 11
    return img


def disk(img, cx, cy, r, color=INK):
    """Anti-aliased disk: sub-pixel positions change the edge pixels, like a real renderer."""
    cover = np.clip(r + 0.5 - np.hypot(XX - cx, YY - cy), 0, 1)[..., None]
    return img * (1 - cover) + color * cover


def rect(img, x, y, w, h, color=INK):
    img[max(0, int(y)):max(0, int(y + h)), max(0, int(x)):max(0, int(x + w))] = color
    return img


def to8(frames):
    return np.clip(np.round(np.stack(frames)), 0, 255).astype(np.uint8)


class ClipCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        (self.dir / 'src.py').write_text('X = 1\n')

    def tearDown(self):
        self.tmp.cleanup()

    def qa(self, frames, moving, holds, events=()):
        cmd = ['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}',
               '-framerate', '30', '-i', '-', '-c:v', 'libx264', *RECIPE, '-pix_fmt', 'yuv420p',
               str(self.dir / 'c.mp4')]
        subprocess.run(cmd, input=to8(frames).tobytes(), check=True)
        data = {'clip': 'c.mp4', 'fps': 30, 'events': list(events), 'moving': moving,
                'holds': holds, 'texts': [],
                'source_files': {'src.py': hashlib.sha256(b'X = 1\n').hexdigest()}}
        (self.dir / 'c.json').write_text(json.dumps(data))
        return qa.run(self.dir / 'c.mp4', self.dir / 'c.json', None, self.dir / 'out' / 'r.json')

    def item(self, report, name):
        return next(r for r in report['results'] if r['name'] == name)


class StillnessPerCell(ClipCase):
    """§A stillness: the busiest cell decides, not the frame average."""

    def test_small_object_drifting_1px_per_frame_fails_tail(self):
        frames = [disk(canvas(), 420 + max(0, i - 30) / 3, 150, 20) for i in range(90)]
        report = self.qa(frames, [[0, 30]], [[30, 90]])
        self.assertIn('pixel.tail_still', report['failed'])
        self.assertIn('pixel.holds', report['failed'])

    def test_small_object_breathing_6px_at_the_end_fails(self):
        frames = [disk(canvas(), 420, 150, 20 + (2 * np.sin(i * 0.6) if i >= 30 else 0))
                  for i in range(90)]
        self.assertIn('pixel.tail_still', self.qa(frames, [[0, 30]], [[30, 90]])['failed'])

    def test_still_scene_after_dissolve_with_recipe_passes(self):
        a = rect(canvas(), 100, 100, 140, 100)
        b = rect(disk(canvas() * 0.6, 420, 200, 30), 100, 100, 140, 100)
        frames = [a * (1 - t) + b * t for t in np.clip((np.arange(70) - 20) / 10, 0, 1)]
        report = self.qa(frames, [[0, 30]], [[30, 70]])
        self.assertEqual(report['failed'], [], report['failed'])
        self.assertLess(self.item(report, 'pixel.tail_still')['measured'], px.TAIL_CELL_MAX / 4)

    def test_decaying_settle_wobble_inside_grace_and_threshold_passes(self):
        frames = [disk(canvas(), 300 + min(i, 20) * 6 + (1.5 * 0.5 ** (i - 20) if i > 20 else 0),
                       150, 20) for i in range(60)]
        self.assertEqual(self.qa(frames, [[0, 21]], [[21, 60]])['failed'], [])


class CutsAndSpikes(ClipCase):
    def test_fast_ease_out_start_from_rest_is_not_a_cut(self):
        frames = [rect(canvas(), 100 + 200 * (1 - (1 - min(max(i - 10, 0) / 8, 1)) ** 3), 100, 140, 100)
                  for i in range(48)]
        report = self.qa(frames, [[0, 18]], [[18, 48]])
        self.assertEqual(report['failed'], [], report['failed'])

    def test_box_jump_between_two_holds_is_a_cut_unless_declared(self):
        frames = [rect(canvas(), 100 if i < 40 else 400, 100, 140, 100) for i in range(80)]
        report = self.qa(frames, [], [[0, 40], [40, 80]])
        self.assertEqual(self.item(report, 'pixel.hard_cut')['frames'], [40])
        ev = [{'frame': 40, 'phase': 'cut', 'force': 'normal'}]
        self.assertEqual(self.qa(frames, [], [[0, 40], [40, 80]], ev)['failed'], [])

    def test_strobe_fast_cross_in_4_frames_is_not_a_spike(self):
        x = lambda i: 30 + 430 * (0.5 - 0.5 * np.cos(np.pi * min(max(i - 10, 0) / 4, 1)))  # noqa: E731
        frames = [rect(canvas(), x(i), 100, 140, 100) for i in range(44)]
        self.assertEqual(self.qa(frames, [[0, 14]], [[14, 44]])['failed'], [])

    def test_one_frame_mirrored_small_figure_during_slow_walk_is_a_spike(self):
        """A 120x240 (1080p) L-shaped figure mirrored on frame 40 while walking 1px/frame."""
        def figure(img, x, mirrored):
            img = rect(img, x + (27 if mirrored else 0), 150, 13, 80)
            return rect(img, x, 150, 40, 20)
        frames = [figure(canvas(), 200 + min(i, 80) / 3 * 3, i == 40) for i in range(110)]
        report = self.qa(frames, [[0, 80]], [[80, 110]])
        self.assertEqual(self.item(report, 'pixel.single_frame_spike')['frames'], [40])

    def test_overshoot_peak_of_pop_in_is_not_a_spike(self):
        def s(t):
            return 0 if t <= 0 else 1 + 2.70158 * (min(t, 1) - 1) ** 3 + 1.70158 * (min(t, 1) - 1) ** 2
        frames = [rect(canvas(), 320 - 100 * s((i - 10) / 12), 150 - 66 * s((i - 10) / 12),
                       200 * s((i - 10) / 12), 133 * s((i - 10) / 12)) for i in range(52)]
        self.assertEqual(self.qa(frames, [[0, 22]], [[22, 52]])['failed'], [])


class CaptionBand(ClipCase):
    """§A band: local change in y900-1010 fails; global change does not; no frame-0 reference."""

    def test_small_icon_sliding_in_band_fails(self):
        frames = [disk(canvas(), 60 + 7 * min(i, 40), 317, 7) for i in range(80)]
        report = self.qa(frames, [[0, 40]], [[40, 80]])
        self.assertEqual(self.item(report, 'pixel.caption_band')['frames'][0], 1)

    def test_fade_in_push_in_and_shake_pass(self):
        base = rect(canvas(), 230, 100, 140, 100)
        fade = [base * min(1, i / 15) for i in range(45)]
        self.assertNotIn('pixel.caption_band', self.qa(fade, [[0, 15]], [[15, 45]])['failed'])
        shake = [np.roll(base, {20: 4, 21: -3, 22: 2}.get(i, 0), axis=1) for i in range(50)]
        self.assertEqual(self.qa(shake, [[0, 23]], [[23, 50]])['failed'], [])

    def test_band_content_changed_since_frame_0_is_not_a_failure_by_itself(self):
        """Old rule compared with frame 0; a declared scene change must now pass."""
        a, b = canvas(), rect(canvas() * 0.5, 230, 100, 140, 100)
        ev = [{'frame': 30, 'phase': 'cut', 'force': 'normal'}]
        self.assertEqual(self.qa([a] * 30 + [b] * 30, [], [[0, 30], [30, 60]], ev)['failed'], [])


class CellHelpers(unittest.TestCase):
    def test_cell_grid_is_16_by_9_on_320x180(self):
        a = np.zeros((180, 320, 3), np.uint8)
        b = a.copy()
        b[0:20, 300:320] = 40
        d = px.cell_diff(a, b)
        self.assertEqual(d.shape, (9, 16))
        self.assertEqual((float(d[0, 15]), float(d.sum())), (40.0, 40.0))

    def test_label_cells_is_8_connected(self):
        mask = np.zeros((9, 16), bool)
        mask[0, 0] = mask[1, 1] = mask[5, 5] = True
        self.assertEqual(int(px.label_cells(mask).max()), 2)


if __name__ == '__main__':
    unittest.main()
