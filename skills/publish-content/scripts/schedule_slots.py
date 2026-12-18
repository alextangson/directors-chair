#!/usr/bin/env python3
"""Propose local slots for a specific plan. No scheduling, reservations, approval or network calls."""
import argparse
from datetime import date, datetime, time, timedelta, timezone
import json
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

UTC = timezone.utc
UNSENT = {'not_prepared', 'not_submitted', 'draft', 'local_draft', 'not_started'}
SENT = {'scheduled', 'submitted', 'public', 'published', 'posted', 'live', 'reviewing',
        'under_review', 'pending_review', 'submitting', 'submission_unknown', 'overdue'}


def text(v):
    return v.strip() if isinstance(v, str) else ''


def platform(row):
    key = text(row.get('platform'))
    return 'xiaohongshu' if key == 'xhs' else key


def stamp(value, zone=None):
    point = datetime.fromisoformat(text(value).replace('Z', '+00:00'))
    if point.tzinfo is None:
        raise ValueError('time requires an explicit offset')
    if zone and point.astimezone(ZoneInfo(zone)).utcoffset() != point.utcoffset():
        raise ValueError('UTC offset disagrees with timezone')
    return point.astimezone(UTC)


def publication(row, plan=None):
    """A work-in-progress can restrict the next step but cannot prove a platform receipt."""
    plan = plan or {}
    pub = row.get('publication', {})
    state = plan.get('_execution', {})
    browser = plan.get('browser') or {}
    if not all(isinstance(x, dict) for x in (pub, state, browser)):
        raise ValueError('unreadable publication state')
    items = state.get('platforms', {})
    key = platform(row)
    if isinstance(items, dict):
        entries = [value for k, value in items.items() if platform({'platform': k}) == key]
    elif isinstance(items, list) and all(isinstance(r, dict) and platform(r) for r in items):
        entries = [r for r in items if platform(r) == key]
    else:
        raise ValueError('unreadable execution state')
    if len(entries) > 1 or (entries and not isinstance(entries[0], dict)):
        raise ValueError('ambiguous execution state')
    sources = [pub, row, *entries]
    controls = [*sources, state, browser, plan]
    if any(x.get('handed_off') or x.get('paused_by_user') or x.get('ownership') == 'user' or
           any(x.get(k) in ('paused_by_user', 'handed_off') for k in ('phase', 'status', 'state')) for x in controls):
        return 'paused_by_user', 'wait_for_user_resume'
    statuses = [x[k] for x in sources for k in ('status', 'phase', 'state') if k in x]
    # Some older sessions only recorded a single phase for the entire browser space.
    statuses.extend(x['phase'] for x in (browser, state, plan) if x.get('phase'))
    if state and not entries and not state.get('phase'):
        statuses.append(state.get('status') or state.get('state') or 'unknown_execution_state')
    submitted = any(x.get(k) for x in sources for k in
                    ('submitted_at', 'post_id', 'published_at', 'receipt_at', 'submitted', 'public_url'))
    sent = next((s for s in statuses if s in SENT), None)
    if submitted or sent:
        return sent or 'submission_unknown', 'verify_receipt_only'
    unknown = [s for s in statuses if s not in UNSENT]
    if unknown or any(x.get(k) for x in sources for k in
                      ('upload_attempted_at', 'upload_started_at', 'upload_completed_at', 'upload_completion_evidence')):
        return unknown[0] if unknown else 'uploading', 'check_platform_first'
    return statuses[0] if statuses else 'not_prepared', 'prepare_and_check'


def slot(rule, now, occupied):
    zone = ZoneInfo(rule['timezone'])
    clock = time.fromisoformat(rule['time'])
    if clock.isoformat(timespec='minutes') != rule['time'] or clock.tzinfo:
        raise ValueError('invalid time')
    cadence = rule['cadence']
    start = now.astimezone(zone).date()
    if cadence == 'alternate':
        anchor = date.fromisoformat(rule['start'])
        start = max(start, anchor)
    elif cadence == 'weekly':
        days = rule.get('days')
        if not isinstance(days, list) or not days or any(type(n) is not int or n not in range(1, 8) for n in days):
            raise ValueError('invalid weekdays')
    elif cadence != 'daily':
        raise ValueError('unknown cadence')
    for offset in range(91):
        day = start + timedelta(days=offset)
        if cadence == 'weekly' and day.isoweekday() not in days:
            continue
        if cadence == 'alternate' and (day - anchor).days % 2:
            continue
        local = datetime.combine(day, clock, tzinfo=zone)
        # Never guess at a missing or repeated wall-clock minute during a DST change.
        if local.utcoffset() != local.replace(fold=1).utcoffset():
            continue
        tick = local.astimezone(UTC)
        if tick > now and tick not in occupied:
            return local.isoformat()
    raise ValueError('no free slot within 90 days')


def rows(plan):
    items = plan['platforms']
    if not isinstance(items, list) or not items or not all(isinstance(r, dict) and platform(r) for r in items):
        raise ValueError('invalid platform list')
    return items


def video_hash(plan):
    video = plan.get('final_video')
    return text(video.get('sha256')).lower() if isinstance(video, dict) else ''


