#!/usr/bin/env python3
"""Layer 1 pixel checks for motion_qa, measured per cell (CELL x CELL blocks of a 320x180 frame).

A whole-frame mean mixes local and global change: a small drifting object vanishes into it,
and a fast local move looks like a cut. Every check below therefore looks at a 16x9 grid of
cells, each scored by the mean absolute RGB difference (0-255) of its pixels.
"""
import json
import re
import subprocess
from fractions import Fraction
from pathlib import Path
import numpy as np

SMALL_W, SMALL_H = 320, 180
CANVAS_H = 1080
CELL = 20  # 16 x 9 cells on 320x180; a 120px object at 1080p is one cell
# ---- Thresholds. Calibration corpora (2026-11-06): /tmp/mqa-cal (S18 v005/v006, S03 v002,
# s03-before/fixed), /tmp/mqa-verify/fp (legit + defect scenarios), e2e/, s18flip/.
# Holds and tail compare every frame with the span's last frame (per cell, max over cells):
#   legit worst: S03 sign wobble in hold [112,164) at f115-116 = 2.40 (designed decaying settle);
#   codec: fp/dissolve fast/crf18 = 0.17. Defects: e2e tail pulse 8.08, fp/breath6 14.7, drift1 47.8.
HOLD_CELL_MAX = 4.0     # S03 2.40 -> 1.67x margin; e2e tail pulse 8.08 -> 2.0x
SETTLE_GRACE = 3        # frames a+1..a+3 of a hold may still settle (step-wise, per cell)
SETTLE_CELL_MAX = 9.0   # S03 hold [112,164) step f113 = 5.93 -> 1.5x margin
#   Tail: legit worst v005/v006 f352 vs f375 ~0.33 (hold settle frame), codec 0.17; defects as above.
TAIL_CELL_MAX = 1.0     # v005 0.33 -> 3x; e2e tail pulse 8.08 -> 8x
TAIL_FRAMES = 24
# Hard cut: global change energy at f (mean of cells) is a break point vs both neighbours.
#   legit worst ratio among frames with energy >= CUT_MIN: fp/pop_in f14 = 2.3; real S18 1.1.
#   cuts: e2e cut_block (local jump between holds) 92.9, cut_bg 281.8.
CUT_MIN = 2.0           # S18 v002 f330 -> end frame differs by 5.21 (real same-palette cut)
CUT_RATIO = 6.0         # pop_in 2.3 -> 2.6x margin; cut_block 92.9 -> 15x
CUT_FLOOR = 0.1
# Single-frame A-B-A. Seed cell: min(d(f-1,f), d(f,f+1)) >= SPIKE_CELL and d(f-1,f+1) <= half
# of it. Regions grow from seeds through cells changing >= SPIKE_CELL above the frame's median
# cell (so a fade/pan/push-in under a flipped figure no longer dilutes it). Per region:
#   return = sum d(f-1,f+1) / min(sum d(f-1,f), sum d(f,f+1)); mean = that min / cells;
#   outlier = that min / max(region change at f-1, at f+2).
#   flips: s18flip f209 ret 0.47 mean 28.9 outlier 2.93; fp/flipf_* ret 0.09-0.31, outlier >= 5.9;
#   e2e flip ret 0.0-0.22. Legit: fast_cross_4 ret 1.00, S18 walking >= 1.28, fast_cross_6 1.29;
#   pop12 overshoot mean 4.4; S03 chip flip mean 2.5; shake ret 0.51 mean 12.2 but outlier 1.23.
SPIKE_CELL = 1.0
SPIKE_CELL_RETURN = 0.5
SPIKE_RETURN = 0.7      # TIGHT: s18flip 0.47 -> 1.49x; fast_cross_4 1.00 -> 1.43x
SPIKE_MIN = 8.0         # flips >= 17.7 -> 2.2x; pop12 4.4 -> 1.8x
SPIKE_OUTLIER = 1.9     # s18flip 2.93 -> 1.54x; shake 1.23 -> 1.54x
# The outlier gate only exists for camera shake (return 0.51); exact returns skip it, so two
# flashes two frames apart (each one's neighbour is the other) still fail on return + energy.
SPIKE_EXACT = 0.25      # shake 0.51 -> 2.0x; flash / double flash 0.0; flipf_* 0.09-0.23
# Caption band: a band cell changes while most cells above the band do not.
#   band cells, real footage max 0.23 (s18flip), grid_pan/push_in 0.49; intrusions >= 6.1
#   (fp/band_icon20), e2e band label 4.2-13. Outside fraction when band moves: global
#   scenarios (fade, dissolve, shake, flash, cut_bg) >= 0.95; intrusions <= 0.13 (flipf_300x500).
BAND_ROWS = (900, 1010)
BAND_CELL = 2.0         # real 0.23 -> 8.7x; band_icon20 6.1 -> 3x
BAND_OUTSIDE_CELL = 0.3
BAND_GLOBAL_FRAC = 0.5  # global >= 0.95 -> 1.9x; intrusion 0.13 -> 3.8x
# moving_stall (hint only) keeps the whole-frame step: unchanged semantics.
STALL_MAX = 0.05
STALL_FRAMES = 15
TOOL_TIMEOUT = 300  # seconds for ffprobe / decoding the clip (a FIFO or stuck input must not hang)


