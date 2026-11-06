#!/usr/bin/env python3
"""Automated QA for Opus explainer motion clips (contract, pixels, text, causal invariants).

Usage: motion_qa.py --clip S18.mp4 --events S18.motion-events.json
                    [--module animation_S18.py] --out qa-report.json
Exit: 0 all layers pass; 1 any failure (incl. invalid input); 3 layers 1-2 pass, no causal layer.
"""
import argparse
import hashlib
import json
import sys
import unicodedata
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import motion_qa_pixels as px  # noqa: E402
import motion_qa_render as rd  # noqa: E402
from motion_qa_causal import (  # noqa: E402,F401  (source_binding/is_num: public API)
    is_int, is_num, run_child, interpret_child, source_binding)
from motion_qa_pixels import result  # noqa: E402

PHASES = {'anticipation', 'impact', 'settle', 'cut'}
FORCES = {'heavy', 'normal', 'light'}
MIN_PX = 24


# ---------- contract ----------

def schema_errors(data):
    if not isinstance(data, dict):
        return ['事件表顶层必须是对象']
    errs = [f'缺少字段 {k}' for k in ('clip', 'fps', 'events', 'moving', 'holds',
                                     'texts', 'source_files') if k not in data]
    if 'clip' in data and not (isinstance(data['clip'], str) and data['clip']):
        errs.append('clip 必须是非空字符串（成片文件名）')
    if 'fps' in data and not (is_num(data['fps']) and data['fps'] > 0):
        errs.append('fps 必须是正数')
    for key in ('moving', 'holds'):
        spans = data.get(key, [])
        if not isinstance(spans, list) or not all(
                isinstance(s, list) and len(s) == 2 and all(is_int(x) for x in s)
                and s[0] < s[1] for s in spans):
            errs.append(f'{key} 必须是 [起, 止) 整数区间列表且起 < 止')
    errs += event_errors(data.get('events', []))
    errs += text_field_errors(data)
    files = data.get('source_files', {})
    if 'source_files' in data and not (isinstance(files, dict) and files and all(
            isinstance(k, str) and isinstance(v, str) for k, v in files.items())):
        errs.append('source_files 必须是非空 {路径: sha256} 对象')
    return errs


def event_errors(events):
    if not isinstance(events, list):
        return ['events 必须是列表']
    errs = []
    for i, ev in enumerate(events):
        if not isinstance(ev, dict) or not is_int(ev.get('frame')):
            errs.append(f'events[{i}] 缺少整数 frame')
            continue
        if not isinstance(ev.get('phase'), str) or ev['phase'] not in PHASES:
            errs.append(f'events[{i}].phase 非法: {ev.get("phase")!r}')
        if not isinstance(ev.get('force'), str) or ev['force'] not in FORCES:
            errs.append(f'events[{i}].force 非法: {ev.get("force")!r}')
        if 'label' in ev and not isinstance(ev['label'], str):
            errs.append(f'events[{i}].label 必须是字符串')
    return errs


def text_field_errors(data):
    texts = data.get('texts', [])
    if not isinstance(texts, list) or not all(
            isinstance(t, dict) and isinstance(t.get('text'), str) and is_num(t.get('px'))
            for t in texts):
        return ['texts 必须是 [{text: str, px: number}] 列表']
    fonts = data.get('fonts')
    if 'fonts' in data and not (isinstance(fonts, list) and all(isinstance(p, str) for p in fonts)):
        return ['fonts 必须是字体文件路径（字符串）列表']
    if texts and not fonts:
        return ['texts 非空时 fonts 必填（字体文件路径列表）']
    return []


def coverage_check(data, n):
    spans = sorted([tuple(s) for s in data['moving'] + data['holds']])
    cursor, problems = 0, []
    for a, b in spans:
        if a < cursor:
            problems.append(f'区间 [{a}, {b}) 与前一区间重叠')
        elif a > cursor:
            problems.append(f'帧 [{cursor}, {a}) 未被 moving/holds 覆盖')
        cursor = max(cursor, b)
    if cursor != n:
        problems.append(f'moving/holds 覆盖到 {cursor}，成片实际 {n} 帧')
    return result('contract.coverage', 1, 'fail' if problems else 'pass',
                  measured={'covered_to': cursor, 'video_frames': n}, message='; '.join(problems))


def event_range_check(data, n):
    # A cut event may sit at frame n: it marks the clip's own end boundary.
    bad = [ev['frame'] for ev in data['events']
           if not (0 <= ev['frame'] < n or (ev['phase'] == 'cut' and ev['frame'] == n))]
    return result('contract.event_range', 1, 'fail' if bad else 'pass', bad,
                  message=f'事件帧必须在 [0, {n}) 内（cut 可等于 {n}）')


