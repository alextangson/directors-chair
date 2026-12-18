"""Exercise the local-only scheduling and preflight boundary. No real accounts."""
import hashlib
import json
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / 'scripts'))
from preflight import inspect
from schedule_slots import from_workspace, load_plan, slot, stamp, suggest

NOW = datetime.fromisoformat('2026-12-19T14:00:00+08:00')
RULE = dict(platform='douyin', account='测试', time='18:00', timezone='Asia/Shanghai',
            cadence='alternate', start='2026-12-20')
ROW = dict(platform='douyin', account_display_name='测试', content_id='test', timezone='Asia/Shanghai')
PLAN = dict(content_id='test', platforms=[ROW])


class ScheduleTest(unittest.TestCase):
    def test_other_day_occupied_in_utc(self):
        previous = dict(content_id='other', platforms=[dict(ROW, publication={'status': 'scheduled',
                        'scheduled_at': '2026-12-20T10:00:00Z'})])
        out = suggest(PLAN, [RULE], [previous], NOW)['platforms'][0]
        self.assertEqual(out['proposed_at'], '2026-12-22T18:00:00+08:00')
        previous['platforms'][0]['account_display_name'] = '其他'
        self.assertEqual(suggest(PLAN, [RULE], [previous], NOW)['platforms'][0]['proposed_at'],
                         '2026-12-20T18:00:00+08:00')

    def test_daily_weekly_dst_and_future_start(self):
        self.assertEqual(slot(dict(RULE, cadence='daily'), NOW, set()), '2026-12-19T18:00:00+08:00')
        self.assertEqual(slot(dict(RULE, cadence='weekly', days=[1, 3]), NOW, set()), '2026-12-21T18:00:00+08:00')
        self.assertEqual(slot(dict(RULE, cadence='daily', timezone='America/New_York', time='02:30'),
                              stamp('2026-03-08T00:05:00-05:00'), set()), '2026-03-09T02:30:00-04:00')
        self.assertEqual(slot(dict(RULE, cadence='daily', timezone='America/New_York', time='01:30'),
                              stamp('2026-11-01T00:05:00-04:00'), set()), '2026-11-02T01:30:00-05:00')

    def test_history_is_not_a_rule_and_unconfirmed_times_stay_unset(self):
        for rules in ([], [RULE, RULE], [dict(RULE, account='另一账号')], [dict(RULE, start='bad')]):
            result = suggest(PLAN, rules, [], NOW)
            self.assertFalse(result['ok'])
            self.assertNotIn('proposed_at', result['platforms'][0])
        self.assertFalse(suggest(PLAN, [RULE], [PLAN], NOW)['ok'])
        for point in ('2026-12-18T18:00:00+08:00', '2026-12-21T18:00:00', '2026-12-21T18:00:00+01:00'):
            result = suggest(dict(PLAN, platforms=[dict(ROW, scheduled_at=point)]), [RULE], [], NOW)
            self.assertFalse(result['ok'])
            self.assertNotIn('proposed_at', result['platforms'][0])
        point = '2026-12-21T18:00:00+08:00'
        fixed = dict(PLAN, platforms=[dict(ROW, scheduled_at=point)])
        self.assertEqual(suggest(fixed, [], [], NOW)['platforms'][0]['scheduled_at'], point)
        self.assertFalse(suggest(fixed, [RULE], [dict(fixed, content_id='another')], NOW)['ok'])

    def test_read_only_workspace(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            file = root / 'projects/current/06-publish/publish-plan.json'
            file.parent.mkdir(parents=True)
            file.write_text(json.dumps(PLAN))
            self.assertFalse(from_workspace(file, NOW)['ok'])
            config = root / 'production/account-schedule.json'
            config.parent.mkdir()
            config.write_text(json.dumps(dict(schema_version=1, rules=[RULE])))
            self.assertTrue(from_workspace(file, NOW)['ok'])
            self.assertEqual(file.read_text(), json.dumps(PLAN))

    def test_receipts_never_reupload_even_after_archive(self):
        for pub in ({'status': 'submission_unknown'}, {'status': 'public'}, {'status': 'submitted'},
                    {'status': 'scheduled'}, {'status': 'not_prepared', 'submitted_at': NOW.isoformat()}):
            plan = dict(PLAN, platforms=[dict(ROW, publication=pub)])
            for result in (suggest(plan, [RULE], [], NOW), inspect(plan, NOW)):
                self.assertEqual(result['platforms'][0]['next_action'], 'verify_receipt_only')
                self.assertNotIn('proposed_at', result['platforms'][0])
        for status in ['new_unrecognized_status', 'paused_by_user', 'uploading', 'rejected']:
            plan = dict(PLAN, platforms=[dict(ROW, publication={'status':status})])
            self.assertFalse(suggest(plan, [RULE], [], NOW)['ok'])
            self.assertFalse(inspect(plan, NOW)['ok'])

    def test_restore_execution_state_and_protect_user_control(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'projects/test/06-publish/publish-plan.json'
            path.parent.mkdir(parents=True)
            path.write_text(json.dumps(PLAN))
            progress = path.with_name('execution-state.json')
            for state, expected in [
                ({'platforms': {'douyin': {'phase': 'uploading'}}}, 'check_platform_first'),
                ({'platforms': [{'platform': 'douyin', 'phase': 'submission_unknown'}]}, 'verify_receipt_only'),
                ({'platforms': {'douyin': {'phase': 'editing', 'submitted_at': NOW.isoformat()}}}, 'verify_receipt_only'),
                ({'phase': 'paused_by_user'}, 'wait_for_user_resume'),
                ({'platforms': {'douyin': {'phase': 'paused_by_user'}}}, 'wait_for_user_resume'),
                ({'status': 'scheduled'}, 'verify_receipt_only'),
            ]:
                progress.write_text(json.dumps(state))
                for result in [from_workspace(path, NOW), inspect(load_plan(path), NOW)]:
                    self.assertEqual(result['platforms'][0]['next_action'], expected)
                    self.assertNotIn('proposed_at', result['platforms'][0])
            self.assertEqual(path.read_text(), json.dumps(PLAN))
        paused = dict(PLAN, browser={'handed_off': True}, platforms=[dict(ROW, publication={'status':'submitted'})])
        self.assertEqual(inspect(paused, NOW)['platforms'][0]['next_action'], 'wait_for_user_resume')
        for patch in [dict(phase='editing'), dict(phase='verifying'), dict(publish_mode='unknown'),
                      dict(scheduled_at='2026-12-21T18:00:00+08:00', publication={'scheduled_at':'2026-12-23T18:00:00+08:00'})]:
            result = suggest(dict(PLAN, platforms=[dict(ROW, **patch)]), [RULE], [], NOW)
            self.assertFalse(result['ok'])
            self.assertNotIn('proposed_at', result['platforms'][0])

    def test_evidence_of_a_previous_upload_survives_a_partial_write(self):
        for patch in ({'upload_attempted_at': NOW.isoformat()}, {'upload_completed_at': NOW.isoformat()},
                      {'upload_completion_evidence': 'local-proof'}, {'state': 'uploading'}):
            plan = dict(PLAN, platforms=[dict(ROW, publication={'status':'not_prepared'}, **patch)])
            self.assertEqual(suggest(plan, [RULE], [], NOW)['platforms'][0]['next_action'], 'check_platform_first')
            self.assertEqual(inspect(plan, NOW)['platforms'][0]['next_action'], 'check_platform_first')
        for progress in ({'state':'submission_unknown'}, {'phase':'submitted'}, {'status':'published'}):
            plan = dict(PLAN, _execution={'platforms':{'douyin':progress}})
            self.assertEqual(suggest(plan, [RULE], [], NOW)['platforms'][0]['next_action'], 'verify_receipt_only')

    def test_local_preflight_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            def asset(name):
                f = Path(tmp) / name
                f.write_bytes(name.encode())
                return dict(path=str(f), sha256=hashlib.sha256(f.read_bytes()).hexdigest())
            video = dict(asset('film'), approval_receipt='test-cut')
            cover = dict(asset('portrait'), ratio='3:4')
            row = dict(ROW, title='标题', caption='描述', account_public_profile='test-only',
                       covers=[cover], scheduled_at='2026-12-22T18:00:00+08:00',
                       authorization={'user_message':'仅用于本地测试'}, check_id='test-check')
            doc = dict(PLAN, platforms=[row], final_video=video, approved_covers=[cover])
            self.assertTrue(inspect(doc, NOW)['ok'])
            incomplete = dict(row, platform='bilibili', check_id=None, authorization=None)
            some = dict(doc, platforms=[row, incomplete])
            self.assertFalse(inspect(some, NOW)['ok'])
            selected = inspect(some, NOW, ['douyin'])
            self.assertTrue(selected['ok'])
            self.assertEqual([r['platform'] for r in selected['platforms']], ['douyin'])
            self.assertFalse(inspect(some, NOW, ['bilibili'])['ok'])
            self.assertFalse(inspect(some, NOW, ['wechat_video'])['ok'])
            self.assertFalse(inspect(dict(doc, final_video=dict(video, approval_receipt=' ')), NOW)['ok'])
            self.assertFalse(inspect(dict(doc, approved_covers=[dict(cover,ratio='4:3'),cover]), NOW)['ok'])
            copy = Path(tmp) / 'copy'
            copy.write_bytes(Path(video['path']).read_bytes())
            self.assertTrue(inspect(dict(doc, platforms=[dict(row, video=str(copy))]), NOW)['ok'])
            self.assertFalse(inspect(dict(doc, platforms=[dict(row, video=asset('wrong'))]), NOW)['ok'])
            self.assertFalse(inspect(dict(doc, platforms=[dict(row, video=dict(video, sha256='wrong'))]), NOW)['ok'])
            for patch in (dict(authorization={'user_message': ' '}), dict(authorization={'user_message':None}),
                          dict(covers=[dict(cover, ratio='4:3')]), dict(covers=[dict(cover, sha256=None)]),
                          dict(covers=[dict(asset('other'), ratio='3:4')]), dict(content_id='other'),
                          dict(scheduled_at='2026-12-17T18:00:00+08:00'), dict(publish_mode='immediate'),
                          dict(timezone='No/Such'), dict(video_path='/other')):
                self.assertFalse(inspect(dict(doc, platforms=[dict(row, **patch)]), NOW)['ok'], patch)
            Path(video['path']).write_bytes(b'changed')
            self.assertFalse(inspect(doc, NOW)['ok'])


if __name__ == '__main__':
    unittest.main()
