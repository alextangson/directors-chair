import importlib.util
from pathlib import Path
import unittest

source = Path(__file__).parents[1] / 'scripts/cut_summary.py'
spec = importlib.util.spec_from_file_location('cut_summary', source)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
summarize = module.summarize

class CutSummaryTest(unittest.TestCase):
    def test_window_is_open_at_end_and_bounded(self):
        data = ('\ufeff1\r\n00:00:00,000 --> 00:00:01,000\r\n这个八五折\r\n\r\n'
                '2\r\n00:00:01,000 --> 00:00:01,120\r\n仅此\r\n\r\n'
                '3\r\n00:00:01,120 --> 00:00:02,000\r\n下不为例').encode()
        result = summarize(data, 2030, [1000, 1900], 1)
        self.assertTrue(result['ok'])
        self.assertTrue(result['more'])
        self.assertEqual(result['segment'], [[1.0, 1.12, '仅此']])
        self.assertEqual(result['issues'], {'short': 1, 'fragment': 1})
        self.assertNotIn('segment', summarize(data))

    def test_overlap_bounds_and_invalid_blocks_fail(self):
        data = ('1\n00:00:01,000 --> 00:00:03,000\n口播内容\n\n'
                '00:00:02,900 --> 00:00:04,000\n口播内容\n\n'
                '3\n00:00:04,000 --> 00:00:04,000\n空\n\nbroken').encode()
        result = summarize(data, 3500)
        self.assertFalse(result['ok'])
        self.assertEqual(set(result['issues']), {'overlap_or_reordered','outside_video','repeat','bad_duration','malformed'})
        self.assertFalse(summarize(b'')['ok'])

    def test_gap_and_width_are_review_hints(self):
        data = '00:00:03.500 --> 00:00:04.500\n第一行\n第二行'.encode()
        result = summarize(data, 8100)
        self.assertTrue(result['ok'])
        self.assertEqual(result['issues'], {'pause':1, 'check_width':1, 'tail':1})