def conflicts(row, plan, history):
    busy = set()
    identity = text(row.get('account_public_profile'))
    account = text(row.get('account_display_name'))
    video = video_hash(plan)
    for other in history:
        for saved in rows(other):
            if platform(saved) != platform(row):
                continue
            reference = text(saved.get('account_public_profile'))
            name = text(saved.get('account_display_name'))
            # Old records with no account information cannot rule out a collision.
            if identity and reference:
                if identity != reference and account != name:
                    continue
            elif name and name != account:
                continue
            status, action = publication(saved, other)
            if status in {'rejected', 'removed', 'taken_down', 'blocked', 'review_failed'}:
                continue
            if ((plan.get('content_id') and plan['content_id'] == other.get('content_id')) or
                    (video and video == video_hash(other))):
                raise ValueError('same release in another plan, verify before continuing')
            pub = saved.get('publication', {})
            value = pub.get('scheduled_at') or saved.get('scheduled_at') or pub.get('published_at')
            if value:
                busy.add(stamp(value).replace(second=0, microsecond=0))
            elif action == 'verify_receipt_only' and status in {'submitting', 'submission_unknown', 'scheduled'}:
                raise ValueError('another submission has no confirmed time')
    return busy


def suggest(plan, rules, history, now):
    if plan.get('example_only') or not isinstance(rules, list):
        raise ValueError('use a real plan and saved rules')
    result, seen = [], set()
    for row in rows(plan):
        key = platform(row)
        if key in seen:
            raise ValueError(f'{key}: duplicate platform')
        seen.add(key)
        status, action = publication(row, plan)
        out = {'platform': key, 'next_action': action, 'status': status}
        result.append(out)
        if action != 'prepare_and_check':
            continue
        try:
            account = text(row.get('account_display_name'))
            if not account or account == '你的账号昵称':
                raise ValueError('specify the intended account')
            if row.get('content_id') and row.get('content_id') != plan.get('content_id'):
                raise ValueError('content identity mismatch')
            busy = conflicts(row, plan, history)
            recorded = row.get('publication', {}).get('scheduled_at')
            fixed = row.get('scheduled_at') or recorded
            if recorded and stamp(fixed) != stamp(recorded):
                raise ValueError('scheduled times disagree')
            if row.get('publish_mode') not in (None, 'scheduled', 'immediate'):
                raise ValueError('unknown publish mode')
            if fixed:
                zone = text(row.get('timezone'))
                if not zone or row.get('publish_mode') == 'immediate':
                    raise ValueError('confirm scheduling mode and timezone')
                tick = stamp(fixed, zone)
                if tick <= now or tick.replace(second=0, microsecond=0) in busy:
                    raise ValueError('existing time passed or occupied, do not silently reschedule')
                out.update(next_action='verify_existing_time', scheduled_at=fixed, timezone=zone)
            elif row.get('publish_mode') == 'immediate':
                out.update(next_action='verify_explicit_immediate_request')
            else:
                matches = [r for r in rules if platform(r) == key and text(r.get('account')) == account]
                if len(matches) != 1:
                    raise ValueError('no unique account rule, confirm the time')
                rule = matches[0]
                out.update(next_action='verify_suggested_slot', proposed_at=slot(rule, now, busy), timezone=rule['timezone'])
        except (ValueError, TypeError, KeyError, AttributeError, OverflowError) as error:
            out.update(next_action='needs_review', reason=str(error))
    return {'ok': all(item['next_action'] not in {'needs_review', 'check_platform_first', 'wait_for_user_resume'} for item in result),
            'scope': 'suggestions_only_check_live_calendar_and_authorization', 'platforms': result}


def load(file):
    if file.is_symlink():
        raise ValueError('cannot use a linked schedule or plan')
    doc = json.loads(file.read_text(encoding='utf-8'))
    if not isinstance(doc, dict):
        raise ValueError('expected an object')
    return doc


def load_plan(file):
    plan = load(file)
    progress = file.with_name('execution-state.json')
    plan['_execution'] = load(progress) if progress.exists() or progress.is_symlink() else {}
    return plan


def from_workspace(file, now):
    file = file.absolute()
    if file.name != 'publish-plan.json' or file.parent.name != '06-publish' or file.parents[2].name != 'projects':
        raise ValueError('expected a workspace projects/<project>/06-publish/publish-plan.json')
    projects = file.parents[2]
    config = projects.parent / 'production' / 'account-schedule.json'
    if file.parent.is_symlink() or file.parents[1].is_symlink() or projects.is_symlink() or config.parent.is_symlink():
        raise ValueError('linked directory, verify project binding')
    preferences = load(config) if config.exists() or config.is_symlink() else {'schema_version': 1, 'rules': []}
    if preferences.get('schema_version') != 1:
        raise ValueError('unsupported account schedule')
    history = []
    for other in projects.glob('*/06-publish/publish-plan.json'):
        if other == file:
            continue
        if other.parent.is_symlink() or other.parents[1].is_symlink():
            raise ValueError('linked history, verify project binding')
        doc = load_plan(other)
        if not doc.get('example_only'):
            history.append(doc)
    return suggest(load_plan(file), preferences['rules'], history, now)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('plan', type=Path)
    parser.add_argument('--lead-minutes', type=int, default=0, help='Time needed for upload and platform lead time')
    args = parser.parse_args()
    try:
        if args.lead_minutes < 0:
            raise ValueError('lead time must be nonnegative')
        response = from_workspace(args.plan, datetime.now(UTC) + timedelta(minutes=args.lead_minutes))
    except (OSError, ValueError, TypeError, AttributeError, KeyError, OverflowError, ZoneInfoNotFoundError) as exc:
        response = {'ok': False, 'scope': 'local_only', 'error': str(exc)}
    print(json.dumps(response, ensure_ascii=False))
    raise SystemExit(0 if response['ok'] else 1)