def result(name, layer, status, frames=None, measured=None, message=''):
    return {'name': name, 'layer': layer, 'status': status,
            'frames': list(frames or []), 'measured': measured, 'message': message}


def run_tool(cmd, label):
    try:
        return subprocess.run(cmd, capture_output=True, timeout=TOOL_TIMEOUT, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        raise RuntimeError(f'{label} 超过 {TOOL_TIMEOUT}s 未结束') from None


def decode_rgb(path):
    proc = run_tool(['ffmpeg', '-v', 'error', '-i', str(path), '-map', '0:v:0',
        '-vf', f'scale={SMALL_W}:{SMALL_H}', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], '解码成片')
    if proc.returncode != 0 or proc.stderr:
        raise RuntimeError(proc.stderr.decode(errors='replace') or 'ffmpeg failed')
    return np.frombuffer(proc.stdout, np.uint8).reshape(-1, SMALL_H, SMALL_W, 3)


def probe_stream(path):
    proc = run_tool(['ffprobe', '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=r_frame_rate,avg_frame_rate,width,height,pix_fmt',
        '-of', 'json', str(path)], 'ffprobe')
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.decode(errors='replace') or 'ffprobe failed')
    return json.loads(proc.stdout)['streams'][0]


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
    """Whole-frame mean absolute difference over all RGB channels."""
    return float(np.abs(x.astype(np.int16) - y.astype(np.int16)).mean())


