"""Visible SVG text and the font family each text run actually gets (used by motion_qa_child).

Only text/tspan/textPath in the SVG namespace (or no namespace) count; <metadata>, <title> and
<desc> subtrees are ignored. A run's family is the nearest ancestor-or-self font-family from an
attribute, an inline style font-family, or an inline style `font:` shorthand. CSS selectors in
<style> are not evaluated: a <style> that sets a font is reported so the check can fail.
"""
import re
import xml.etree.ElementTree as ET

SVG_NS = '{http://www.w3.org/2000/svg}'
TEXT_TAGS = {'text', 'tspan', 'textPath'}
SKIP_TAGS = {'metadata', 'title', 'desc'}
NON_RENDERED = {'defs', 'symbol', 'clipPath', 'mask', 'pattern', 'marker'}
XLINK_HREF = '{http://www.w3.org/1999/xlink}href'
DECL = re.compile(r'''([A-Za-z-]+)\s*:\s*((?:"[^"]*"|'[^']*'|[^;"'}])+)''')
# `font:` shorthand: [style/variant/weight...] size[/line-height] family-list
# (the size needs a unit or a size keyword, so a unitless weight like 700 is not taken for it)
SIZE = re.compile(r'''(?:^|\s)(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:[a-z]+|%)|(?:xx?x?-)?(?:small|large)|medium|'''
                  r'''smaller|larger)(?:/\S+)?\s+(\S.*)$''', re.I)


def local(tag):
    if not isinstance(tag, str) or (tag.startswith('{') and not tag.startswith(SVG_NS)):
        return None
    return tag.rsplit('}', 1)[-1]


def declarations(css):
    """[(property, value)] in source order; property names are case-insensitive."""
    return [(m.group(1).lower(), m.group(2).strip()) for m in DECL.finditer(css or '')]


def shorthand_family(value):
    m = SIZE.search(value)
    return m.group(1).strip() if m else None


def own_family(el):
    """Presentation attribute first, then inline style declarations in order; the last
    font-family or (valid) font shorthand wins, so a later shorthand resets the family."""
    fam = (el.get('font-family') or '').strip() or None
    for prop, value in declarations(el.get('style')):
        if prop == 'font-family' and value:
            fam = value
        elif prop == 'font' and shorthand_family(value):
            fam = shorthand_family(value)
    return fam


def style_sets_font(el):
    return any(prop in ('font-family', 'font') for prop, _ in declarations(el.text))


def renderable(el):
    tag = local(el.tag)
    return tag is not None and tag not in SKIP_TAGS


def text_runs(el, fam, out):
    """(string, family) for .text of el and .tail of each child; descends through every
    rendered descendant (tspan, textPath, a, ...)."""
    if el.text:
        out.append((el.text, fam))
    for child in el:
        if renderable(child):
            text_runs(child, own_family(child) or fam, out)
        if child.tail:
            out.append((child.tail, fam))


def walk(el, fam, runs, flags):
    tag = local(el.tag)
    if tag is None or tag in SKIP_TAGS or tag in NON_RENDERED:
        return
    fam = own_family(el) or fam
    if tag == 'style' and style_sets_font(el):
        flags['style_font'] = True
    if tag == 'use' and (el.get('href') or el.get(XLINK_HREF) or '').lstrip('#') in flags['text_ids']:
        flags['use_text'] = True
    if tag in TEXT_TAGS:
        text_runs(el, fam, runs)
        return
    for child in el:
        walk(child, fam, runs, flags)


def ids_with_text(root):
    """ids of elements that contain a text element (anywhere, incl. <defs>)."""
    return {el.get('id') for el in root.iter() if el.get('id') and any(
        local(d.tag) in TEXT_TAGS for d in el.iter())}


def scan(svg):
    """{'runs': [(visible text, family or None)], 'style_font': bool, 'use_text': bool}.
    Text inside non-rendered containers (defs, symbol, clipPath, ...) is not visible; a <use>
    of an element holding text is flagged because QA does not resolve use-inheritance.
    Raises ET.ParseError."""
    root = ET.fromstring(svg)
    runs, flags = [], {'style_font': False, 'use_text': False, 'text_ids': ids_with_text(root)}
    walk(root, None, runs, flags)
    return {'runs': [(t.strip(), f) for t, f in runs if t.strip()],
            'style_font': flags['style_font'], 'use_text': flags['use_text']}


def scan_svg(svg):
    """([(visible text, family or None)], style_sets_font)."""
    got = scan(svg)
    return got['runs'], got['style_font']
