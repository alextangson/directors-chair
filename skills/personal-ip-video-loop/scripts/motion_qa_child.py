"""Child process for motion_qa's causal layer.

Usage: python -I -X pycache_prefix=<fresh dir> motion_qa_child.py <module.py> <frames> <out.json>
Imports the shot module in a fresh interpreter, evaluates probes(frame) for every frame and
writes one JSON document to <out.json>. Anything that prevents writing it (SystemExit, crash,
timeout) is reported by the parent as a causal failure.
"""
import importlib.util
import json
import math
import sys
from pathlib import Path


def number_or_none(v):
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    try:
        return float(v) if math.isfinite(v) else None
    except OverflowError:
        return None


def load(path):
    sys.path.insert(0, str(path.parent))
    spec = importlib.util.spec_from_file_location(f'motion_qa_src_{path.stem}', path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module  # dataclasses and typing resolve annotations through sys.modules
    spec.loader.exec_module(module)
    return module


def evaluate(module, n):
    frames = []
    for f in range(n):
        try:
            got = module.probes(f)
        except Exception as exc:  # noqa: BLE001 - reported per frame by the parent
            frames.append({'error': f'{type(exc).__name__}: {exc}'})
            continue
        if not isinstance(got, dict):
            frames.append({'error': f'probes() 返回 {type(got).__name__}，不是 dict'})
            continue
        frames.append({'values': {str(k): number_or_none(v) for k, v in got.items()}})
    return frames


def describe(module, n):
    doc = {'has_invariants': hasattr(module, 'INVARIANTS'),
           'probes_callable': callable(getattr(module, 'probes', None))}
    if not doc['has_invariants']:
        return doc
    try:
        doc['invariants'] = json.loads(json.dumps(module.INVARIANTS, allow_nan=False))
    except (TypeError, ValueError) as exc:
        doc['invariants_error'] = f'INVARIANTS 无法序列化为 JSON: {exc}'
        return doc
    if isinstance(doc['invariants'], list) and doc['invariants'] and doc['probes_callable']:
        doc['frames'] = evaluate(module, n)
    return doc


def main():
    module_path, n, out = Path(sys.argv[1]).resolve(), int(sys.argv[2]), Path(sys.argv[3])
    try:
        module = load(module_path)
    except Exception as exc:  # noqa: BLE001
        doc = {'import_error': f'{type(exc).__name__}: {exc}'}
    else:
        doc = describe(module, n)
    out.write_text(json.dumps(doc, ensure_ascii=False, allow_nan=False))


if __name__ == '__main__':
    main()
