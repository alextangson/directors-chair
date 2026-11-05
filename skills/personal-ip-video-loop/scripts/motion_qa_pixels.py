#!/usr/bin/env python3
"""Layer 1 pixel checks for motion_qa: decode, CFR, holds, cuts, spikes, caption band."""
import json
import re
import subprocess
from fractions import Fraction
from pathlib import Path
import numpy as np

SMALL_W, SMALL_H = 320, 180
CANVAS_H = 1080
# Thresholds: mean absolute RGB difference (all channels, 0-255) on 320x180 frames.
# Recalibrated 2026-11-06 with the RGB metric on S18 v005/v006 and S03 v002:
# approved tails <= 0.027; S03's hold settles 0.120/0.062/0.090 in its first 3 frames,
# then <= 0.040; legit motion steps <= 3.01 (median 0.09-0.29); caption band <= 0.163.
# S18 v002 f330 vs f375 differ by 4.67, so CUT_MIN stays at 2.0 (CUT_RATIO guards motion).
STILL_MAX = 0.05
SETTLE_GRACE = 3
SETTLE_MAX = 0.2
STALL_MAX = 0.05
TAIL_FRAMES = 24
CUT_MIN = 2.0
CUT_RATIO = 4.0
SPIKE_MIN = 1.5
SPIKE_RETURN = 0.35
BAND_ROWS = (900, 1010)
BAND_MAX = 0.5
STALL_FRAMES = 15


def result(name, layer, status, frames=None, measured=None, message=''):
    return {'name': name, 'layer': layer, 'status': status,
            'frames': list(frames or []), 'measured': measured, 'message': message}


def decode_rgb(path):
    proc = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(path),
        '-vf', f'scale={SMALL_W}:{SMALL_H}', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'],
        capture_output=True)
    if proc.returncode != 0 or proc.stderr:
        raise RuntimeError(proc.stderr.decode(errors='replace') or 'ffmpeg failed')
    return np.frombuffer(proc.stdout, np.uint8).reshape(-1, SMALL_H, SMALL_W, 3)


def probe_stream(path):
    out = subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=r_frame_rate,avg_frame_rate,width,height',
        '-of', 'json', str(path)])
    return json.loads(out)['streams'][0]


def cfr_check(stream):
    """Constant frame rate means r_frame_rate == avg_frame_rate (as temporal_source_check)."""
    try:
        rate, avg = Fraction(stream['r_frame_rate']), Fraction(stream['avg_frame_rate'])
    except (KeyError, ValueError, ZeroDivisionError):
        return result('contract.cfr', 1, 'fail', message='无法读取帧率'), None
    if rate <= 0 or rate != avg:
        return result('contract.cfr', 1, 'fail', measured={'r': str(rate), 'avg': str(avg)},
                      message='可变帧率（r_frame_rate 与 avg_frame_rate 不一致）'), None
    return result('contract.cfr', 1, 'pass', measured=float(rate)), float(rate)


def frame_diff(x, y):
    """Mean absolute difference over all RGB channels (catches isoluminant changes)."""
    return float(np.abs(x.astype(np.int16) - y.astype(np.int16)).mean())


def steps(rgb):
    """steps[f] = frame_diff(f-1, f); steps[0] = 0. Per-frame loop keeps memory small."""
    out = np.zeros(len(rgb), np.float32)
    for f in range(1, len(rgb)):
        out[f] = frame_diff(rgb[f - 1], rgb[f])
    return out


def clamp_spans(spans, n):
    return [[max(0, a), min(b, n)] for a, b in spans if min(b, n) > max(0, a)]


def check_holds(step, holds):
    """A hold may settle for SETTLE_GRACE frames, then must be still."""
    bad, peak = [], 0.0
    for a, b in holds:
        for f in range(a + 1, min(b, len(step))):
            limit = SETTLE_MAX if f <= a + SETTLE_GRACE else STILL_MAX
            peak = max(peak, float(step[f]))
            if step[f] > limit:
                bad.append(f)
    status = 'fail' if bad else 'pass'
    return result('pixel.holds', 1, status, bad, round(peak, 4),
                  f'holds 前 {SETTLE_GRACE} 帧允许落定余晃 ≤{SETTLE_MAX}，之后 ≤{STILL_MAX}')


