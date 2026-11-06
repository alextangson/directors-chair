#!/usr/bin/env python3
"""Source-to-video binding and real font resolution for motion_qa (needs --module).

render binding: the child returns render_svg(frame) for a few keyframes; we rasterize them with
rsvg-convert at the clip's resolution, push them through the same yuv + 320x180 path as the
decoded clip, and compare per cell. A clip rendered from older source fails here.

font family: rsvg-convert (pango) falls back silently when a family name does not resolve, so
the first family of every font-family list in the SVG must be (1) a family name in a declared
font file's name table and (2) a family pango itself lists (pango-list), compared without case.
"""
import functools
import re
import shutil
import subprocess
from pathlib import Path
import numpy as np

import motion_qa_pixels as px
from motion_qa_pixels import result

MAX_KEYFRAMES = 12
TOOL_TIMEOUT = 60  # seconds per rsvg-convert / ffmpeg / pango-list call
# Rendered keyframe vs decoded clip frame, max over cells. Calibration (2026-11-06):
#   own source vs own clip: s03-fixed (fast/crf18) 0.58, s03-before 0.58, e2e base 0.46;
#   stale clip: edges/stale_video keyframes f30/32/65/89 = 87.6/78.2/61.3/61.3 (f0 0.42).
RENDER_CELL_MAX = 3.0   # own render 0.58 -> 5.2x margin; stale 61.3 -> 20x
GENERIC = {'serif', 'sans-serif', 'sans', 'monospace', 'cursive', 'fantasy', 'system-ui',
           'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong',
           'inherit', 'initial', 'unset', 'default'}
IDENT = re.compile(r'^-?[A-Za-z_\u0080-\U0010ffff][\w\u0080-\U0010ffff-]*$')


