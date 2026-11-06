"""Child process for motion_qa's causal layer.

Usage: python -E -P -X pycache_prefix=<fresh dir> motion_qa_child.py <module.py> <frames> <out.json> <opts>
<opts> is JSON {"keyframes": [int]}. Imports the shot module in a fresh interpreter,
evaluates probes(frame) for every frame, calls render_svg(frame) for every frame (keeping the
keyframes' SVG, collecting visible text and font-family values), records every file under the
module's folder opened for reading (audit hook), and writes one JSON document to <out.json>. Anything that
prevents writing it (SystemExit, crash, timeout) is reported by the parent as a causal failure.
"""
import importlib.util
import json
import math
import numbers
import os
import site
import sys
import sysconfig
import xml.etree.ElementTree as ET
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # -P drops it; stdlib-only helper
import motion_qa_svgtext as svgtext  # noqa: E402

OPENED = set()


def number_or_none(v):
    """Any real number (incl. numpy scalars, via numbers.Real) except bool; None otherwise."""
    if isinstance(v, bool) or not isinstance(v, numbers.Real):
        return None
    try:
        v = float(v)
    except (TypeError, ValueError, OverflowError):
        return None
    return v if math.isfinite(v) else None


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


def families(svg):
    """Effective font-family values of the visible text runs (None when a run has none)."""
    return {fam for _, fam in svgtext.scan_svg(svg)[0]}


def render_one(module, f):
    try:
        svg = module.render_svg(f)
    except Exception as exc:  # noqa: BLE001
        return None, f'{type(exc).__name__}: {exc}'
    return (svg, None) if isinstance(svg, str) else (None, f'返回 {type(svg).__name__}，不是 str')


def renders(module, n, keyframes):
    doc = {'has_render_svg': callable(getattr(module, 'render_svg', None))}
    if not doc['has_render_svg']:
        return doc
    svgs, errors, chars, flags = {}, {}, {}, {'style_font': False, 'use_text': False}
    for f in range(n):
        svg, err = render_one(module, f)
        try:
            got = svgtext.scan(svg) if not err else None
        except ET.ParseError as exc:
            err = f'SVG 解析失败: {exc}'
        if err:
            errors[str(f)] = err
            continue
        for text, fam in got['runs']:
            chars.setdefault(fam, set()).update(text)
        flags = {k: v or got[k] for k, v in flags.items()}
        if f in keyframes:
            svgs[str(f)] = svg
    # one entry per effective family list with every character it shows: bounded by
    # families x characters, so counters and typewriters never push anything out
    doc.update(svgs=svgs, render_errors=errors, style_sets_font=flags['style_font'],
               use_text=flags['use_text'],
               text_runs=[[''.join(sorted(c)), fam] for fam, c in sorted(chars.items(), key=str)])
    return doc


def describe(module, n, opts):
    doc = {'has_invariants': hasattr(module, 'INVARIANTS'),
           'probes_callable': callable(getattr(module, 'probes', None))}
    doc.update(renders(module, n, set(opts.get('keyframes', []))))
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


def skip_roots():
    paths = sysconfig.get_paths()
    roots = [paths.get(k) for k in ('stdlib', 'platstdlib', 'purelib', 'platlib')]
    return [Path(p).resolve() for p in roots + site.getsitepackages()
            + [site.getusersitepackages()] + [sys.pycache_prefix] if p]


def reading(mode, flags):
    """r, r+, w+, a+, O_RDONLY, O_RDWR can read; w, a, x and O_WRONLY cannot."""
    if isinstance(mode, str):
        return 'r' in mode or '+' in mode
    return not (isinstance(flags, int) and flags & os.O_ACCMODE == os.O_WRONLY)


def under(path, roots):
    return any(path == r or path.is_relative_to(r) for r in roots)


def watch_opens(roots, exclude):
    """Audit hook: every path under the module folder (judged on the absolute, unresolved path,
    so symlinked helpers count) opened for reading during import, probes and render_svg."""
    skip = skip_roots() + [Path(os.path.abspath(exclude)), Path(__file__).resolve()]

    def hook(event, args):
        if event != 'open' or not args or not isinstance(args[0], (str, bytes)):
            return
        mode = args[1] if len(args) > 1 else None
        flags = args[2] if len(args) > 2 else None
        try:
            p = Path(os.path.abspath(os.fsdecode(args[0])))
            if reading(mode, flags) and under(p, roots) and not (
                    under(p, skip) or under(p.resolve(), skip)):
                OPENED.add(str(p))
        except (OSError, ValueError, RuntimeError):
            return
    sys.addaudithook(hook)


def local_files():
    """Everything read, including files deleted since (the parent reports those)."""
    return sorted(p for p in OPENED if not Path(p).is_dir())


def main():
    module_path, n, out = Path(sys.argv[1]).resolve(), int(sys.argv[2]), Path(sys.argv[3])
    opts = json.loads(sys.argv[4]) if len(sys.argv) > 4 else {}
    raw = Path(os.path.abspath(sys.argv[1])).parent
    watch_opens({raw, module_path.parent}, out)
    try:
        module = load(module_path)
    except Exception as exc:  # noqa: BLE001
        doc = {'import_error': f'{type(exc).__name__}: {exc}'}
    else:
        doc = describe(module, n, opts)
    doc['loaded_files'] = local_files()
    out.write_text(json.dumps(doc, ensure_ascii=False, allow_nan=False))


if __name__ == '__main__':
    main()
