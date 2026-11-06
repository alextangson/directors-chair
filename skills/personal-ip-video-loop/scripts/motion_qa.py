#!/usr/bin/env python3
"""Automated QA for Opus explainer motion clips (contract, pixels, text, causal invariants).

Usage: motion_qa.py --clip S18.mp4 --events S18.motion-events.json
                    [--module animation_S18.py] --out qa-report.json
Exit: 0 all layers pass; 1 any failure (incl. invalid input); 3 layers 1-2 pass, no causal layer.
"""
import argparse
import hashlib
import subprocess
import tempfile
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import motion_qa_pixels as px  # noqa: E402
from motion_qa_pixels import result  # noqa: E402

PHASES = {'anticipation', 'impact', 'settle', 'cut'}
FORCES = {'heavy', 'normal', 'light'}
MIN_PX = 24


def is_num(v):
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return False
    try:
        return math.isfinite(v)
    except OverflowError:
        return False


def is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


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
    if texts and not (isinstance(data.get('fonts'), list) and data['fonts']
                      and all(isinstance(p, str) for p in data['fonts'])):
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
            if ch.isspace():
                continue
            if not any(ord(ch) in cmap for cmap in cmaps):
                missing.append({'text': item['text'], 'char': ch, 'codepoint': f'U+{ord(ch):04X}'})
    return missing, errors


def text_checks(data, events_dir):
    texts = data['texts']
    small = [t for t in texts if t['px'] < MIN_PX]
    size = result('text.min_px', 2, 'fail' if small else 'pass', measured=small or None,
                  message=f'字号下限 {MIN_PX}px（1920x1080 画布）')
    if not texts:
        return [result('text.glyphs', 2, 'pass', message='无文字'), size]
    fonts = [p if Path(p).is_absolute() else str(events_dir / p) for p in data['fonts']]
    missing, errors = missing_glyphs(texts, fonts)
    status = 'fail' if missing or errors else 'pass'
    glyphs = result('text.glyphs', 2, status, measured={'missing': missing, 'font_errors': errors},
                    message='字体打不开' if errors else ('缺字形（豆腐块）' if missing else ''))
    return [glyphs, size]


# ---------- layer 3: causal ----------

def invariant_error(inv, n, labels):
    if not isinstance(inv, dict) or not isinstance(inv.get('probe'), str):
        return '断言必须是对象且带 probe'
    kind = inv.get('kind')
    if kind in ('always', 'sometime'):
        fr = inv.get('frames')
        if not (isinstance(fr, list) and len(fr) == 2 and all(is_int(x) for x in fr)
                and 0 <= fr[0] < fr[1] <= n):
            return f'frames 必须是 [a, b) 且 0 <= a < b <= {n}'
        if not any(k in inv for k in ('min', 'max')) or not all(
                is_num(inv[k]) for k in ('min', 'max') if k in inv):
            return 'min / max 至少给一个数值'
        return None
    if kind == 'changes':
        if not (is_int(inv.get('within')) and inv['within'] >= 0 and is_num(inv.get('delta'))):
            return 'changes 需要整数 within >= 0 和数值 delta'
        if not isinstance(inv.get('event'), str):
            return 'changes.event 必须是字符串 label'
        frames = labels.get(inv['event'], [])
        if not frames:
            return f'事件 label {inv["event"]!r} 在事件表里找不到'
        if len(frames) > 1:
            return f'事件 label {inv["event"]!r} 在事件表里出现 {len(frames)} 次，无法确定基准帧'
        if not 1 <= frames[0] < n:
            return f'changes 的事件帧 {frames[0]} 必须在 [1, {n}) 内（需要 e-1 帧做基准）'
        return None
    return f'未知 kind: {kind!r}'


def in_bounds(v, inv):
    return v is not None and v >= inv.get('min', -math.inf) and v <= inv.get('max', math.inf)