def keyframes(data, n):
    """First, last, every impact event, then each hold's midpoint; at most MAX_KEYFRAMES."""
    picks = [0, n - 1] + sorted(ev['frame'] for ev in data['events'] if ev['phase'] == 'impact')
    picks += [(a + min(b, n)) // 2 for a, b in data['holds']]
    seen = []
    for f in picks:
        if 0 <= f < n and f not in seen:
            seen.append(f)
    return sorted(seen[:MAX_KEYFRAMES])


def run_tool(cmd, data, label):
    try:
        return subprocess.run(cmd, input=data, capture_output=True, timeout=TOOL_TIMEOUT)
    except subprocess.TimeoutExpired:
        raise RuntimeError(f'{label} 超过 {TOOL_TIMEOUT}s 未结束') from None


def rasterize(svg, stream):
    rsvg = shutil.which('rsvg-convert')
    if not rsvg:
        raise RuntimeError('找不到 rsvg-convert，无法光栅化 render_svg')
    png = run_tool([rsvg, '-w', str(stream['width']), '-h', str(stream['height']), '-f', 'png'],
                   svg.encode(), 'rsvg-convert')
    if png.returncode != 0 or not png.stdout:
        raise RuntimeError(f'rsvg-convert 失败: {png.stderr.decode(errors="replace")[-300:]}')
    vf = f'format={stream.get("pix_fmt") or "yuv420p"},scale={px.SMALL_W}:{px.SMALL_H}'
    ff = run_tool(['ffmpeg', '-v', 'error', '-f', 'png_pipe', '-i', '-', '-map', '0:v:0', '-vf', vf,
                   '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], png.stdout, 'ffmpeg 缩放')
    if ff.returncode != 0 or len(ff.stdout) != px.SMALL_W * px.SMALL_H * 3:
        raise RuntimeError(f'ffmpeg 缩放失败: {ff.stderr.decode(errors="replace")[-300:]}')
    return np.frombuffer(ff.stdout, np.uint8).reshape(px.SMALL_H, px.SMALL_W, 3)


def pair_sheet(rendered, decoded, frame, path):
    from PIL import Image, ImageDraw
    sheet = Image.new('RGB', (px.SMALL_W * 2, px.SMALL_H + 20), 'black')
    draw = ImageDraw.Draw(sheet)
    for i, (img, label) in enumerate([(decoded, 'clip'), (rendered, 'render_svg')]):
        sheet.paste(Image.fromarray(img), (i * px.SMALL_W, 20))
        draw.text((i * px.SMALL_W + 4, 4), f'frame {frame} {label}', fill='white')
    sheet.save(path)
    return str(path)


def compare_keyframes(doc, rgb, stream, frames, out_dir):
    bad, measured, sheets = [], {}, []
    for f in frames:
        rendered = rasterize(doc['svgs'][str(f)], stream)
        v = float(px.cell_diff(rendered, rgb[f]).max())
        measured[f] = round(v, 3)
        if v > RENDER_CELL_MAX:
            bad.append(f)
            if out_dir and len(sheets) < 3:
                sheets.append(pair_sheet(rendered, rgb[f], f, Path(out_dir) / f'render_binding-f{f}.png'))
    return bad, measured, sheets


def render_binding(doc, rgb, stream, frames, out_dir=None):
    name = 'causal.render_binding'
    if not doc.get('has_render_svg'):
        return result(name, 3, 'warn', message='模块没有 render_svg(frame)，成片与源码未绑定（无法发现忘了重渲）')
    errors = {f: doc.get('render_errors', {}).get(str(f)) for f in frames
              if str(f) not in doc.get('svgs', {})}
    if errors:
        return result(name, 3, 'fail', sorted(errors), errors, 'render_svg 在关键帧上出错')
    try:
        bad, measured, sheets = compare_keyframes(doc, rgb, stream, frames, out_dir)
    except (RuntimeError, OSError, KeyError, ValueError) as exc:
        return result(name, 3, 'fail', message=f'无法光栅化关键帧: {exc}')
    item = result(name, 3, 'fail' if bad else 'pass', bad, measured,
                  f'关键帧重渲与成片相比任一格 ≤{RENDER_CELL_MAX}' + ('；成片不是这份源码渲的' if bad else ''))
    if sheets:
        item['sheets'] = sheets
    return item


def split_families(raw):
    """CSS font-family list -> [(name, quoted)]; commas inside quotes do not split."""
    out = []
    for m in re.finditer(r'''\s*(?:"([^"]*)"|'([^']*)'|([^,]+))\s*(?:,|$)''', raw):
        if m.group(0).strip() in ('', ','):
            continue
        quoted = m.group(3) is None
        name = (m.group(1) if m.group(1) is not None else m.group(2)) if quoted else m.group(3)
        out.append((' '.join(name.split()) if not quoted else name.strip(), quoted))
    return out


def declared_names(font_paths):
    from fontTools.ttLib import TTFont, TTCollection
    names = set()
    for path in font_paths:
        try:
            with open(path, 'rb') as fh:
                collection = fh.read(4) == b'ttcf'
                fh.seek(0)
                faces = TTCollection(fh).fonts if collection else [TTFont(fh)]
                names |= {r.toUnicode().strip().casefold() for face in faces
                          for r in face['name'].names if r.nameID in (1, 16)}
        except Exception:  # noqa: BLE001 - unreadable fonts already fail text.glyphs
            continue
    return names


@functools.lru_cache(maxsize=1)
def installed_families():
    """Family names pango (the library rsvg-convert renders text with) can resolve."""
    tool = shutil.which('pango-list')
    if not tool:
        raise RuntimeError('找不到 pango-list，无法确认 rsvg-convert 能否找到字体')
    out = run_tool([tool], None, 'pango-list').stdout.decode(errors='replace')
    fams = {re.sub(r' \((monospace|variable)\)$', '', ln.rstrip()).strip().casefold()
            for ln in out.splitlines() if ln.strip() and not ln[0].isspace()}
    if not fams:
        raise RuntimeError('pango-list 没有列出任何字体')
    return frozenset(fams)


def family_problem(raw, declared, installed):
    entries = split_families(raw)
    if not entries:
        return '空的 font-family'
    name, quoted = entries[0]
    if not quoted and not all(IDENT.match(w) for w in name.split()):
        return f'第一个字族 {name} 没加引号且含特殊字符，CSS 解析不到，rsvg 会回退'
    if name.casefold() in GENERIC:
        return f'第一个字族是通用族 {name}，没有指定具体字体'
    if name.casefold() not in declared:
        return f'第一个字族 {name!r} 不是声明字体文件 name 表里的字族名'
    if name.casefold() not in installed:
        return f'本机 pango/rsvg 找不到字族 {name!r}（没安装），会静默回退'
    return None


def font_family_check(doc, font_paths):
    name = 'text.font_family'
    if not doc.get('has_render_svg'):
        return result(name, 2, 'fail', message='有文字但模块没有 render_svg(frame)，无法核对实际字体')
    if doc.get('render_errors'):
        frames = sorted(int(f) for f in doc['render_errors'])
        return result(name, 2, 'fail', frames, doc['render_errors'], 'render_svg 出错，无法核对字体')
    if doc.get('style_sets_font'):
        return result(name, 2, 'fail', message='SVG 的 <style> 里设置了 font-family/font；QA 不解析 CSS '
                      '选择器，请把字体写在 font-family 属性或行内 style 上')
    if doc.get('use_text'):
        return result(name, 2, 'fail', message='SVG 用 <use> 引用了含文字的元素；QA 不解析 use 继承，'
                      '请直接画出文字（不要经 <use>）')
    runs = doc.get('text_runs', [])
    if not runs:
        return result(name, 2, 'fail', message='事件表有文字，但 SVG 里没写 font-family 的可见文字都没有')
    try:
        installed = installed_families()
    except (RuntimeError, OSError) as exc:
        return result(name, 2, 'fail', message=str(exc))
    declared = declared_names(font_paths)
    problems = {}
    for text, fam in runs:
        p = (family_problem(fam, declared, installed) if fam
             else f'文字 {text!r} 没有 font-family（自身和祖先都没写）')
        if p:
            problems[text] = p
    return result(name, 2, 'fail' if problems else 'pass',
                  measured=problems or sorted({fam for _, fam in runs}),
                  message='; '.join(sorted(set(problems.values()))[:5]))
