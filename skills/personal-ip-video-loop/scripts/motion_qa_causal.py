#!/usr/bin/env python3
"""Layer 3 for motion_qa: run the shot module in a child, bind sources, evaluate invariants."""
import json
import math
import subprocess
import sys
import tempfile
from pathlib import Path

from motion_qa_pixels import result

CHILD_TIMEOUT = 120  # seconds for import + probes + render_svg over every frame
CHILD = Path(__file__).resolve().parent / 'motion_qa_child.py'
SOMETIME_MAX_WIDTH = 5


def is_num(v):
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return False
    try:
        return math.isfinite(v)
    except OverflowError:
        return False


def is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def window_error(inv, n, impacts):
    fr = inv.get('frames')
    if not (isinstance(fr, list) and len(fr) == 2 and all(is_int(x) for x in fr)
            and 0 <= fr[0] < fr[1] <= n):
        return f'frames 必须是 [a, b) 且 0 <= a < b <= {n}'
    if inv.get('kind') == 'sometime':
        if fr[1] - fr[0] > SOMETIME_MAX_WIDTH:
            return f'sometime 窗口宽 {fr[1] - fr[0]} 帧，不得超过 {SOMETIME_MAX_WIDTH}（要贴紧 impact 帧）'
        if not any(fr[0] <= e < fr[1] for e in impacts):
            return f'sometime 窗口 {fr} 里没有任何 impact 事件帧'
    if not any(k in inv for k in ('min', 'max')) or not all(
            is_num(inv[k]) for k in ('min', 'max') if k in inv):
        return 'min / max 至少给一个数值'
    return None


def changes_error(inv, n, labels):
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


def invariant_error(inv, n, labels, impacts=()):
    if not isinstance(inv, dict) or not isinstance(inv.get('probe'), str):
        return '断言必须是对象且带 probe'
    kind = inv.get('kind')
    if kind in ('always', 'sometime'):
        return window_error(inv, n, impacts)
    if kind == 'changes':
        return changes_error(inv, n, labels)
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


def resolve_source(rel, events_dir):
    path = Path(rel) if Path(rel).is_absolute() else events_dir / rel
    return path.resolve()


def source_binding(module_path, data, events_dir, loaded=()):
    """--module and every file it loaded from its own folder must be hashed in source_files."""
    try:
        listed = {resolve_source(rel, events_dir) for rel in (data or {}).get('source_files', {})}
        gone = sorted(p for p in loaded if not Path(p).exists())
        needed = [Path(module_path).resolve()] + [Path(p).resolve() for p in loaded]
        missing = sorted({str(p) for p in needed if p not in listed and str(p) not in gone})
    except (OSError, ValueError, RuntimeError) as exc:
        missing, gone = [f'无法解析路径: {exc}'], []
    if not missing and not gone:
        return result('causal.source_binding', 3, 'pass')
    msgs = [f'这些源码文件不在事件表 source_files 里，无法确认没改过: '
            f'{", ".join(Path(p).name for p in missing)}'] if missing else []
    msgs += [f'运行时读取过、现在不存在: {", ".join(Path(p).name for p in gone)}'] if gone else []
    return result('causal.source_binding', 3, 'fail', measured={'unlisted': missing, 'gone': gone},
                  message='；'.join(msgs))


def child_cmd(module_path, n, out, opts, tmp):
    # -E: ignore PYTHON* env (PYTHONPATH stays off); -P: no script dir on sys.path; user
    # site-packages stay enabled (unlike -I) so user-installed numpy etc. import.
    return [sys.executable, '-E', '-P', '-X', f'pycache_prefix={Path(tmp) / "pycache"}',
            str(CHILD), str(module_path), str(n), str(out), json.dumps(opts)]


def is_str_list(v):
    return isinstance(v, list) and all(isinstance(x, str) for x in v)


def is_str_map(v):
    return isinstance(v, dict) and all(isinstance(x, str) for x in v.values())


def is_runs(v):
    return isinstance(v, list) and all(isinstance(r, list) and len(r) == 2 and isinstance(r[0], str)
                                       and (r[1] is None or isinstance(r[1], str)) for r in v)


DOC_FIELDS = {'import_error': lambda v: isinstance(v, str), 'invariants_error': lambda v: isinstance(v, str),
              'has_invariants': lambda v: isinstance(v, bool), 'probes_callable': lambda v: isinstance(v, bool),
              'has_render_svg': lambda v: isinstance(v, bool), 'style_sets_font': lambda v: isinstance(v, bool),
              'use_text': lambda v: isinstance(v, bool),
              'frames': lambda v: isinstance(v, list), 'loaded_files': is_str_list,
              'svgs': is_str_map, 'render_errors': is_str_map, 'text_runs': is_runs}


def doc_error(doc):
    """Type check of every child-document field the parent reads."""
    if not isinstance(doc, dict):
        return f'不是 JSON 对象（{type(doc).__name__}）'
    bad = [k for k, ok in DOC_FIELDS.items() if k in doc and not ok(doc[k])]
    return f'字段类型不对: {", ".join(bad)}' if bad else None


def run_child(module_path, n, keyframes=()):
    """Fresh interpreter with an empty pycache prefix: no preloaded siblings, no stale .pyc."""
    with tempfile.TemporaryDirectory(prefix='motion_qa_') as tmp:
        out = Path(tmp) / 'probes.json'
        opts = {'keyframes': list(keyframes)}
        try:
            proc = subprocess.run(child_cmd(module_path, n, out, opts, tmp), capture_output=True,
                                  timeout=CHILD_TIMEOUT)
        except subprocess.TimeoutExpired:
            return None, f'子进程超过 {CHILD_TIMEOUT}s 未结束'
        except (OSError, ValueError) as exc:  # e.g. NUL in the module path
            return None, f'子进程无法启动: {exc}'
        tail = proc.stderr.decode(errors='replace')[-800:]
        if proc.returncode != 0:
            return None, f'子进程退出码 {proc.returncode}: {tail}'
        try:
            doc = json.loads(out.read_text(encoding='utf-8'))
        except (OSError, ValueError) as exc:
            return None, f'子进程没有写出有效 JSON（模块可能调用了 SystemExit）: {exc} {tail}'
        problem = doc_error(doc)
        return (None, f'子进程输出格式不对（模块可能改写了输出文件）: {problem}') if problem else (doc, None)


def event_labels(data):
    labels = {}
    for ev in data.get('events', []):
        if isinstance(ev.get('label'), str):
            labels.setdefault(ev['label'], []).append(ev['frame'])
    return labels


def interpret_child(doc, data, n):
    if 'import_error' in doc:
        return [result('causal.import', 3, 'fail', message=f'导入失败: {doc["import_error"]}')]
    if 'invariants_error' in doc:
        return [result('causal.contract', 3, 'fail', message=doc['invariants_error'])]
    if not doc.get('has_invariants') or doc.get('invariants') == []:
        return [result('causal', 3, 'skipped', message='因果层未检查（模块没有 INVARIANTS）')]
    if not doc.get('probes_callable') or not isinstance(doc.get('invariants'), list):
        return [result('causal.contract', 3, 'fail', message='需要 probes(frame) 和 INVARIANTS 列表')]
    impacts = {ev['frame'] for ev in data.get('events', []) if ev.get('phase') == 'impact'}
    return run_invariants(doc['invariants'], doc.get('frames', []), event_labels(data), n, impacts)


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


def run_invariants(invariants, frames, labels, n, impacts=()):
    out, valid = [], []
    for i, inv in enumerate(invariants):
        err = invariant_error(inv, n, labels, impacts)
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