def eval_invariant(inv, values, labels, n):
    series = values[inv['probe']]
    if inv['kind'] == 'changes':
        e = labels[inv['event']][0]
        base = series[e - 1]
        span = range(e, min(e + inv['within'], n - 1) + 1)
        hits = [f for f in span if base is not None and series[f] is not None
                and abs(series[f] - base - inv['delta']) < 1e-9]
        measured = {'base': base, 'values': {f: series[f] for f in span}}
        return ('pass' if hits else 'fail'), ([] if hits else list(span)), measured
    a, b = inv['frames']
    frames = range(a, b)
    ok = [f for f in frames if in_bounds(series[f], inv)]
    if inv['kind'] == 'always':
        bad = [f for f in frames if f not in set(ok)]
        return ('fail' if bad else 'pass'), bad, {f: series[f] for f in bad[:20]}
    known = [series[f] for f in frames if series[f] is not None]
    best = (min(known) if 'max' in inv else max(known)) if known else None
    return ('pass' if ok else 'fail'), ([] if ok else list(frames)), {'closest': best}


CHILD_TIMEOUT = 120  # seconds for import + probes over every frame
CHILD = Path(__file__).resolve().parent / 'motion_qa_child.py'


def resolve_source(rel, events_dir):
    path = Path(rel) if Path(rel).is_absolute() else events_dir / rel
    return path.resolve()


def source_binding(module_path, data, events_dir):
    """--module must be one of the hashed source_files, so edits cannot slip past."""
    try:
        listed = {resolve_source(rel, events_dir) for rel in (data or {}).get('source_files', {})}
        ok = Path(module_path).resolve() in listed
    except (OSError, ValueError):
        ok = False
    return result('causal.source_binding', 3, 'pass' if ok else 'fail',
                  message='' if ok else '--module 不在事件表 source_files 里，无法确认源码未改')


def run_child(module_path, n):
    """Fresh interpreter (-I) with an empty pycache prefix: no preloaded siblings, no stale .pyc."""
    with tempfile.TemporaryDirectory(prefix='motion_qa_') as tmp:
        out = Path(tmp) / 'probes.json'
        cmd = [sys.executable, '-I', '-X', f'pycache_prefix={Path(tmp) / "pycache"}',
               str(CHILD), str(module_path), str(n), str(out)]
        try:
            proc = subprocess.run(cmd, capture_output=True, timeout=CHILD_TIMEOUT)
        except subprocess.TimeoutExpired:
            return None, f'子进程超过 {CHILD_TIMEOUT}s 未结束'
        except (OSError, ValueError) as exc:  # e.g. NUL in the module path
            return None, f'子进程无法启动: {exc}'
        tail = proc.stderr.decode(errors='replace')[-800:]
        if proc.returncode != 0:
            return None, f'子进程退出码 {proc.returncode}: {tail}'
        try:
            return json.loads(out.read_text(encoding='utf-8')), None
        except (OSError, ValueError) as exc:
            return None, f'子进程没有写出有效 JSON（模块可能调用了 SystemExit）: {exc} {tail}'


def causal_checks(module_path, data, n, events_dir):
    if not module_path:
        return [result('causal', 3, 'skipped', message='因果层未检查（没有 --module）')]
    binding = source_binding(module_path, data, events_dir)
    doc, err = run_child(module_path, n)
    if err:
        return [binding, result('causal.child', 3, 'fail', message=err)]
    return [binding] + interpret_child(doc, data, n)


def interpret_child(doc, data, n):
    if 'import_error' in doc:
        return [result('causal.import', 3, 'fail', message=f'导入失败: {doc["import_error"]}')]
    if 'invariants_error' in doc:
        return [result('causal.contract', 3, 'fail', message=doc['invariants_error'])]
    if not doc.get('has_invariants') or doc.get('invariants') == []:
        return [result('causal', 3, 'skipped', message='因果层未检查（模块没有 INVARIANTS）')]
    if not doc.get('probes_callable') or not isinstance(doc.get('invariants'), list):
        return [result('causal.contract', 3, 'fail', message='需要 probes(frame) 和 INVARIANTS 列表')]
    labels = {}
    for ev in (data or {}).get('events', []):
        if isinstance(ev.get('label'), str):
            labels.setdefault(ev['label'], []).append(ev['frame'])
    return run_invariants(doc['invariants'], doc.get('frames', []), labels, n)