def source_hash_check(data, events_dir):
    bad = {}
    for rel, digest in data['source_files'].items():
        path = Path(rel) if Path(rel).is_absolute() else events_dir / rel
        try:
            with open(path, 'rb') as fh:
                actual = hashlib.file_digest(fh, 'sha256').hexdigest()
        except (OSError, ValueError) as exc:
            bad[rel] = f'无法读取: {exc}'
            continue
        if actual != digest.lower():
            bad[rel] = {'recorded': digest, 'actual': actual}
    return result('contract.source_sha256', 1, 'fail' if bad else 'pass', measured=bad or None,
                  message='源码改了但事件表没重新导出' if bad else '')


# ---------- layer 2: text ----------

def load_cmaps(font_paths):
    """Return (list of codepoint sets, errors). Collections contribute every face."""
    from fontTools.ttLib import TTFont, TTCollection
    cmaps, errors = [], []
    for path in font_paths:
        try:
            with open(path, 'rb') as fh:
                is_collection = fh.read(4) == b'ttcf'
                fh.seek(0)
                faces = TTCollection(fh).fonts if is_collection else [TTFont(fh)]
                cmaps += [set(face.getBestCmap() or {}) for face in faces]
        except Exception as exc:  # noqa: BLE001 - any parse failure is a QA failure
            errors.append(f'{path}: {exc}')
    return cmaps, errors


def missing_glyphs(texts, font_paths):
    """Reusable tofu check: returns ([{text, char, codepoint}], font errors)."""
    cmaps, errors = load_cmaps(font_paths)
    missing = []
    for item in texts:
        for ch in item['text']:
            if ch.isspace() or unicodedata.category(ch) == 'Cf':  # zero-width / format chars
                continue
            if not any(ord(ch) in cmap for cmap in cmaps):
                missing.append({'text': item['text'], 'char': ch, 'codepoint': f'U+{ord(ch):04X}'})
    return missing, errors


def font_paths(data, events_dir):
    return [p if Path(p).is_absolute() else str(events_dir / p) for p in data.get('fonts', [])]


def text_checks(data, events_dir):
    texts = data['texts']
    small = [t for t in texts if t['px'] < MIN_PX]
    size = result('text.min_px', 2, 'fail' if small else 'pass', measured=small or None,
                  message=f'字号下限 {MIN_PX}px（1920x1080 画布）')
    if not texts:
        return [result('text.glyphs', 2, 'pass', message='无文字'), size]
    missing, errors = missing_glyphs(texts, font_paths(data, events_dir))
    status = 'fail' if missing or errors else 'pass'
    glyphs = result('text.glyphs', 2, status, measured={'missing': missing, 'font_errors': errors},
                    message='字体打不开' if errors else ('缺字形（豆腐块）' if missing else ''))
    return [glyphs, size]


# ---------- layer 3 + source/video/font binding ----------

def causal_checks(module, data, rgb, stream, events_dir, out_dir=None):
    """Returns (results, child doc or None)."""
    if not module:
        return [result('causal', 3, 'skipped', message='因果层未检查（没有 --module）')], None
    if data is None:
        return [result('causal', 3, 'skipped', message='跳过：事件表无效')], None
    n, frames = len(rgb), rd.keyframes(data, len(rgb))
    doc, err = run_child(module, n, frames)
    if err:
        return [source_binding(module, data, events_dir),
                result('causal.child', 3, 'fail', message=err)], None
    out = [source_binding(module, data, events_dir, doc.get('loaded_files', []))]
    if 'import_error' not in doc:
        out.append(rd.render_binding(doc, rgb, stream, frames, out_dir))
    return out + interpret_child(doc, data, n), doc


# ---------- orchestration ----------

def load_events(path):
    try:
        data = json.loads(Path(path).read_text(encoding='utf-8'))
    except (OSError, ValueError) as exc:
        return None, [result('contract.events', 1, 'fail', message=f'事件表缺失或无法解析: {exc}')]
    errs = schema_errors(data)
    status = 'fail' if errs else 'pass'
    return (None if errs else data), [result('contract.events', 1, status, message='; '.join(errs))]


def video_inputs(clip):
    try:
        stream = px.probe_stream(clip)
        rgb = px.decode_rgb(clip)
    except Exception as exc:  # noqa: BLE001
        return None, None, None, [result('contract.video', 1, 'fail', message=f'成片无法解码: {exc}')]
    if len(rgb) == 0:
        return None, None, None, [result('contract.video', 1, 'fail', message='成片解码出 0 帧')]
    cfr, fps = px.cfr_check(stream)
    return rgb, stream, fps, [cfr]


def contract_checks(data, clip, n, fps, events_dir):
    if fps is None:  # VFR: the decoder resamples to the nominal rate, so n is not the frame count
        coverage = result('contract.coverage', 1, 'skipped',
                          message='成片是可变帧率，解码帧数不等于源帧数，先导出恒定帧率再核对 moving/holds 覆盖')
    else:
        coverage = coverage_check(data, n)
    out = [coverage, event_range_check(data, n), source_hash_check(data, events_dir)]
    if data['clip'] != Path(clip).name:
        out.append(result('contract.clip_name', 1, 'fail', measured={'events': data['clip'],
                          'clip': Path(clip).name}, message='事件表 clip 与 --clip 文件名不一致'))
    if fps is not None and abs(fps - data['fps']) > 1e-3:
        out.append(result('contract.fps', 1, 'fail', measured={'video': fps, 'events': data['fps']},
                          message='事件表 fps 与成片不一致'))
    return out


