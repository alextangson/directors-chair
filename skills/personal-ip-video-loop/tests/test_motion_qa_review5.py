"""Codex confirmation round: one regression test per finding (1-10)."""
import hashlib
import json
import os
from pathlib import Path
import sys
import unittest
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_motion_qa import CausalBase, make_font, qa, px  # noqa: E402  fixtures only
from test_motion_qa_binding import Binding  # noqa: E402  fixtures only
import motion_qa_svgtext as svgtext  # noqa: E402

GOOD = "'QA'"   # family of make_font(); declared but not installed -> pango failure only


def item(report, name):
    return next((r for r in report['results'] if r['name'] == name), None)


def runs(svg):
    return svgtext.scan_svg(svg)[0]


class SpikeDilution(unittest.TestCase):
    def test_1_flip_cell_during_global_brightening_is_caught(self):
        frames = np.zeros((60, 180, 320, 3), np.uint8)
        for f in range(60):
            frames[f] = min(f, 50)
        frames[20, 80:100, 140:160] = 255
        self.assertEqual(px.check_spikes(px.measure(frames))['frames'], [20])


class SvgText(unittest.TestCase):
    def test_2_tail_text_inside_text_is_collected(self):
        got = runs('<svg><text font-family="X"><tspan>5</tspan> items</text></svg>')
        self.assertEqual(sorted(got), [('5', 'X'), ('items', 'X')])

    def test_3_case_insensitive_property_and_font_shorthand(self):
        got = runs('<svg><text style="FONT-FAMILY: A">a</text>'
                   "<text style=\"font: 700 48px 'Good', sans-serif\">b</text></svg>")
        self.assertEqual(sorted(got), [('a', 'A'), ('b', "'Good', sans-serif")])
        _, styled = svgtext.scan_svg('<svg><style>t { FONT: 12px X }</style></svg>')
        self.assertTrue(styled)

    def test_6_metadata_title_desc_and_foreign_namespaces_are_ignored(self):
        svg = ('<svg xmlns="http://www.w3.org/2000/svg" xmlns:m="urn:m"><metadata><m:text>credit'
               '</m:text><text>x</text></metadata><title>t</title><desc>d</desc><m:text>q</m:text></svg>')
        self.assertEqual(runs(svg), [])


class PerElementFont(Binding):
    def font_shot(self, text, texts=('AB',)):
        make_font(self.dir / 'f.ttf')
        return self.shot(text=text, texts=[{'text': t, 'px': 30} for t in texts], fonts=['f.ttf'])

    def test_4_family_elsewhere_does_not_cover_text_without_one(self):
        item_ = item(self.font_shot(f'<g font-family="{GOOD}"/><text>AB</text>'), 'text.font_family')
        self.assertIn('没有 font-family', item_['message'])

    def test_4_style_element_setting_font_fails(self):
        report = self.font_shot(f'<style>text {{font-family: {GOOD}}}</style><text>AB</text>')
        self.assertIn('<style>', item(report, 'text.font_family')['message'])

    def test_5_manifest_must_cover_every_shown_character(self):
        report = self.font_shot(f'<text font-family="{GOOD}">Z</text>', texts=('A',))
        self.assertEqual(item(report, 'text.manifest')['measured']['extra_chars'], ['Z'])
        self.assertEqual(item(report, 'text.svg_glyphs')['status'], 'fail')
        ok = self.font_shot(f'<text font-family="{GOOD}">A</text>', texts=('AB',))  # typewriter
        self.assertIsNone(item(ok, 'text.manifest'))


class ChildDoc(CausalBase):
    def test_7_wrong_field_type_in_child_document_is_reported(self):
        path = self.module([{'kind': 'always', 'probe': 'd', 'frames': [0, 10], 'min': 40}])
        path.write_text('import sys, pathlib\npathlib.Path(sys.argv[3]).write_text(\'{"loaded_files": null}\')\n'
                        'raise SystemExit(0)\n' + path.read_text())
        report = self.run_qa(module=path)
        self.assertIn('loaded_files', item(report, 'causal.child')['message'])

    def test_8_fonts_null_is_a_schema_error_even_without_texts(self):
        report = self.run_qa(fonts=None)
        self.assertIn('contract.events', report['failed'])
        self.assertEqual(report['exit_code'], 1)


AUDIT = '''import os, pathlib
_here = pathlib.Path(__file__).parent
with open(_here / "rw.txt", "r+") as _f:
    _f.read()
os.close(os.open(_here / "rdwr.bin", os.O_RDWR))
open(_here / "out.log", "w").write("x")
from link_helper import Z
(_here / "temp.txt").read_text()
os.remove(_here / "temp.txt")
'''


class AuditHook(CausalBase):
    def test_9_read_modes_symlinks_and_deleted_files_are_bound(self):
        shared = self.dir.parent / (self.dir.name + '_shared')
        shared.mkdir()
        self.addCleanup(lambda: [p.unlink() for p in shared.iterdir()] and shared.rmdir())
        (shared / 'link_helper.py').write_text('Z = 0\n')
        os.symlink(shared / 'link_helper.py', self.dir / 'link_helper.py')
        for name in ('rw.txt', 'rdwr.bin', 'temp.txt'):
            (self.dir / name).write_text('x')
        path = self.module([{'kind': 'always', 'probe': 'd', 'frames': [0, 10], 'min': 40}])
        path.write_text(AUDIT + path.read_text())
        bind = item(self.run_qa(module=path), 'causal.source_binding')
        for name in ('rw.txt', 'rdwr.bin', 'link_helper.py'):
            self.assertIn(name, bind['message'])
        self.assertNotIn('out.log', bind['message'])
        self.assertIn('运行时读取过、现在不存在: temp.txt', bind['message'])


class Deadlines(CausalBase):
    def test_10_fifo_clip_times_out_as_contract_video(self):
        fifo = self.dir / 'c.mp4'
        os.mkfifo(fifo)
        old = px.TOOL_TIMEOUT
        px.TOOL_TIMEOUT = 2
        try:
            report = qa.run(fifo, self.events(), None, None)
        finally:
            px.TOOL_TIMEOUT = old
        self.assertIn('超过', item(report, 'contract.video')['message'])
        self.assertEqual(report['exit_code'], 1)


if __name__ == '__main__':
    unittest.main()