def collect_values(frames, n, keys):
    values, problems = {k: [None] * n for k in keys}, []
    for f in range(n):
        entry = frames[f] if f < len(frames) and isinstance(frames[f], dict) else {}
        if 'error' in entry or 'values' not in entry:
            problems.append({'frame': f, 'error': entry.get('error', '子进程没有该帧的结果')})
            continue
        for k in keys:
            v = entry['values'].get(k)
            if not is_num(v):
                problems.append({'frame': f, 'error': f'缺少数值键 {k}'})
            else:
                values[k][f] = float(v)
    return values, problems


def run_invariants(invariants, frames, labels, n):
    out, valid = [], []
    for i, inv in enumerate(invariants):
        err = invariant_error(inv, n, labels)
        name = f'causal[{i}].{inv.get("kind") if isinstance(inv, dict) else "?"}'
        if err:
            out.append(result(name, 3, 'fail', message=f'断言非法: {err}'))
        else:
            valid.append((name, inv))
    keys = sorted({inv['probe'] for _, inv in valid})
    values, problems = collect_values(frames, n, keys)
    if problems:
        out.append(result('causal.probes', 3, 'fail', [p['frame'] for p in problems],
                          problems[:20], 'probes() 抛异常或缺键'))
    for name, inv in valid:
        status, frames_, measured = eval_invariant(inv, values, labels, n)
        out.append(result(f'{name}:{inv["probe"]}', 3, status, frames_, measured,
                          json.dumps(inv, ensure_ascii=False)))
    return out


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
        return None, None, [result('contract.video', 1, 'fail', message=f'成片无法解码: {exc}')]
    if len(rgb) == 0:
        return None, None, [result('contract.video', 1, 'fail', message='成片解码出 0 帧')]
    cfr, fps = px.cfr_check(stream)
    return rgb, fps, [cfr]


def contract_checks(data, clip, n, fps, events_dir):
    out = [coverage_check(data, n), event_range_check(data, n), source_hash_check(data, events_dir)]
    if data['clip'] != Path(clip).name:
        out.append(result('contract.clip_name', 1, 'fail', measured={'events': data['clip'],
                          'clip': Path(clip).name}, message='事件表 clip 与 --clip 文件名不一致'))
    if fps is not None and abs(fps - data['fps']) > 1e-3:
        out.append(result('contract.fps', 1, 'fail', measured={'video': fps, 'events': data['fps']},
                          message='事件表 fps 与成片不一致'))
    return out


def run(clip, events, module=None, out=None):
    data, results = load_events(events)
    rgb, fps, video = video_inputs(clip)
    results += video
    n = len(rgb) if rgb is not None else 0
    if data is not None and rgb is not None:
        results += contract_checks(data, clip, n, fps, Path(events).resolve().parent)
        cuts = {ev['frame'] for ev in data['events'] if ev['phase'] == 'cut'}
        results += px.pixel_checks(rgb, data['holds'], data['moving'], cuts)
    if data is not None:
        results += text_checks(data, Path(events).resolve().parent)
    if rgb is not None:
        results += causal_checks(module, data, n, Path(events).resolve().parent)
    if out and rgb is not None:
        try:
            Path(out).resolve().parent.mkdir(parents=True, exist_ok=True)
            px.write_sheets(rgb, results, Path(out).resolve().parent)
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
    except OSError as exc:
        print(f'报告写入失败: {exc}', file=sys.stderr)
    for r in report['results']:
        frames = f' frames={r["frames"][:8]}' if r['frames'] else ''
        print(f'[{r["status"]:7}] L{r["layer"]} {r["name"]}{frames} {r["message"]}')
    print(f'verdict: {report["verdict"]} (exit {report["exit_code"]})')
    return report['exit_code']


if __name__ == '__main__':
    sys.exit(main())
