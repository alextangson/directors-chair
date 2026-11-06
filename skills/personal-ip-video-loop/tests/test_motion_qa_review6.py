"""Codex final confirmation round: one regression test per finding (1-5)."""
from pathlib import Path
import sys
import unittest
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_motion_qa import make_font, px  # noqa: E402  fixtures only
from test_motion_qa_binding import Binding  # noqa: E402  fixtures only
import motion_qa_svgtext as svgtext  # noqa: E402

COUNTERS = '''
def render_svg(frame):
    nums = "".join(f'<text font-family="QA">{i:03d}</text>' for i in range(500))
    return f'<svg>{nums}<text font-family="Missing">Z</text></svg>'
'''


def item(report, name):
    return next((r for r in report['results'] if r['name'] == name), None)


class DoubleFlash(unittest.TestCase):
    def test_1_two_flashes_two_frames_apart_both_fail(self):
        frames = np.zeros((60, 180, 320, 3), np.uint8)
        frames[[20, 22]] = 255
        frames_ = px.check_spikes(px.measure(frames))['frames']
        self.assertEqual(frames_, [20, 21, 22])  # W-B-W at 21 is an A-B-A too


class SvgParsing(unittest.TestCase):
    def test_2_last_font_declaration_wins_and_style_beats_attribute(self):
        runs = svgtext.scan_svg('<svg><text font-family="Attr" style="font-family:Good;font:30px Missing">'
                                'a</text><text style="font:30px X;font-family:Y">b</text></svg>')[0]
        self.assertEqual(sorted(runs), [('a', 'Missing'), ('b', 'Y')])

    def test_4_text_under_a_inside_and_outside_text_is_found(self):
        svg = ('<svg><text><a href="#x"><tspan font-family="Missing">Z</tspan></a></text>'
               '<a href="#y"><g><text font-family="B">Q</text></g></a></svg>')
        self.assertEqual(sorted(svgtext.scan_svg(svg)[0]), [('Q', 'B'), ('Z', 'Missing')])

    def test_5_unused_defs_text_is_invisible_but_use_of_text_is_flagged(self):
        unused = svgtext.scan('<svg><defs><text id="u" font-family="Missing">Z</text></defs>'
                              '<symbol><text>S</text></symbol></svg>')
        self.assertEqual((unused['runs'], unused['use_text']), ([], False))
        used = svgtext.scan('<svg xmlns:xlink="http://www.w3.org/1999/xlink"><defs><g id="lbl">'
                            '<text>Z</text></g></defs><use xlink:href="#lbl"/></svg>')
        self.assertTrue(used['use_text'])


class ManyCounters(Binding):
    def test_3_hundreds_of_distinct_strings_do_not_hide_a_bad_family(self):
        make_font(self.dir / 'f.ttf', chars='0123456789Z')
        path = self.dir / 'anim.py'
        self.shot(texts=[{'text': '0123456789Z', 'px': 30}], fonts=['f.ttf'])  # writes clip + module
        path.write_text(path.read_text().split('def render_svg')[0] + COUNTERS)
        import hashlib
        import test_motion_qa_binding as tb
        report = tb.qa.run(self.dir / 'c.mp4', self.events(
            texts=[{'text': '0123456789Z', 'px': 30}], fonts=['f.ttf'],
            source_files={'anim.py': hashlib.sha256(path.read_bytes()).hexdigest()}), str(path), None)
        fam = item(report, 'text.font_family')
        self.assertIn('Z', fam['measured'])
        self.assertIn('Missing', fam['message'])


if __name__ == '__main__':
    unittest.main()