def check_tail(step):
    n = len(step)
    if n < TAIL_FRAMES:
        return result('pixel.tail_still', 1, 'fail', message=f'成片不足 {TAIL_FRAMES} 帧')
    start = max(1, n - TAIL_FRAMES + 1)
    seg = step[start:]
    bad = [start + int(i) for i in np.nonzero(seg > STILL_MAX)[0]]
    return result('pixel.tail_still', 1, 'fail' if bad else 'pass', bad,
                  round(float(seg.max()), 4), f'末尾 {TAIL_FRAMES} 帧必须静止')


def check_cuts(step, cut_frames):
    bad, peak = [], 0.0
    for f in range(1, len(step)):
        window = np.concatenate([step[max(1, f - 5):f], step[f + 1:f + 6]])
        local = float(np.median(window)) if len(window) else 0.0
        if step[f] >= CUT_MIN and step[f] >= CUT_RATIO * max(local, 0.1):
            if f not in cut_frames:
                bad.append(f)
                peak = max(peak, float(step[f]))
    return result('pixel.hard_cut', 1, 'fail' if bad else 'pass', bad, round(peak, 4),
                  '未声明 phase=cut 的相邻帧突变')


def check_spikes(rgb, step):
    bad, measured = [], []
    for f in range(1, len(rgb) - 1):
        a, b = float(step[f]), float(step[f + 1])
        if min(a, b) < SPIKE_MIN:
            continue
        c = frame_diff(rgb[f + 1], rgb[f - 1])
        if c <= SPIKE_RETURN * min(a, b):
            bad.append(f)
            measured.append([round(a, 3), round(b, 3), round(c, 3)])
    return result('pixel.single_frame_spike', 1, 'fail' if bad else 'pass', bad,
                  measured[:10], 'A-B-A 单帧跳变')


def check_band(rgb, rows=BAND_ROWS):
    h = rgb.shape[1]
    top, bottom = int(rows[0] * h / CANVAS_H), int(np.ceil(rows[1] * h / CANVAS_H))
    dev = np.array([frame_diff(rgb[f, top:bottom], rgb[0, top:bottom]) for f in range(len(rgb))])
    bad = [int(i) for i in np.nonzero(dev > BAND_MAX)[0]]
    return result('pixel.caption_band', 1, 'fail' if bad else 'pass', bad,
                  round(float(dev.max()), 4), f'字幕带 y{rows[0]}-{rows[1]} 不得有东西动进来')


def check_stalls(step, moving):
    runs = []
    for a, b in moving:
        start = None
        b = min(b, len(step))
        for f in range(a + 1, b + 1):
            still = f < b and step[f] <= STALL_MAX
            if still and start is None:
                start = f
            elif not still and start is not None:
                if f - start >= STALL_FRAMES:
                    runs.append([start - 1, f])
                start = None
    frames = [r[0] for r in runs]
    return result('pixel.moving_stall', 1, 'warn' if runs else 'pass', frames, runs,
                  f'moving 区间内连续 {STALL_FRAMES}+ 帧几乎不变（只提示）')


def contact_sheet(rgb, frame, path):
    from PIL import Image, ImageDraw
    picks = [f for f in range(frame - 2, frame + 3) if 0 <= f < len(rgb)]
    sheet = Image.new('RGB', (SMALL_W * len(picks), SMALL_H + 20), 'black')
    draw = ImageDraw.Draw(sheet)
    for i, f in enumerate(picks):
        sheet.paste(Image.fromarray(rgb[f]), (i * SMALL_W, 20))
        draw.text((i * SMALL_W + 4, 4), f'frame {f}' + (' *' if f == frame else ''), fill='white')
    sheet.save(path)
    return str(path)


def pixel_checks(rgb, holds, moving, cut_frames):
    n = len(rgb)
    holds, moving = clamp_spans(holds, n), clamp_spans(moving, n)
    step = steps(rgb)
    return [check_holds(step, holds), check_tail(step), check_cuts(step, cut_frames),
            check_spikes(rgb, step), check_band(rgb), check_stalls(step, moving)]


def write_sheets(rgb, results, out_dir, limit=3):
    out_dir = Path(out_dir)
    for item in results:
        if item['status'] != 'fail' or not item['frames']:
            continue
        safe = re.sub(r'[^\w.-]+', '_', item['name'])
        item['sheets'] = [contact_sheet(rgb, f, out_dir / f'{safe}-f{f}.png')
                          for f in item['frames'][:limit] if 0 <= f < len(rgb)]