def out_dir_for(out):
    if not out:
        return None
    try:
        Path(out).resolve().parent.mkdir(parents=True, exist_ok=True)
        return Path(out).resolve().parent
    except (OSError, RuntimeError) as exc:
        print(f'报告目录无法创建: {exc}', file=sys.stderr)
        return None


def visible(text):
    return {ch for ch in text if not ch.isspace() and unicodedata.category(ch) != 'Cf'}


def text_binding(doc, data, events_dir):
    """What the SVG really shows must be in the manifest, have glyphs and a resolvable font."""
    runs, out = doc.get('text_runs', []), []
    shown = set().union(*(visible(t) for t, _ in runs)) if runs else set()
    extra = sorted(shown - set().union(*(visible(t['text']) for t in data['texts'])))
    if extra:
        out.append(result('text.manifest', 2, 'fail', measured={'extra_chars': extra},
                          message='render_svg 画出了事件表 texts 里没有的字符（字形和字号都没被检查）: '
                          + ''.join(extra[:40])))
    if runs:
        missing, errors = missing_glyphs([{'text': t} for t, _ in runs], font_paths(data, events_dir))
        out.append(result('text.svg_glyphs', 2, 'fail' if missing or errors else 'pass',
                          measured={'missing': missing[:20], 'font_errors': errors},
                          message='SVG 实际显示的字符缺字形' if missing or errors else ''))
    if data['texts'] or runs or any(doc.get(k) for k in ('render_errors', 'use_text', 'style_sets_font')):
        out.append(rd.font_family_check(doc, font_paths(data, events_dir)))
    return out


def run(clip, events, module=None, out=None):
    try:
        events_dir = Path(events).resolve().parent
    except (OSError, RuntimeError, ValueError) as exc:
        bad = result('contract.events', 1, 'fail', message=f'事件表路径无法解析: {exc}')
        return summarize(clip, events, module, 0, [bad])
    out_dir = out_dir_for(out)
    data, results = load_events(events)
    rgb, stream, fps, video = video_inputs(clip)
    results += video
    n = len(rgb) if rgb is not None else 0
    if data is not None and rgb is not None:
        results += contract_checks(data, clip, n, fps, events_dir)
        cuts = {ev['frame'] for ev in data['events'] if ev['phase'] == 'cut'}
        results += px.pixel_checks(rgb, data['holds'], data['moving'], cuts)
    if data is not None:
        results += text_checks(data, events_dir)
    if rgb is not None:
        causal, doc = causal_checks(module, data, rgb, stream, events_dir, out_dir)
        if doc is not None and 'import_error' not in doc:
            results += text_binding(doc, data, events_dir)
        results += causal
    if out_dir and rgb is not None:
        try:
            px.write_sheets(rgb, results, out_dir)
        except OSError as exc:
            print(f'联系表写入失败: {exc}', file=sys.stderr)
    return summarize(clip, events, module, n, results)


def summarize(clip, events, module, n, results):
    failed = [r['name'] for r in results if r['status'] == 'fail']
    causal_skipped = any(r['layer'] == 3 and r['status'] == 'skipped' for r in results)
    if failed or not any(r['layer'] == 3 for r in results):
        code, verdict = 1, 'fail'
    elif causal_skipped:
        code, verdict = 3, 'partial（因果层未检查）'
    else:
        code, verdict = 0, 'pass'
    return {'clip': str(clip), 'events': str(events), 'module': module and str(module),
            'frames': n, 'verdict': verdict, 'exit_code': code, 'failed': failed,
            'warnings': [r['name'] for r in results if r['status'] == 'warn'], 'results': results}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    ap.add_argument('--clip', required=True)
    ap.add_argument('--events', required=True)
    ap.add_argument('--module')
    ap.add_argument('--out', required=True)
    try:
        args = ap.parse_args(argv)
    except SystemExit as exc:  # bad arguments are invalid input (exit 1); --help stays 0
        return 0 if exc.code in (0, None) else 1
    report = run(args.clip, args.events, args.module, args.out)
    try:
        Path(args.out).resolve().parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(report, ensure_ascii=False, indent=2))
    except (OSError, RuntimeError) as exc:
        print(f'报告写入失败: {exc}', file=sys.stderr)
    for r in report['results']:
        frames = f' frames={r["frames"][:8]}' if r['frames'] else ''
        print(f'[{r["status"]:7}] L{r["layer"]} {r["name"]}{frames} {r["message"]}')
    print(f'verdict: {report["verdict"]} (exit {report["exit_code"]})')
    return report['exit_code']


if __name__ == '__main__':
    sys.exit(main())