def cell_diff(x, y):
    """(rows, cols) grid of per-cell mean absolute RGB difference."""
    d = np.abs(x.astype(np.int16) - y.astype(np.int16))
    h, w = d.shape[0] // CELL * CELL, d.shape[1] // CELL * CELL
    return d[:h, :w].reshape(h // CELL, CELL, w // CELL, CELL, -1).mean(axis=(1, 3, 4))


def steps(rgb):
    """steps[f] = frame_diff(f-1, f); steps[0] = 0. Per-frame loop keeps memory small."""
    out = np.zeros(len(rgb), np.float32)
    for f in range(1, len(rgb)):
        out[f] = frame_diff(rgb[f - 1], rgb[f])
    return out


def measure(rgb):
    """Per-cell steps D[f] = d(f-1, f), skips S[f] = d(f-1, f+1) and energy = mean cell step."""
    n = len(rgb)
    shape = (n,) + cell_diff(rgb[0], rgb[0]).shape
    d, s = np.zeros(shape, np.float32), np.zeros(shape, np.float32)
    for f in range(1, n):
        d[f] = cell_diff(rgb[f - 1], rgb[f])
        if f + 1 < n:
            s[f] = cell_diff(rgb[f - 1], rgb[f + 1])
    return {'rgb': rgb, 'D': d, 'S': s, 'energy': d.mean(axis=(1, 2))}


def clamp_spans(spans, n):
    return [[max(0, a), min(b, n)] for a, b in spans if min(b, n) > max(0, a)]


def still_against_end(rgb, frames, end, limit):
    """Frames whose busiest cell differs from frame `end` by more than limit; plus the peak."""
    bad, peak = [], 0.0
    for f in frames:
        v = float(cell_diff(rgb[f], rgb[end]).max())
        peak = max(peak, v)
        if v > limit:
            bad.append(f)
    return bad, peak


def check_holds(m, holds):
    """A hold may settle for SETTLE_GRACE frames, then every frame must match the hold's end."""
    rgb, d = m['rgb'], m['D']
    bad, peak, settle = [], 0.0, 0.0
    for a, b in clamp_spans(holds, len(rgb)):
        for f in range(a + 1, min(a + SETTLE_GRACE, b - 1) + 1):
            settle = max(settle, float(d[f].max()))
            if d[f].max() > SETTLE_CELL_MAX:
                bad.append(f)
        late, top = still_against_end(rgb, range(a + SETTLE_GRACE + 1, b - 1), b - 1, HOLD_CELL_MAX)
        bad, peak = bad + late, max(peak, top)
    return result('pixel.holds', 1, 'fail' if bad else 'pass', sorted(set(bad)),
                  {'max_cell_vs_end': round(peak, 4), 'max_cell_settle': round(settle, 4)},
                  f'holds 前 {SETTLE_GRACE} 帧可落定（单格 ≤{SETTLE_CELL_MAX}），之后每帧与区间末帧'
                  f'相比任一格 ≤{HOLD_CELL_MAX}')


def check_tail(m):
    rgb = m['rgb']
    n = len(rgb)
    if n < TAIL_FRAMES:
        return result('pixel.tail_still', 1, 'fail', message=f'成片不足 {TAIL_FRAMES} 帧')
    bad, peak = still_against_end(rgb, range(n - TAIL_FRAMES, n - 1), n - 1, TAIL_CELL_MAX)
    return result('pixel.tail_still', 1, 'fail' if bad else 'pass', bad, round(peak, 4),
                  f'末尾 {TAIL_FRAMES} 帧必须静止（与末帧相比任一格 ≤{TAIL_CELL_MAX}）')


def check_cuts(energy, cut_frames):
    """A cut is a break point: this frame's change dwarfs both neighbours'. Moves, pops, fades,
    pushes and shakes change over several frames; a cut (or a jump between holds) does not."""
    bad, peak, n = [], 0.0, len(energy)
    for f in range(1, n):
        nb = max(float(energy[f - 1]), float(energy[f + 1]) if f + 1 < n else 0.0, CUT_FLOOR)
        if energy[f] >= CUT_MIN and energy[f] >= CUT_RATIO * nb and f not in cut_frames:
            bad.append(f)
            peak = max(peak, float(energy[f]))
    return result('pixel.hard_cut', 1, 'fail' if bad else 'pass', bad, round(peak, 4),
                  '未声明 phase=cut 的单帧突变（变化远大于前后帧）')


def label_cells(mask):
    """8-connected component labels of a small boolean grid."""
    labels, count = np.zeros(mask.shape, int), 0
    for start in zip(*np.nonzero(mask)):
        if labels[start]:
            continue
        count += 1
        labels[start], stack = count, [start]
        while stack:
            y, x = stack.pop()
            for ny in range(max(0, y - 1), min(mask.shape[0], y + 2)):
                for nx in range(max(0, x - 1), min(mask.shape[1], x + 2)):
                    if mask[ny, nx] and not labels[ny, nx]:
                        labels[ny, nx] = count
                        stack.append((ny, nx))
    return labels


def spike_regions(d, s, f):
    """[(return ratio, mean cell change, outlier)] for regions at f grown from A-B-A seeds.
    outlier = region change at f / the region's change on the frames just before and after."""
    a, b, c = d[f], d[f + 1], s[f]
    low = np.minimum(a, b)
    seed = (low >= SPIKE_CELL) & (c <= SPIKE_CELL_RETURN * low)
    if not seed.any():
        return []
    # Grow regions from seeds only through cells that change more than this frame's typical
    # cell: a uniform fade, pan or push-in raises every cell and must not glue a flipped figure
    # to the whole background (that dilutes its energy below SPIKE_MIN).
    moved = ((a - np.median(a) >= SPIKE_CELL) | (b - np.median(b) >= SPIKE_CELL)) | seed
    labels, out = label_cells(moved), []
    for k in np.unique(labels[seed]):
        region = labels == k
        energy = float(min(a[region].sum(), b[region].sum()))
        around = max(float(d[f - 1][region].sum()), float(d[f + 2][region].sum()) if f + 2 < len(d)
                     else 0.0, CUT_FLOOR * int(region.sum()))
        out.append((float(c[region].sum()) / energy, energy / int(region.sum()), energy / around))
    return out


def check_spikes(m):
    """No cut exemption: a real cut is A-B-B, never A-B-A."""
    d, s = m['D'], m['S']
    bad, measured = [], []
    for f in range(1, len(d) - 1):
        hits = [r for r in spike_regions(d, s, f)
                if r[0] <= SPIKE_RETURN and r[1] >= SPIKE_MIN
                and (r[0] <= SPIKE_EXACT or r[2] >= SPIKE_OUTLIER)]
        if hits:
            bad.append(f)
            measured.append({'frame': f, 'return_ratio': round(hits[0][0], 3),
                             'mean_cell': round(hits[0][1], 2), 'outlier': round(hits[0][2], 2)})
    return result('pixel.single_frame_spike', 1, 'fail' if bad else 'pass', bad,
                  measured[:10], 'A-B-A 单帧跳变（某区域只在这一帧不同，前后两帧彼此相同）')


def band_cells(rgb, f, top, bottom):
    d = np.abs(rgb[f, top:bottom].astype(np.int16) - rgb[f - 1, top:bottom].astype(np.int16))
    w = d.shape[1] // CELL * CELL
    return d[:, :w].reshape(d.shape[0], w // CELL, CELL, -1).mean(axis=(0, 2, 3))


def check_band(rgb, cut_frames=frozenset(), rows=BAND_ROWS):
    """Something moving locally into the band fails; a global change (fade, push, pan, shake,
    dissolve, declared cut) moves the band together with the rest of the frame and passes."""
    h = rgb.shape[1]
    top, bottom = int(rows[0] * h / CANVAS_H), int(np.ceil(rows[1] * h / CANVAS_H))
    above = top // CELL * CELL
    bad, peak = [], 0.0
    for f in range(1, len(rgb)):
        band = float(band_cells(rgb, f, top, bottom).max())
        if band <= BAND_CELL or f in cut_frames or not above:
            continue
        outside = cell_diff(rgb[f, :above], rgb[f - 1, :above])
        if float((outside > BAND_OUTSIDE_CELL).mean()) < BAND_GLOBAL_FRAC:
            bad.append(f)
            peak = max(peak, band)
    return result('pixel.caption_band', 1, 'fail' if bad else 'pass', bad, round(peak, 4),
                  f'字幕带 y{rows[0]}-{rows[1]} 有局部变化而画面其余部分基本不动（东西动进字幕带）')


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
    m = measure(rgb)
    return [check_holds(m, holds), check_tail(m), check_cuts(m['energy'], cut_frames),
            check_spikes(m), check_band(rgb, cut_frames),
            check_stalls(m['energy'], clamp_spans(moving, n))]


def write_sheets(rgb, results, out_dir, limit=3):
    out_dir = Path(out_dir)
    for item in results:
        if item['status'] != 'fail' or not item['frames'] or item.get('sheets'):
            continue
        safe = re.sub(r'[^\w.-]+', '_', item['name'])
        item['sheets'] = [contact_sheet(rgb, f, out_dir / f'{safe}-f{f}.png')
                          for f in item['frames'][:limit] if 0 <= f < len(rgb)]
