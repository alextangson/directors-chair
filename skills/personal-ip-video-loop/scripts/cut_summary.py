#!/usr/bin/env python3
"""Read an SRT once, return a bounded edit index or a selected time window. No writes."""
import argparse
import hashlib
import json
import math
import re
import subprocess
from collections import Counter
from pathlib import Path

STAMP = r'(\d{2,}):([0-5]\d):([0-5]\d)[,.](\d{3})'
RANGE = re.compile(STAMP + r'\s*-->\s*' + STAMP + r'(?:\s+.*)?')


def millis(parts):
    h, m, s, ms = map(int, parts)
    return ((h * 60 + m) * 60 + s) * 1000 + ms


def media_duration(path):
    proc = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration:stream=codec_type',
                           '-of', 'json', str(path.resolve())], check=True, capture_output=True, text=True, timeout=30)
    result = json.loads(proc.stdout)
    if not {'video', 'audio'} <= {s.get('codec_type') for s in result['streams']}:
        raise ValueError('missing audio or video stream')
    duration = float(result['format']['duration'])
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError('invalid media length')
    return round(duration * 1000)


def summarize(data, duration_ms=None, window=None, limit=6):
    counts, samples, cues, selected = Counter(), {}, [], []
    def note(kind, index, start=None):
        counts[kind] += 1
        found = samples.setdefault(kind, [])
        if len(found) < limit:
            found.append([index, round(start / 1000, 3) if start is not None else None])

    raw = data.decode('utf-8-sig').replace('\r\n', '\n').replace('\r', '\n').strip()
    last_end = 0
    for i, block in enumerate(re.split(r'\n[ \t]*\n+', raw) if raw else [], 1):
        lines = block.splitlines()
        if lines and lines[0].strip().isdecimal():
            lines.pop(0)
        match = RANGE.fullmatch(lines[0].strip()) if lines else None
        text = ' '.join(x.strip() for x in lines[1:]).strip()
        if not match or not text or any(RANGE.fullmatch(x.strip()) for x in lines[1:]):
            note('malformed', i)
            continue
        start, end = millis(match.groups()[:4]), millis(match.groups()[4:])
        if end <= start:
            note('bad_duration', i, start)
            continue
        if cues and start < last_end:
            note('overlap_or_reordered', i, start)
        if duration_ms is not None and end > duration_ms + 50:
            note('outside_video', i, start)
        if end - start < 300:
            note('short', i, start)
        length = len(re.sub(r'\s+', '', text))
        if length <= 2:
            note('fragment', i, start)
        if length > 18 or len(lines) > 2:
            note('check_width', i, start)
        if start - last_end >= 2500:
            note('pause', i, last_end)
        if cues and text == cues[-1][2]:
            note('repeat', i, start)
        last_end = max(last_end, end)
        cues.append((start, end, text))
        if window and end > window[0] and start < window[1]:
            selected.append([round(start / 1000, 3), round(end / 1000, 3), text[:200]])
    if not cues:
        note('no_cues', 0)
    if duration_ms is not None and duration_ms - last_end >= 2500:
        note('tail', len(cues), last_end)
    errors = ['malformed', 'bad_duration', 'overlap_or_reordered', 'outside_video', 'no_cues']
    report = {'ok': not any(counts[k] for k in errors), 'scope': 'subtitle_timing_only',
              'srt_sha256': hashlib.sha256(data).hexdigest(), 'cues': len(cues),
              'end_s': last_end / 1000, 'video_s': duration_ms / 1000 if duration_ms is not None else None,
              'issues': dict(counts), 'examples_cue_and_seconds': samples}
    if window:
        report.update(segment=selected[:limit], more=len(selected) > limit)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('srt', type=Path)
    parser.add_argument('--video', type=Path)
    parser.add_argument('--window', nargs=2, type=float, metavar=('START_S', 'END_S'))
    parser.add_argument('--limit', type=int, default=6)
    args = parser.parse_args()
    try:
        if args.window and not 0 <= args.window[0] < args.window[1] < math.inf:
            raise ValueError('invalid time window')
        if not 1 <= args.limit <= 50:
            raise ValueError('limit must be 1..50')
        result = summarize(args.srt.read_bytes(), media_duration(args.video) if args.video else None,
                           [round(v * 1000) for v in args.window] if args.window else None, args.limit)
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as exc:
        result = {'ok': False, 'error': str(exc)}
    print(json.dumps(result, ensure_ascii=False))
    raise SystemExit(0 if result['ok'] else 1)


if __name__ == '__main__':
    main()
