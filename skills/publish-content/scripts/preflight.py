#!/usr/bin/env python3
"""Read-only check of the planned files and submission state. Cannot confer consent."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
from zoneinfo import ZoneInfo
from schedule_slots import load_plan, platform, publication, rows, stamp, text


def verified_file(entry, label, errors):
    file = Path(text(entry.get('path')))
    if not file.is_absolute() or not file.is_file() or not file.stat().st_size:
        errors.append(f'{label}: missing file')
        return None
    digest = text(entry.get('sha256')).lower()
    if not digest:
        errors.append(f'{label}: missing hash')
        return None
    with file.open('rb') as stream:
        hasher = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            hasher.update(chunk)
    if digest != hasher.hexdigest():
        errors.append(f'{label}: hash mismatch')
        return None
    return digest


def inspect(plan, now=None, selected=None):
    now = now or datetime.now(timezone.utc)
    errors, results, pending = [], [], []
    if plan.get('example_only'):
        errors.append('Example plan is not an executable release')
    seen = set()
    targets = {platform({'platform': key}) for key in selected} if selected else set()
    for row in rows(plan):
        name = platform(row)
        if name in seen:
            errors.append(f'{name}: duplicate platform row')
        seen.add(name)
        if targets and name not in targets:
            continue
        status, step = publication(row, plan)
        results.append({'platform': name, 'status': status, 'next_action': step})
        if step == 'verify_receipt_only':
            continue  # A missing archived file must never trigger re-upload.
        if step == 'wait_for_user_resume':
            errors.append(f'{name}: user took over, wait for explicit hand-back')
            continue
        if step == 'check_platform_first':
            errors.append(f'{name}: reconcile the existing upload or unknown status first')
            continue
        pending.append(row)
        if (plan.get('content_id') or row.get('content_id')) and row.get('content_id') != plan.get('content_id'):
            errors.append(f'{name}: content_id mismatch')
        for key in ('account_display_name', 'account_public_profile', 'title', 'caption', 'timezone', 'check_id'):
            if not text(row.get(key)) or row[key].strip() == '你的账号昵称':
                errors.append(f'{name}: missing {key}')
        auth = row.get('authorization')
        if not isinstance(auth, dict) or not text(auth.get('user_message')):
            errors.append(f'{name}: missing actual authorization evidence, check creator consent')
        planned = row.get('scheduled_at')
        recorded = row.get('publication', {}).get('scheduled_at')
        try:
            zone = text(row.get('timezone'))
            ZoneInfo(zone)
            if row.get('publish_mode') not in (None, 'scheduled', 'immediate'):
                raise ValueError('unknown publish mode')
            if row.get('publish_mode') == 'immediate':
                if planned or recorded:
                    raise ValueError('immediate mode conflicts with scheduled time')
            elif not planned:
                raise ValueError('explicit immediate mode or scheduled_at required')
            elif stamp(planned, zone) <= now:
                raise ValueError('scheduled time is past, do not publish immediately')
            elif recorded and stamp(recorded) != stamp(planned):
                raise ValueError('scheduled times disagree')
        except (ValueError, KeyError, TypeError) as error:
            errors.append(f'{name}: invalid schedule ({error})')
        if not isinstance(row.get('covers'), list) or not row['covers']:
            errors.append(f'{name}: missing covers')
    if targets - seen:
        errors.append('No matching plan for: ' + ', '.join(sorted(targets - seen)))
    if pending:
        video = plan.get('final_video') or {}
        verified_file(video, 'final video', errors)
        receipt = video.get('approval_receipt')
        if not receipt or (isinstance(receipt, str) and not receipt.strip()):
            errors.append('Final video approval receipt missing')
        approved = {}
        for cover in plan.get('approved_covers') or []:
            digest = verified_file(cover, 'approved cover', errors)
            if digest:
                ratio = text(cover.get('ratio'))
                if not ratio or digest in approved and approved[digest] != ratio:
                    errors.append('Approved cover ratio missing or conflicting')
                approved[digest] = ratio
        if not approved:
            errors.append('Approved cover list missing')
        for row in pending:
            name = platform(row)
            for field in ('final_video', 'video', 'video_path'):
                ref = row.get(field)
                if ref is None:
                    continue
                entry = ref if isinstance(ref, dict) else {'path': ref}
                expected = text(video.get('sha256')).lower()
                supplied = text(entry.get('sha256')).lower()
                if supplied and supplied != expected:
                    errors.append(f'{name}: planned video hash differs from approved video')
                if entry.get('path') != video.get('path'):
                    # A mirrored delivery path may point to a byte-for-byte copy of the approved file.
                    verified_file(dict(entry, sha256=expected), f'{name} video', errors)
            for cover in row.get('covers') or []:
                digest = verified_file(cover, f'{name} cover', errors)
                if digest not in approved or not cover.get('ratio') or approved[digest] != cover['ratio']:
                    errors.append(f'{name}: selected image or ratio does not match approved covers')
    return {'ok': not errors, 'scope': 'local_only_not_publication_authorization', 'platforms': results, 'errors': errors}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('plan', type=Path)
    parser.add_argument('--platform', action='append', help='Check only this platform (repeat for several)')
    args = parser.parse_args()
    try:
        result = inspect(load_plan(args.plan), selected=args.platform)
    except (OSError, ValueError, TypeError, AttributeError, KeyError, OverflowError) as exc:
        result = {'ok': False, 'errors': [str(exc)]}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    raise SystemExit(0 if result['ok'] else 1)
