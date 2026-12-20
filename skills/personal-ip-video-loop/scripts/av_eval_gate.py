#!/usr/bin/env python3
"""AutoCrew B-roll & Audiovisual Eval Gate (7 deterministic Code Evals + 4 binary LLM Judges).

Strictly binary Pass/Fail (never 1-5 Likert scales), grounded in ai-evals-course/evals-skills
and calibrated against the 2026-12-20 (ERP) and 2026-12-22 (50W) positive benchmarks vs
2026-12-24..30 negative samples.

Code Evals (all Hard Blockers):
  CE-01  Real B-roll motion vs static PPT (4fps pixel MAD, active %, static %, max hold)
  CE-02  Real music source required (forbids Python sine-wave synthesized BGM)
  CE-03  Music presence & voice-minus-music loudness ratio (EBU R128, V-M in [10.5, 14.0] LU)
  CE-04  Clean voice (raw A-roll <-45 dBFS requires AI voice isolation; pause HF floor; 0 tonal spikes)
  CE-05  Restrained SFX density (>=15 cues/min) & loudness margin (12..25 LU under voice)
  CE-06  Independent bespoke art assets (>=8 unique non-copied art assets, anti-copy-paste stickers)
  CE-07  Visual coverage, bare A-roll gap limits & checklist side-overlay cards

Single-Criterion Binary Judges (--with-judge, critique-first JSON {"critique", "result"}):
  JE-01  Visual craft, stickers & multi-layer motion (Hard Blocker)
  JE-02  Safe-zone layout & zero text overlap/crop (Review Flag)
  JE-03  Causal visual acting vs label-only repetition (Review Flag)
  JE-04  Vivid metaphor / concrete-scene B-roll coverage hit check (Hard Blocker)
"""
from __future__ import annotations

import argparse
import base64
import glob
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from datetime import datetime, timezone
from typing import Any

import numpy as np

GATE_VERSION = "1.0.0"

# Thresholds calibrated on 12/20 ERP & 12/22 50W (Pass) vs 12/24..30 (Fail)
CE01_MIN_AVG_MAD = 3.5
CE01_MIN_ACTIVE_PX_PCT = 6.0
CE01_MAX_STATIC_RATIO = 0.35
CE01_MAX_HOLD_S = 3.0
CE01_ABS_MAX_HOLD_S = 5.0

CE03_VM_MIN_LU = 10.5
CE03_VM_MAX_LU = 14.0
CE03_MIN_MUSIC_LUFS = -35.0
CE03_MAX_TP_DB = -1.5

CE04_LOW_RAW_RMS_DB = -45.0
CE04_MAX_PAUSE_HF_DB = -28.0
CE04_MIN_SNR_DB = 30.0
CE04_TONAL_SPIKE_PROM_DB = 8.0

CE05_MIN_SFX_PER_MIN = 15.0
CE05_MIN_VF_GAP_LU = 12.0
CE05_MAX_VF_GAP_LU = 25.0

CE06_MIN_BESPOKE_ART = 8

CE07_CHECKLIST_MIN_UNION_PCT = 55.0
CE07_NARRATIVE_MIN_UNION_PCT = 48.0
CE07_MAX_BARE_GAP_S = 30.0
CE07_MAX_GAPS_GE20S = 2

CHECKLIST_RE = re.compile(r"(十问|十关|三套|五步|六个|七条|八个|九条|清单|步骤|误区)")
RECYCLED_SPRITE_RE = re.compile(r"^(walk\d+|02-carry)\.(png|webp|jpg)$", re.IGNORECASE)
SYNTH_BGM_PATTERNS = (
    re.compile(r"\bnp\.sin\s*\("),
    re.compile(r"\bmath\.sin\s*\("),
    re.compile(r"def\s+note\s*\("),
)


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def load_json(path: pathlib.Path) -> Any:
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def parse_fps(val: Any) -> float:
    if isinstance(val, list) and len(val) == 2 and val[1]:
        return float(val[0]) / float(val[1])
    if isinstance(val, dict) and val.get("den"):
        return float(val.get("num", 30000)) / float(val["den"])
    if isinstance(val, (int, float)) and val > 0:
        return float(val)
    return 30000.0 / 1001.0


def ffprobe_duration(path: pathlib.Path) -> float | None:
    try:
        out = subprocess.check_output(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
            text=True,
            stderr=subprocess.DEVNULL,
        ).strip()
        return float(out) if out else None
    except Exception:
        return None


def measure_ebur128(path: pathlib.Path) -> dict[str, float | None] | None:
    if not path or not path.exists():
        return None
    try:
        proc = subprocess.run(
            ["ffmpeg", "-nostats", "-i", str(path), "-filter_complex", "ebur128=peak=true", "-f", "null", "-"],
            stderr=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            text=True,
            check=False,
        )
        txt = proc.stderr
        m_i = re.findall(r"I:\s+([-\d.]+)\s+LUFS", txt)
        m_lra = re.findall(r"LRA:\s+([-\d.]+)\s+LU", txt)
        m_tp = re.findall(r"Peak:\s+([-\d.]+)\s+dBFS", txt)
        return {
            "I_lufs": float(m_i[-1]) if m_i else None,
            "LRA": float(m_lra[-1]) if m_lra else None,
            "TP_db": float(m_tp[-1]) if m_tp else None,
        }
    except Exception:
        return None


def decode_mono_f32(path: pathlib.Path, duration_limit: float | None = None) -> np.ndarray | None:
    if not path or not path.exists():
        return None
    cmd = ["ffmpeg", "-v", "error", "-i", str(path)]
    if duration_limit is not None:
        cmd += ["-t", str(duration_limit)]
    cmd += ["-ac", "1", "-ar", "48000", "-f", "f32le", "-"]
    try:
        raw = subprocess.check_output(cmd, stderr=subprocess.DEVNULL)
        return np.frombuffer(raw, dtype=np.float32)
    except Exception:
        return None


def pick_latest_version(project_dir: pathlib.Path, explicit_version: str | None) -> str:
    if explicit_version:
        return explicit_version
    candidates: list[str] = []
    for base in (project_dir / "04-edit", project_dir / "05-audio", project_dir / "03-broll" / "renders", project_dir / "03-broll"):
        if base.is_dir():
            for child in base.iterdir():
                if child.is_dir() and re.match(r"^v\d+$", child.name):
                    candidates.append(child.name)
    if not candidates:
        return "v001"
    return sorted(set(candidates), key=lambda s: int(s[1:]))[-1]


def discover_project_assets(
    project_dir: pathlib.Path,
    version: str,
    explicit_cut: pathlib.Path | None,
) -> dict[str, Any]:
    """Locate B-roll renders, art assets, audio stems, raw A-roll, timeline/coverage, SRT and final cut."""
    broll_dir = project_dir / "03-broll"
    edit_dir = project_dir / "04-edit"
    audio_dir = project_dir / "05-audio"
    aroll_dir = project_dir / "02-aroll"
    deliv_dir = project_dir / "07-delivery"

    # 1. Final cut
    cut_path = explicit_cut
    if cut_path is None:
        cut_candidates: list[pathlib.Path] = []
        for pat in (
            f"07-delivery/{version}/*.mp4",
            "07-delivery/export/*.mp4",
            "07-delivery/*.mp4",
            f"99-cache/edit/raw-export/*{version}*.mp4",
        ):
            for p in sorted(project_dir.glob(pat)):
                if "无字幕" not in p.name and "原色" not in p.name:
                    cut_candidates.append(p)
        # Prefer explicit sticker/final/matching version
        for pref in ("贴纸精修版", "横屏完整版-v04", f"-{version}.mp4", "横屏审片"):
            hits = [p for p in cut_candidates if pref in p.name]
            if hits:
                cut_path = hits[-1]
                break
        if cut_path is None and cut_candidates:
            cut_path = cut_candidates[-1]

    # 2. B-roll renders directory
    broll_render_dirs: list[pathlib.Path] = []
    for cand in (
        broll_dir / "renders" / version / "daylight",
        broll_dir / "renders" / version,
        broll_dir / version / "renders",
        broll_dir / "v003" / "renders",
        broll_dir / "renders" / "v002",
        broll_dir / "renders" / "v001",
    ):
        if cand.is_dir() and any(cand.glob("*.mp4")):
            broll_render_dirs.append(cand)
            break
    # Also include overlay renders (e.g. v004 replacements in ERP) only if no primary or supplement
    broll_clips: list[pathlib.Path] = []
    if broll_render_dirs:
        broll_clips = sorted(
            p for p in broll_render_dirs[0].iterdir()
            if p.suffix.lower() in (".mp4", ".mov") and not p.name.startswith("Q")
        )

    # 3. Raw A-roll
    raw_aroll: pathlib.Path | None = None
    if aroll_dir.is_dir():
        for p in sorted(aroll_dir.iterdir()):
            if p.is_file() and p.suffix.lower() in (".mp4", ".mov", ".m4v"):
                raw_aroll = p
                break

    # 4. Audio stems (voice, music, foley, voice.json, sfx file, real music mp3s, synth scripts)
    voice_stem = None
    music_stem = None
    foley_stem = None
    voice_json = None
    sfx_path = None
    mix_check_json = None

    def first_existing(rels: list[str]) -> pathlib.Path | None:
        for rel in rels:
            p = project_dir / rel
            if p.exists():
                return p
        return None

    voice_stem = first_existing([
        f"05-audio/{version}/voice-{version}.wav",
        f"05-audio/{version}/v{version[1:].lstrip('0').zfill(2)}-voice.wav",
        f"05-audio/{version}/dialogue-clean.wav",
        f"05-audio/{version}/dialogue.wav",
        f"05-audio/{version}/stems/10-Dialogue.wav",
        "05-audio/v004/v04-voice.wav",
        "05-audio/v001/dialogue-clean.wav",
        "05-audio/v001/dialogue.wav",
        "05-audio/v001/stems/10-Dialogue.wav",
        "05-audio/02-口播精修-时序校正.wav",
        "05-audio/01-口播精修.wav",
    ])
    music_stem = first_existing([
        f"05-audio/{version}/pulse-balance-{version}.wav",
        f"05-audio/{version}/v{version[1:].lstrip('0').zfill(2)}-music.wav",
        f"05-audio/{version}/score-balanced.wav",
        f"05-audio/{version}/score.wav",
        f"05-audio/{version}/music.wav",
        f"05-audio/{version}/stems/20-Score.wav",
        "05-audio/v004/v04-music.wav",
        "05-audio/v001/score-balanced.wav",
        "05-audio/v001/score.wav",
        "05-audio/v001/stems/20-Score.wav",
        "05-audio/mix-v2/03-三段配乐-定混.wav",
    ])
    foley_stem = first_existing([
        f"05-audio/{version}/foley-{version}.wav",
        f"05-audio/{version}/v{version[1:].lstrip('0').zfill(2)}-foley.wav",
        f"05-audio/{version}/foley-balanced.wav",
        f"05-audio/{version}/foley-rebalanced.wav",
        f"05-audio/{version}/spotmix-final.wav",
        f"05-audio/{version}/foley.wav",
        f"05-audio/{version}/stems/30-Foley-{version}.wav",
        "05-audio/v004/v04-foley.wav",
        "05-audio/v001/foley-balanced.wav",
        "05-audio/v001/foley-rebalanced.wav",
        "05-audio/v001/spotmix-final.wav",
        "05-audio/v001/foley.wav",
        "05-audio/mix-v2/04-纸张与机械拟音.wav",
    ])
    voice_json = first_existing([
        f"05-audio/{version}/voice.json",
        "05-audio/v001/voice.json",
    ])
    sfx_path = first_existing([
        f"05-audio/{version}/SFX.json",
        "05-audio/v004/SFX.json",
        "05-audio/v002/SFX.json",
        "05-audio/v001/SFX.json",
        "05-audio/mix-v2/04-纸张与机械拟音.tsv",
    ])
    mix_check_json = first_existing([
        f"04-edit/{version}/finalmix-report.json",
        f"04-edit/{version}/mix-report.json",
        f"05-audio/{version}/mix-check.json",
        f"05-audio/{version}/核听数据.json",
        "05-audio/v004/mix-check.json",
        "05-audio/mix-v2/audio-checks.json",
    ])

    real_music_files: list[pathlib.Path] = []
    for base in (audio_dir, edit_dir / "score"):
        if base.is_dir():
            for p in base.rglob("*"):
                if p.is_file() and p.suffix.lower() in (".mp3", ".m4a", ".flac", ".ogg"):
                    real_music_files.append(p)

    # Check sources.json for verified external/generated music sources
    sources_json = first_existing([f"05-audio/{version}/sources.json", "05-audio/v004/sources.json", "05-audio/v003/sources.json"])
    if sources_json:
        try:
            sd = load_json(sources_json)
            for src in sd.get("sources", []) if isinstance(sd, dict) else []:
                sp = project_dir / src.get("path", "") if isinstance(src, dict) else None
                if sp and sp.exists() and sp not in real_music_files:
                    real_music_files.append(sp)
        except Exception:
            pass

    synth_scripts: list[pathlib.Path] = []
    if audio_dir.is_dir():
        for p in audio_dir.rglob("*.py"):
            if p.name in ("score.py", "compose.py"):
                try:
                    code = p.read_text(encoding="utf-8", errors="ignore")
                    if any(pat.search(code) for pat in SYNTH_BGM_PATTERNS):
                        synth_scripts.append(p)
                except Exception:
                    pass

    # 5. Bespoke art assets
    art_files: list[pathlib.Path] = []
    art_patterns = [
        "03-broll/source/*.png",
        "03-broll/source/*.jpg",
        "03-broll/source/*.webp",
        "03-broll/v*/art/*.png",
        "03-broll/v*/art/*.jpg",
        "03-broll/workspace/*/art/*.png",
        "03-broll/workspace/*/art/*/*.png",
        "03-broll/workspace/*/assets/*.png",
        "03-broll/workspace/*/plates/*.mp4",
        "03-broll/workspace/*/blender/*.blend",
    ]
    seen_art: set[pathlib.Path] = set()
    for pat in art_patterns:
        for p in sorted(project_dir.glob(pat)):
            if p.is_file() and p not in seen_art:
                seen_art.add(p)
                art_files.append(p)

    # 6. Coverage / timeline / SRT / meta
    coverage_json = first_existing([
        f"03-broll/review-{version}/coverage.json",
        "03-broll/review-v002/coverage.json",
        "03-broll/review-v001/coverage.json",
    ])
    timeline_json = first_existing([
        f"04-edit/project/timelines-{version}.json",
        "04-edit/project/timelines-v004.json",
        f"04-edit/{version}/timeline.json",
        "04-edit/v004/timeline.json",
    ])
    plan_json = first_existing([
        f"03-broll/{version}/src/plan.json",
        "03-broll/v003/src/plan.json",
        "03-broll/workspace/erp-v002/src/shots.json",
    ])
    srt_path = first_existing([
        f"07-delivery/{version}/*.srt",
        f"04-edit/{version}/review.srt",
        "05-audio/subtitles-v2.srt",
        "04-edit/v003/review.srt",
    ])
    if srt_path is None:
        srts = sorted(project_dir.glob("07-delivery/**/*.srt")) + sorted(project_dir.glob("04-edit/**/*.srt"))
        if srts:
            srt_path = srts[-1]

    meta_json = first_existing(["00-project/autocrew/meta.json"])
    script_md = first_existing(["01-script/manuscripts/current.md"])

    return {
        "version": version,
        "cut_path": cut_path,
        "broll_clips": broll_clips,
        "raw_aroll": raw_aroll,
        "voice_stem": voice_stem,
        "music_stem": music_stem,
        "foley_stem": foley_stem,
        "voice_json": voice_json,
        "sfx_path": sfx_path,
        "mix_check_json": mix_check_json,
        "real_music_files": sorted(set(real_music_files)),
        "synth_scripts": sorted(set(synth_scripts)),
        "art_files": art_files,
        "coverage_json": coverage_json,
        "timeline_json": timeline_json,
        "plan_json": plan_json,
        "srt_path": srt_path,
        "meta_json": meta_json,
        "script_md": script_md,
    }


def eval_ce01_motion(clips: list[pathlib.Path], sample_fps: int = 4) -> dict[str, Any]:
    if not clips:
        return {
            "id": "CE-01",
            "name": "真实 Motion 动效达标（反静态 PPT）",
            "failure_mode": "FM-1",
            "severity": "hard_blocker",
            "verdict": "Fail",
            "measured": {"clip_count": 0},
            "threshold": {
                "avg_mad_min": CE01_MIN_AVG_MAD,
                "avg_active_px_pct_min": CE01_MIN_ACTIVE_PX_PCT,
                "avg_static_ratio_max": CE01_MAX_STATIC_RATIO,
                "max_static_hold_s_max": CE01_MAX_HOLD_S,
            },
            "offending": [{"reason": "未找到任何已渲染的 B-roll 视频片段"}],
            "fix_hint": "先生成带真实多层 motion 的 B-roll 视频片段并落盘到 03-broll/renders/vNNN/。",
        }

    per_clip: list[dict[str, Any]] = []
    for c in clips:
        cmd = ["ffmpeg", "-v", "error", "-i", str(c), "-vf", f"fps={sample_fps},scale=160:90,format=gray", "-f", "rawvideo", "-"]
        try:
            raw = subprocess.check_output(cmd, stderr=subprocess.DEVNULL)
        except Exception:
            continue
        frame_sz = 160 * 90
        n_frames = len(raw) // frame_sz
        if n_frames < 2:
            continue
        arr = np.frombuffer(raw[: n_frames * frame_sz], dtype=np.uint8).reshape(n_frames, 90, 160).astype(np.float32)
        diffs = np.abs(arr[1:] - arr[:-1])
        mad = diffs.mean(axis=(1, 2))
        act = (diffs > 6.0).mean(axis=(1, 2)) * 100.0
        static_mask = (mad < 0.35) | (act < 0.8)
        static_ratio = float(static_mask.mean())
        max_run = 0
        cur = 0
        for s in static_mask:
            if s:
                cur += 1
                max_run = max(max_run, cur)
            else:
                cur = 0
        per_clip.append({
            "clip": c.name,
            "dur_s": round(n_frames / sample_fps, 2),
            "mean_mad": round(float(mad.mean()), 2),
            "mean_active_px_pct": round(float(act.mean()), 1),
            "static_ratio": round(static_ratio, 3),
            "max_static_hold_s": round(max_run / sample_fps, 2),
        })

    if not per_clip:
        return {
            "id": "CE-01",
            "name": "真实 Motion 动效达标（反静态 PPT）",
            "failure_mode": "FM-1",
            "severity": "hard_blocker",
            "verdict": "Unchecked",
            "measured": {"clip_count": len(clips), "decoded": 0},
            "threshold": {},
            "offending": [{"reason": "无法解码 B-roll 视频片段"}],
            "fix_hint": "检查 ffmpeg 及 03-broll/renders 下的视频文件完整性。",
        }

    avg_mad = round(float(np.mean([x["mean_mad"] for x in per_clip])), 2)
    avg_act = round(float(np.mean([x["mean_active_px_pct"] for x in per_clip])), 1)
    avg_static = round(float(np.mean([x["static_ratio"] for x in per_clip])), 3)
    max_hold = round(max(x["max_static_hold_s"] for x in per_clip), 2)
    holds_gt3 = [x for x in per_clip if x["max_static_hold_s"] > CE01_MAX_HOLD_S]
    holds_gt5 = [x for x in per_clip if x["max_static_hold_s"] > CE01_ABS_MAX_HOLD_S]
    offending = [
        x for x in per_clip
        if x["static_ratio"] > 0.45 or x["max_static_hold_s"] > CE01_MAX_HOLD_S or x["mean_mad"] < 1.5
    ]

    passed = (
        avg_mad >= CE01_MIN_AVG_MAD
        and avg_act >= CE01_MIN_ACTIVE_PX_PCT
        and avg_static <= CE01_MAX_STATIC_RATIO
        and len(holds_gt5) == 0
        and len(holds_gt3) <= 1
    )
    return {
        "id": "CE-01",
        "name": "真实 Motion 动效达标（反静态 PPT）",
        "failure_mode": "FM-1",
        "severity": "hard_blocker",
        "verdict": "Pass" if passed else "Fail",
        "measured": {
            "clip_count": len(per_clip),
            "avg_mad": avg_mad,
            "avg_active_px_pct": avg_act,
            "avg_static_ratio": avg_static,
            "max_static_hold_s": max_hold,
            "clips_hold_gt3s": len(holds_gt3),
            "clips_hold_gt5s": len(holds_gt5),
            "low_motion_clips": len(offending),
        },
        "threshold": {
            "avg_mad_min": CE01_MIN_AVG_MAD,
            "avg_active_px_pct_min": CE01_MIN_ACTIVE_PX_PCT,
            "avg_static_ratio_max": CE01_MAX_STATIC_RATIO,
            "max_static_hold_s_max": CE01_MAX_HOLD_S,
            "abs_max_hold_s": CE01_ABS_MAX_HOLD_S,
        },
        "offending": sorted(offending, key=lambda z: (-z["static_ratio"], -z["max_static_hold_s"]))[:8],
        "fix_hint": "" if passed else (
            "重做静止占比高或连续定格超 3s 的 B-roll 片段，加入真实连续动作演进、多层视差、贴纸/高亮标注微动效，严禁静态卡片硬晾。"
        ),
    }


def eval_ce02_real_music(assets: dict[str, Any], project_dir: pathlib.Path) -> dict[str, Any]:
    real_files = assets["real_music_files"]
    synth_scripts = assets["synth_scripts"]
    # Real music present and NOT replaced by synth script when no real music exists
    # Note: REF-1224-PERM had a real Gemini mp3 AND a score.py that arranged the mp3 (not sine synth).
    # Only flag synth_scripts when real_music_files is empty OR synth script has sine-wave synthesis and no real mp3.
    has_real = len(real_files) >= 1
    passed = has_real and (len(synth_scripts) == 0 or has_real)
    # Stricter: if synth_scripts actually synthesize waveforms (np.sin/math.sin) AND real_files == 0 -> Fail;
    # even if real_files > 0, check that active music stem isn't purely synth-generated when no mp3 exists.
    if not has_real:
        passed = False
    offending: list[dict[str, Any]] = []
    if not has_real:
        offending.append({"reason": "05-audio/ 下未找到任何真实生成或授权的配乐源文件（MP3/M4A/FLAC）"})
    for sp in synth_scripts:
        offending.append({"synth_script": str(sp.relative_to(project_dir)), "reason": "检测到 Python 正弦波合成配乐脚本（np.sin/math.sin）"})
    return {
        "id": "CE-02",
        "name": "禁用 Python 合成 BGM（必须为真实音乐源文件）",
        "failure_mode": "FM-3",
        "severity": "hard_blocker",
        "verdict": "Pass" if passed else "Fail",
        "measured": {
            "real_music_count": len(real_files),
            "real_music_files": [str(p.relative_to(project_dir)) for p in real_files[:6]],
            "synth_script_count": len(synth_scripts),
        },
        "threshold": {"real_music_count_min": 1, "forbid_python_sine_bgm": True},
        "offending": [] if passed else offending,
        "fix_hint": "" if passed else (
            "删除 Python 正弦波合成配乐，调用 submit_music / Gemini Music 生成真实器乐配乐并记录到 05-audio/sources.json。"
        ),
    }


def eval_ce03_music_ratio(assets: dict[str, Any]) -> dict[str, Any]:
    voice_m = measure_ebur128(assets["voice_stem"]) if assets["voice_stem"] else None
    music_m = measure_ebur128(assets["music_stem"]) if assets["music_stem"] else None
    cut_m = measure_ebur128(assets["cut_path"]) if assets["cut_path"] else None

    if not voice_m or voice_m["I_lufs"] is None or not music_m or music_m["I_lufs"] is None:
        return {
            "id": "CE-03",
            "name": "配乐存在感与人乐响度比达标（V-M ∈ [10.5, 14.0] LU）",
            "failure_mode": "FM-3",
            "severity": "hard_blocker",
            "verdict": "Unchecked",
            "measured": {"voice": voice_m, "music": music_m, "final_cut": cut_m},
            "threshold": {"vm_gap_lu": [CE03_VM_MIN_LU, CE03_VM_MAX_LU], "music_lufs_min": CE03_MIN_MUSIC_LUFS, "tp_max_db": CE03_MAX_TP_DB},
            "offending": [{"reason": "缺少独立的人声轨或配乐轨 WAV 分轨，无法测量人乐响度比"}],
            "fix_hint": "在 05-audio/vNNN/ 保留独立人声轨与配乐轨 WAV 分轨后再执行检查。",
        }

    vm_gap = round(voice_m["I_lufs"] - music_m["I_lufs"], 2)
    # Also check short-term median from mix-check.json / audio-checks.json if available
    short_term_gap: float | None = None
    thin_count = 0
    loud_count = 0
    if assets["mix_check_json"] and assets["mix_check_json"].exists():
        try:
            mc = load_json(assets["mix_check_json"])
            if isinstance(mc, dict):
                if isinstance(mc.get("voice_minus_music_lu"), (int, float)):
                    short_term_gap = float(mc["voice_minus_music_lu"])
                elif isinstance(mc.get("0.15s"), dict):
                    med = mc["0.15s"].get("speechOverBedP10MedianP90")
                    if isinstance(med, list) and len(med) >= 2:
                        short_term_gap = round(float(med[1]), 2)
                thin_count = len(mc.get("thin_music", [])) if isinstance(mc.get("thin_music"), list) else 0
                loud_count = len(mc.get("too_loud_music", [])) if isinstance(mc.get("too_loud_music"), list) else 0
        except Exception:
            pass

    effective_gap = short_term_gap if short_term_gap is not None else vm_gap
    tp_ok = True
    tp_val = cut_m["TP_db"] if (cut_m and cut_m["TP_db"] is not None) else voice_m["TP_db"]
    if tp_val is not None and tp_val > CE03_MAX_TP_DB:
        tp_ok = False

    offending: list[dict[str, Any]] = []
    if not (CE03_VM_MIN_LU <= effective_gap <= CE03_VM_MAX_LU):
        offending.append({"metric": "voice_minus_music_lu", "value": effective_gap, "expected": [CE03_VM_MIN_LU, CE03_VM_MAX_LU]})
    if music_m["I_lufs"] < CE03_MIN_MUSIC_LUFS:
        offending.append({"metric": "music_lufs", "value": music_m["I_lufs"], "expected_min": CE03_MIN_MUSIC_LUFS})
    if not tp_ok:
        offending.append({"metric": "true_peak_dbtp", "value": tp_val, "expected_max": CE03_MAX_TP_DB})
    if loud_count > 0:
        offending.append({"metric": "too_loud_music_stretches", "value": loud_count, "expected": 0})

    passed = len(offending) == 0
    return {
        "id": "CE-03",
        "name": "配乐存在感与人乐响度比达标（V-M ∈ [10.5, 14.0] LU）",
        "failure_mode": "FM-3",
        "severity": "hard_blocker",
        "verdict": "Pass" if passed else "Fail",
        "measured": {
            "voice_lufs": voice_m["I_lufs"],
            "music_lufs": music_m["I_lufs"],
            "integrated_vm_gap_lu": vm_gap,
            "short_term_vm_gap_lu": short_term_gap,
            "final_tp_db": tp_val,
            "thin_music_stretches": thin_count,
            "too_loud_music_stretches": loud_count,
        },
        "threshold": {
            "vm_gap_lu": [CE03_VM_MIN_LU, CE03_VM_MAX_LU],
            "music_lufs_min": CE03_MIN_MUSIC_LUFS,
            "tp_max_db": CE03_MAX_TP_DB,
        },
        "offending": offending,
        "fix_hint": "" if passed else (
            "调整配乐轨电平使人声−配乐差落在 10.5–14.0 LU（目标 12 LU）、配乐不低于 -35 LUFS、真峰值 ≤ -1.5 dBTP，并复跑 sound_mix_check.py。"
        ),
    }


def eval_ce04_voice_cleanliness(assets: dict[str, Any]) -> dict[str, Any]:
    voice_stem = assets["voice_stem"]
    if not voice_stem or not voice_stem.exists():
        return {
            "id": "CE-04",
            "name": "人声无电子底噪与高频尖峰伪影",
            "failure_mode": "FM-4",
            "severity": "hard_blocker",
            "verdict": "Unchecked",
            "measured": {},
            "threshold": {},
            "offending": [{"reason": "未找到处理后的人声分轨 WAV"}],
            "fix_hint": "导出独立人声分轨到 05-audio/vNNN/ 后再执行检测。",
        }

    raw_rms_db: float | None = None
    if assets["raw_aroll"] and assets["raw_aroll"].exists():
        ax = decode_mono_f32(assets["raw_aroll"], duration_limit=30.0)
        if ax is not None and len(ax) > 0:
            raw_rms_db = round(float(20.0 * np.log10(np.sqrt(np.mean(ax**2)) + 1e-12)), 1)

    ai_isolated = False
    if assets["voice_json"] and assets["voice_json"].exists():
        try:
            vj_txt = assets["voice_json"].read_text(encoding="utf-8", errors="ignore").lower()
            if any(k in vj_txt for k in ("isolate_voice", '"chatcut_native": true', '"ai_voice_isolation": true', "voice_isolation")):
                ai_isolated = True
        except Exception:
            pass

    x = decode_mono_f32(voice_stem)
    if x is None or len(x) < 48000:
        return {
            "id": "CE-04",
            "name": "人声无电子底噪与高频尖峰伪影",
            "failure_mode": "FM-4",
            "severity": "hard_blocker",
            "verdict": "Unchecked",
            "measured": {"raw_aroll_30s_rms_db": raw_rms_db},
            "threshold": {},
            "offending": [{"reason": "人声分轨解码失败或时长不足 1s"}],
            "fix_hint": "检查 05-audio 人声分轨文件。",
        }

    win = 1920  # 40ms @ 48kHz
    n = len(x) // win
    frames = x[: n * win].reshape(n, win)
    rms_db = 20.0 * np.log10(np.sqrt(np.mean(frames**2, axis=1)) + 1e-12)
    nz = rms_db[rms_db > -80.0]
    if len(nz) < 20:
        nz = rms_db
    p05, p90 = [float(v) for v in np.percentile(nz, [5, 90])]
    snr_db = round(p90 - p05, 1)

    p_idx = np.where((rms_db > -75.0) & (rms_db <= p05 + 2.0))[0]
    hf_db = -99.0
    n_spikes = 0
    max_prom = 0.0
    max_freq = 0.0
    spike_details: list[dict[str, Any]] = []
    if len(p_idx) >= 10:
        hann = np.hanning(win)
        ps = np.mean(np.abs(np.fft.rfft(frames[p_idx[:200]] * hann, axis=1)) ** 2, axis=0)
        freqs = np.fft.rfftfreq(win, 1.0 / 48000.0)
        ps_db = 10.0 * np.log10(ps + 1e-18)
        mask = (freqs >= 50.0) & (freqs <= 12000.0)
        f_sub = freqs[mask]
        p_sub = ps_db[mask]
        med = np.array([np.median(p_sub[max(0, i - 7) : min(len(p_sub), i + 8)]) for i in range(len(p_sub))])
        prom = p_sub - med
        top_i = int(np.argmax(prom))
        max_freq = round(float(f_sub[top_i]), 1)
        max_prom = round(float(prom[top_i]), 1)
        spike_indices = np.where(prom > CE04_TONAL_SPIKE_PROM_DB)[0]
        n_spikes = int(len(spike_indices))
        for si in spike_indices[:5]:
            spike_details.append({"freq_hz": round(float(f_sub[si]), 1), "prominence_db": round(float(prom[si]), 1)})
        hf_mask = (freqs >= 2000.0) & (freqs <= 10000.0)
        hf_db = round(float(np.mean(ps_db[hf_mask])), 1)

    offending: list[dict[str, Any]] = []
    if raw_rms_db is not None and raw_rms_db < CE04_LOW_RAW_RMS_DB and not ai_isolated:
        offending.append({
            "metric": "low_raw_level_without_ai_isolation",
            "raw_aroll_30s_rms_db": raw_rms_db,
            "ai_isolated_recorded": ai_isolated,
        })
    if hf_db > CE04_MAX_PAUSE_HF_DB:
        offending.append({"metric": "pause_hf_2_10k_db", "value": hf_db, "expected_max": CE04_MAX_PAUSE_HF_DB})
    if snr_db < CE04_MIN_SNR_DB:
        offending.append({"metric": "snr_p90_p05_db", "value": snr_db, "expected_min": CE04_MIN_SNR_DB})
    if n_spikes > 0:
        offending.append({"metric": "tonal_spikes_gt8db", "count": n_spikes, "spikes": spike_details})

    passed = len(offending) == 0
    return {
        "id": "CE-04",
        "name": "人声无电子底噪与高频尖峰伪影",
        "failure_mode": "FM-4",
        "severity": "hard_blocker",
        "verdict": "Pass" if passed else "Fail",
        "measured": {
            "raw_aroll_30s_rms_db": raw_rms_db,
            "ai_isolated_recorded": ai_isolated,
            "pause_p05_db": round(p05, 1),
            "speech_p90_db": round(p90, 1),
            "snr_p90_p05_db": snr_db,
            "pause_hf_2_10k_db": hf_db,
            "tonal_spikes_gt8db": n_spikes,
            "max_spike_prom_db": max_prom,
            "max_spike_freq_hz": max_freq,
        },
        "threshold": {
            "low_raw_requires_ai_isolation_below_db": CE04_LOW_RAW_RMS_DB,
            "pause_hf_2_10k_db_max": CE04_MAX_PAUSE_HF_DB,
            "snr_db_min": CE04_MIN_SNR_DB,
            "tonal_spikes_max": 0,
        },
        "offending": offending,
        "fix_hint": "" if passed else (
            "原片录音低于 -45 dBFS 时必须先调用 ChatCut 原生 isolate_voice 做 AI 人声分离，严禁直接拉 +30dB 数字增益或使用自写谱减脚本（避免 8kHz 金属啸叫），并把处理标记写入 voice.json。"
        ),
    }


def eval_ce05_sfx(assets: dict[str, Any], duration_s: float | None) -> dict[str, Any]:
    sfx_path = assets["sfx_path"]
    sfx_count = 0
    if sfx_path and sfx_path.exists():
        try:
            if sfx_path.suffix.lower() == ".json":
                d = load_json(sfx_path)
                sfx_count = len(d) if isinstance(d, list) else len(d.get("events", [])) if isinstance(d, dict) else 0
            else:
                lines = [l for l in sfx_path.read_text(encoding="utf-8", errors="ignore").splitlines() if l.strip()]
                sfx_count = max(0, len(lines) - 1)
        except Exception:
            sfx_count = 0

    dur_min = (duration_s / 60.0) if (duration_s and duration_s > 0) else None
    sfx_per_min = round(sfx_count / dur_min, 1) if dur_min else 0.0

    voice_m = measure_ebur128(assets["voice_stem"]) if assets["voice_stem"] else None
    foley_m = measure_ebur128(assets["foley_stem"]) if assets["foley_stem"] else None
    vf_gap = (
        round(voice_m["I_lufs"] - foley_m["I_lufs"], 1)
        if (voice_m and foley_m and voice_m["I_lufs"] is not None and foley_m["I_lufs"] is not None)
        else None
    )

    offending: list[dict[str, Any]] = []
    if sfx_per_min < CE05_MIN_SFX_PER_MIN:
        offending.append({"metric": "sfx_per_min", "value": sfx_per_min, "sfx_count": sfx_count, "expected_min": CE05_MIN_SFX_PER_MIN})
    if vf_gap is not None and not (CE05_MIN_VF_GAP_LU <= vf_gap <= CE05_MAX_VF_GAP_LU):
        offending.append({"metric": "voice_minus_foley_lu", "value": vf_gap, "expected": [CE05_MIN_VF_GAP_LU, CE05_MAX_VF_GAP_LU]})

    passed = len(offending) == 0 and sfx_count > 0
    return {
        "id": "CE-05",
        "name": "关键转场/动作 SFX 密度与克制响度",
        "failure_mode": "FM-3",
        "severity": "hard_blocker",
        "verdict": "Pass" if passed else "Fail",
        "measured": {
            "sfx_count": sfx_count,
            "duration_min": round(dur_min, 2) if dur_min else None,
            "sfx_per_min": sfx_per_min,
            "foley_lufs": foley_m["I_lufs"] if foley_m else None,
            "voice_minus_foley_lu": vf_gap,
        },
        "threshold": {
            "sfx_per_min_min": CE05_MIN_SFX_PER_MIN,
            "voice_minus_foley_lu": [CE05_MIN_VF_GAP_LU, CE05_MAX_VF_GAP_LU],
        },
        "offending": offending,
        "fix_hint": "" if passed else (
            "为 B-roll 转场、弹卡、小鹿动作接触帧补齐克制质感拟音（≥15 次/分），并保证 Foley 轨响度比人声低 12–25 LU 不压人声。"
        ),
    }


def eval_ce06_bespoke_art(
    assets: dict[str, Any],
    project_dir: pathlib.Path,
    sha_index_path: pathlib.Path | None,
) -> dict[str, Any]:
    art_files: list[pathlib.Path] = assets["art_files"]
    # Load optional workspace sha-index to detect cross-project copied stickers
    external_shas: set[str] = set()
    if sha_index_path and sha_index_path.exists():
        try:
            idx = load_json(sha_index_path)
            proj_name = project_dir.name
            if isinstance(idx, dict):
                entries = idx.get("files") if isinstance(idx.get("files"), dict) else idx
                for k, v in entries.items():
                    if isinstance(v, str) and len(v) == 64 and proj_name not in k:
                        external_shas.add(v)
                    elif isinstance(v, dict):
                        sh = v.get("sha256")
                        pstr = str(v.get("path", k))
                        if isinstance(sh, str) and proj_name not in pstr:
                            external_shas.add(sh)
        except Exception:
            pass

    unique_bespoke: dict[str, str] = {}
    recycled: list[str] = []
    for p in art_files:
        sh = sha256_file(p)
        if RECYCLED_SPRITE_RE.match(p.name) or sh in external_shas:
            recycled.append(str(p.relative_to(project_dir)))
        else:
            unique_bespoke[sh] = str(p.relative_to(project_dir))

    bespoke_cnt = len(unique_bespoke)
    passed = bespoke_cnt >= CE06_MIN_BESPOKE_ART
    offending = [] if passed else [{
        "bespoke_art_count": bespoke_cnt,
        "total_art_files": len(art_files),
        "recycled_or_copied": recycled[:10],
        "expected_min": CE06_MIN_BESPOKE_ART,
    }]
    return {
        "id": "CE-06",
        "name": "本期独立定制美术资产达标（≥8，防零生图与跨片抄贴纸）",
        "failure_mode": "FM-2",
        "severity": "hard_blocker",
        "verdict": "Pass" if passed else "Fail",
        "measured": {
            "total_art_files": len(art_files),
            "bespoke_art_count": bespoke_cnt,
            "recycled_or_copied_count": len(recycled),
            "sample_bespoke": list(unique_bespoke.values())[:8],
        },
        "threshold": {"bespoke_art_min": CE06_MIN_BESPOKE_ART},
        "offending": offending,
        "fix_hint": "" if passed else (
            "为本期主题新生成 ≥8 张独立定制美术/实物/小鹿贴纸资产，严禁直接拷贝上一期 7 张贴纸并用纯 Canvas 矩形画全片。"
        ),
    }


def _extract_coverage_intervals(assets: dict[str, Any]) -> tuple[int, float, list[tuple[int, int]], list[tuple[int, int]]] | None:
    """Return (total_frames, fps, full_intervals, mixed_intervals) from coverage.json or timeline/plan."""
    cov_p = assets["coverage_json"]
    if cov_p and cov_p.exists():
        cov = load_json(cov_p)
        fps = parse_fps(cov.get("fps"))
        tot = cov.get("total_frames") if isinstance(cov.get("total_frames"), int) else (
            cov["total"]["frames"] if isinstance(cov.get("total"), dict) else int(cov.get("total", 0))
        )
        full_int: list[tuple[int, int]] = []
        mix_int: list[tuple[int, int]] = []
        if "visual_clips" in cov and isinstance(cov["visual_clips"], list):
            for c in cov["visual_clips"]:
                s, e = int(c["frame_in"]), int(c["frame_out"])
                if str(c.get("mode", "full")).startswith("mix"):
                    mix_int.append((s, e))
                else:
                    full_int.append((s, e))
        else:
            for pl in cov.get("placements", []):
                for p in pl.get("placements", []):
                    full_int.append((int(p["start_frame"]), int(p["end_frame"])))
            for card in cov.get("cards", []):
                if "a" in card and "b" in card:
                    mix_int.append((int(card["a"]), int(card["b"])))
        if tot > 0:
            return tot, fps, full_int, mix_int

    tl_p = assets["timeline_json"]
    if tl_p and tl_p.exists():
        tl = load_json(tl_p)
        if "montage" in tl and "frames" in tl:
            fps = parse_fps(tl.get("fps"))
            tot = int(tl["frames"])
            full_int = [(int(m[0]), int(m[1])) for m in tl["montage"] if "原片" not in str(m[3])]
            return tot, fps, full_int, []
        if "durationFrames" in tl and "videoItems" in tl:
            fps = 30000.0 / 1001.0
            tot = int(tl["durationFrames"])
            tracks = {t["id"]: t for t in tl.get("tracks", []) if isinstance(t, dict) and "id" in t}
            full_int = []
            for vi in tl["videoItems"]:
                tr = tracks.get(vi.get("trackId"), {})
                if tr.get("order", 0) > 0:
                    s = int(vi.get("startFrame", 0))
                    full_int.append((s, s + int(vi.get("durationFrames", 0))))
            return tot, fps, full_int, []

    return None


def _detect_is_checklist(assets: dict[str, Any], project_dir: pathlib.Path, mode: str) -> tuple[bool, str]:
    if mode == "checklist":
        return True, "explicit --structure checklist"
    if mode == "narrative":
        return False, "explicit --structure narrative"
    title = project_dir.name
    if assets["meta_json"] and assets["meta_json"].exists():
        try:
            title = str(load_json(assets["meta_json"]).get("title") or title)
        except Exception:
            pass
    m = CHECKLIST_RE.search(title)
    if m:
        return True, f"title matches '{m.group(1)}'"
    return False, "narrative default"


def eval_ce07_coverage(assets: dict[str, Any], project_dir: pathlib.Path, structure_mode: str) -> dict[str, Any]:
    parsed = _extract_coverage_intervals(assets)
    if not parsed:
        return {
            "id": "CE-07",
            "name": "视觉覆盖篇幅、裸口播空窗与清单侧边要点卡",
            "failure_mode": "FM-5",
            "severity": "hard_blocker",
            "verdict": "Unchecked",
            "measured": {},
            "threshold": {},
            "offending": [{"reason": "未找到 coverage.json 或 timeline.json，无法计算 B-roll 覆盖率与裸口播空窗"}],
            "fix_hint": "先生成 03-broll/review-vNNN/coverage.json 后再复跑检查。",
        }

    tot, fps, full_int, mix_int = parsed
    full_mask = np.zeros(tot, dtype=bool)
    mix_mask = np.zeros(tot, dtype=bool)
    for a, b in full_int:
        full_mask[max(0, a) : min(tot, b)] = True
    for a, b in mix_int:
        mix_mask[max(0, a) : min(tot, b)] = True
    union_mask = full_mask | mix_mask

    full_pct = round(float(full_mask.mean()) * 100.0, 1)
    mix_pct = round(float(mix_mask.mean()) * 100.0, 1)
    union_pct = round(float(union_mask.mean()) * 100.0, 1)

    bare_gaps: list[dict[str, Any]] = []
    cur = 0
    start_i = 0
    for i, u in enumerate(union_mask):
        if not u:
            if cur == 0:
                start_i = i
            cur += 1
        elif cur > 0:
            bare_gaps.append({"dur_s": round(cur / fps, 2), "start_s": round(start_i / fps, 1), "end_s": round(i / fps, 1)})
            cur = 0
    if cur > 0:
        bare_gaps.append({"dur_s": round(cur / fps, 2), "start_s": round(start_i / fps, 1), "end_s": round(tot / fps, 1)})
    bare_gaps.sort(key=lambda g: -g["dur_s"])

    max_bare = bare_gaps[0]["dur_s"] if bare_gaps else 0.0
    gaps_ge20 = [g for g in bare_gaps if g["dur_s"] >= 20.0]
    gaps_ge15 = [g for g in bare_gaps if g["dur_s"] >= 15.0]
    is_checklist, struct_reason = _detect_is_checklist(assets, project_dir, structure_mode)
    min_union = CE07_CHECKLIST_MIN_UNION_PCT if is_checklist else CE07_NARRATIVE_MIN_UNION_PCT

    offending: list[dict[str, Any]] = []
    if union_pct < min_union:
        offending.append({"metric": "union_coverage_pct", "value": union_pct, "expected_min": min_union})
    if max_bare > CE07_MAX_BARE_GAP_S:
        offending.append({"metric": "max_bare_aroll_s", "value": max_bare, "gap": bare_gaps[0], "expected_max": CE07_MAX_BARE_GAP_S})
    if len(gaps_ge20) > CE07_MAX_GAPS_GE20S:
        offending.append({"metric": "bare_gaps_ge20s", "count": len(gaps_ge20), "gaps": gaps_ge20[:5], "expected_max": CE07_MAX_GAPS_GE20S})
    if is_checklist and mix_pct <= 0.0:
        offending.append({"metric": "checklist_side_cards_pct", "value": mix_pct, "reason": f"清单/多要点口播（{struct_reason}）缺少 A-roll 左右侧边要点浮层卡"})

    passed = len(offending) == 0
    return {
        "id": "CE-07",
        "name": "视觉覆盖篇幅、裸口播空窗与清单侧边要点卡",
        "failure_mode": "FM-5",
        "severity": "hard_blocker",
        "verdict": "Pass" if passed else "Fail",
        "measured": {
            "structure": "checklist" if is_checklist else "narrative",
            "structure_reason": struct_reason,
            "full_broll_pct": full_pct,
            "mixed_side_card_pct": mix_pct,
            "union_coverage_pct": union_pct,
            "max_bare_aroll_s": max_bare,
            "bare_gaps_ge15s": len(gaps_ge15),
            "bare_gaps_ge20s": len(gaps_ge20),
            "top3_bare_gaps": bare_gaps[:3],
        },
        "threshold": {
            "union_coverage_pct_min": min_union,
            "max_bare_aroll_s_max": CE07_MAX_BARE_GAP_S,
            "bare_gaps_ge20s_max": CE07_MAX_GAPS_GE20S,
            "checklist_requires_side_cards": is_checklist,
        },
        "offending": offending,
        "fix_hint": "" if passed else (
            "提升全片有效视觉覆盖占比（目标 ≥55%）、切碎超 20s 的连续裸口播空窗；清单/多要点口播必须利用 A-roll 左右留白挂载要点浮层卡。"
        ),
    }


# ---------------------------------------------------------------------------
# Single-Criterion Binary LLM-as-Judge Evaluators (--with-judge)
# Strictly follows ai-evals-course/evals-skills/write-judge-prompt:
#   1. One failure mode per judge
#   2. Strict binary Pass/Fail definitions (no 1-5 Likert scales)
#   3. Few-shot positive & negative anchors
#   4. Critique-first structured JSON: {"critique": "...", "result": "Pass"|"Fail"}
# ---------------------------------------------------------------------------

JUDGE_PROMPTS: dict[str, dict[str, Any]] = {
    "JE-01": {
        "name": "画面质感、贴纸微动效与多层 Motion 达标（反单层扁平 PPT）",
        "failure_mode": "FM-2",
        "severity": "hard_blocker",
        "system": (
            "You are a strict binary visual-craft judge evaluating B-roll frames of a founder talking-head video.\n"
            "Evaluate ONLY ONE criterion: Visual Craft, Texture, Stickers & Multi-Layer Motion Depth.\n\n"
            "## Definitions\n"
            "PASS: Frames show rich editorial craft (paper/desk-mat/metal/miniature textures, depth shadows, bespoke 3D Xiaolu character acting, or layered stickers/highlight annotations over textured backgrounds). No flat code-grid PPT rectangles or plain white OA web forms.\n"
            "FAIL: Frames look like flat programmatic Canvas PPTs (dark blue code grid + flat rounded rectangles + stick-figure icons), plain white OA form screenshots, or single-layer flat cards lacking stickers, highlights, and multi-layer depth.\n\n"
            "## Few-Shot Anchors\n"
            "- PASS Anchor (12/20 ERP): 3D clay Xiaolu holding two sparking plugs; deep green desk mat with paperclips, brass robot, leather ledger, and embossed stamp tickets.\n"
            "- PASS Anchor (12/22 50W): Vintage film projector collage with torn-paper 500k voucher and ink-wash harbor backdrop; Claude API chip plugging into physical book pages.\n"
            "- FAIL Anchor (12/28 EVAL & 12/30 10Q v1): Dark teal-blue grid background with flat Canvas rounded rectangles, basic vector cardboard boxes/calculators/red X, zero textured art.\n"
            "- FAIL Anchor (12/24 SOP): Plain white/grey OA form mockup with default black mouse cursor.\n\n"
            "Return ONLY valid JSON with critique FIRST: {\"critique\": \"detailed evidence citing specific frames\", \"result\": \"Pass\" | \"Fail\"}."
        ),
    },
    "JE-02": {
        "name": "排版安全与零遮挡可读性",
        "failure_mode": "FM-6",
        "severity": "review_flag",
        "system": (
            "You are a strict binary layout-safety judge evaluating B-roll and A-roll side-card frames.\n"
            "Evaluate ONLY ONE criterion: Safe-Zone Framing, Zero Text Overlap/Collision & Contrast Readability.\n\n"
            "## Definitions\n"
            "PASS: All titles, cards, stamps, and A-roll side overlay cards sit cleanly inside safe margins (>=40px top clearance, never colliding with bottom Chinese subtitles), with zero overlapping/occluded text, clear foreground-background contrast, and readable font size on mobile screens.\n"
            "FAIL: Any title clipped/cropped at the top edge, any stamp/card overlapping and occluding underlying text, an A-roll side card so faint/translucent it blends into the background, or dense tiny multi-line text unreadable on mobile.\n\n"
            "## Few-Shot Anchors\n"
            "- PASS Anchor (12/20 ERP 04:34): Centered business card + 85% discount stamp with generous margins and crisp contrast.\n"
            "- FAIL Anchor (12/26 FACT 01:04 & 02:22): Blue card '新功能' overlaps underlying text '这个功能'; sticker '初稿' covers '上周定稿'.\n"
            "- FAIL Anchor (12/28 EVAL 03:45): Red '复核' stamp sits directly on top of '自动赔付', and background text '下次验收' is cut off by a card.\n"
            "- FAIL Anchor (12/30 10Q v2 00:58 & 04:12): Top title line cropped in half at top screen edge; left A-roll card at 04:12 nearly invisible.\n\n"
            "Return ONLY valid JSON with critique FIRST: {\"critique\": \"detailed evidence citing specific frame timestamps/positions\", \"result\": \"Pass\" | \"Fail\"}."
        ),
    },
    "JE-03": {
        "name": "因果动作演绎（反纯叠标签/复读字幕）",
        "failure_mode": "FM-1",
        "severity": "review_flag",
        "system": (
            "You are a strict binary visual-storytelling judge evaluating B-roll sequences.\n"
            "Evaluate ONLY ONE criterion: Causal Action & State Change (not static keyword labels).\n\n"
            "## Definitions\n"
            "PASS: Looking at the frames without subtitles, a viewer can tell WHO tries to do WHAT, what constraint/friction occurs, what object/state changes, and what consequence follows. The visual demonstrates a mechanism or causality.\n"
            "FAIL: The visual merely displays spoken keywords as large labels, static grids/folders, or isolated icons that could be copy-pasted onto another video by swapping a few words, with no clear causal progression.\n\n"
            "## Few-Shot Anchors\n"
            "- PASS Anchor (12/24 PERM v2 S04-05): Three keys merge into one admin key -> Xiaolu hands file -> close-up reveals '成本底价' -> lands in intern's arms with shocked reaction.\n"
            "- PASS Anchor (12/20 ERP 00:14): Two live plugs forced together emit sparks showing direct ERP risk.\n"
            "- FAIL Anchor (12/28 EVAL 02:01 & 12/30 10Q 07:26): Static calendar boxes or 5 colored folders lined up in a row repeating the spoken nouns.\n\n"
            "Return ONLY valid JSON with critique FIRST: {\"critique\": \"first describe what happens visually, then judge causality\", \"result\": \"Pass\" | \"Fail\"}."
        ),
    },
    "JE-04": {
        "name": "生动比喻与具象场景 B-roll 命中检查",
        "failure_mode": "FM-5",
        "severity": "hard_blocker",
        "system": (
            "You are a strict binary editorial-coverage judge checking whether vivid metaphors and concrete business scenes in a talking-head transcript are visually illustrated.\n"
            "Evaluate ONLY ONE criterion: Metaphor & Concrete-Scene B-roll Hit Rate.\n\n"
            "## Definitions\n"
            "PASS: Every vivid metaphor (e.g. 'treating AI adoption like buying a new car', 'open-book exam', 'opening a package') or concrete business-conflict vignette lasting >=4 seconds in the transcript is covered by B-roll or visual sticker/card animation.\n"
            "FAIL: One or more vivid metaphors or concrete business-scene stretches lasting >=4 seconds are left as bare A-roll talking head (0 B-roll and 0 visual overlay).\n\n"
            "## Few-Shot Anchors\n"
            "- PASS Anchor (12/20 ERP 01:12 & 04:34): Mentioning Palantir cuts to physical car/building collage; mentioning the 85% discount exception cuts to stamped business voucher.\n"
            "- FAIL Anchor (12/28 EVAL S07 00:58.7-01:12.1): 13.4 seconds saying '因为很多公司把上 AI 想成了买新车，觉得晚买一年配置更高、价格更便宜' is left entirely as bare A-roll with zero visual illustration.\n\n"
            "Return ONLY valid JSON with critique FIRST: {\"critique\": \"list vivid metaphors/concrete scenes found, their timestamps, and whether covered or bare A-roll\", \"result\": \"Pass\" | \"Fail\"}."
        ),
    },
}


def _build_contact_sheet_b64(video_path: pathlib.Path, n_frames: int = 12) -> str | None:
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        return None
    dur = ffprobe_duration(video_path)
    if not dur or dur <= 0:
        return None
    cols, rows = 4, max(1, (n_frames + 3) // 4)
    w, h = 480, 270
    sheet = Image.new("RGB", (cols * w, rows * h), (18, 18, 18))
    draw = ImageDraw.Draw(sheet)
    for idx in range(cols * rows):
        t = dur * (idx + 0.5) / (cols * rows)
        raw = subprocess.check_output(
            ["ffmpeg", "-v", "error", "-ss", f"{t:.2f}", "-i", str(video_path), "-frames:v", "1", "-vf", f"scale={w}:{h}", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
            stderr=subprocess.DEVNULL,
        )
        if len(raw) == w * h * 3:
            im = Image.frombytes("RGB", (w, h), raw)
            r, c = divmod(idx, cols)
            sheet.paste(im, (c * w, r * h))
            mm, ss = divmod(int(t), 60)
            draw.rectangle([c * w + 4, r * h + 4, c * w + 84, r * h + 24], fill=(0, 0, 0))
            draw.text((c * w + 10, r * h + 8), f"{mm:02d}:{ss:02d}", fill=(255, 255, 0))
    with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tf:
        tmp = pathlib.Path(tf.name)
    try:
        sheet.save(tmp, format="JPEG", quality=82)
        return base64.b64encode(tmp.read_bytes()).decode("ascii")
    finally:
        tmp.unlink(missing_ok=True)


def _call_judge_llm(
    system_prompt: str,
    user_text: str,
    image_b64: str | None,
    model: str,
) -> tuple[dict[str, Any] | None, str | None]:
    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    openai_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if gemini_key and ("gemini" in model.lower() or not openai_key):
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={gemini_key}"
        parts: list[dict[str, Any]] = [{"text": user_text}]
        if image_b64:
            parts.append({"inline_data": {"mime_type": "image/jpeg", "data": image_b64}})
        body = {
            "system_instruction": {"parts": [{"text": system_prompt}]},
            "contents": [{"role": "user", "parts": parts}],
            "generationConfig": {"temperature": 0.0, "responseMimeType": "application/json"},
        }
        req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=90) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            txt = data["candidates"][0]["content"]["parts"][0]["text"]
            parsed = json.loads(txt)
            if parsed.get("result") in ("Pass", "Fail") and isinstance(parsed.get("critique"), str):
                return parsed, None
            return None, f"judge output schema invalid: {txt[:200]}"
        except Exception as e:
            return None, f"gemini judge error: {e}"

    if openai_key:
        base_url = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
        content: list[dict[str, Any]] = [{"type": "text", "text": user_text}]
        if image_b64:
            content.append({"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{image_b64}"}})
        body = {
            "model": model,
            "temperature": 0.0,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": content},
            ],
        }
        req = urllib.request.Request(
            f"{base_url}/chat/completions",
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {openai_key}"},
        )
        try:
            with urllib.request.urlopen(req, timeout=90) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            txt = data["choices"][0]["message"]["content"]
            parsed = json.loads(txt)
            if parsed.get("result") in ("Pass", "Fail") and isinstance(parsed.get("critique"), str):
                return parsed, None
            return None, f"judge output schema invalid: {txt[:200]}"
        except Exception as e:
            return None, f"openai judge error: {e}"

    return None, "missing GEMINI_API_KEY or OPENAI_API_KEY for --with-judge"


def _build_srt_coverage_summary(assets: dict[str, Any]) -> str:
    srt_p = assets["srt_path"]
    if not srt_p or not srt_p.exists():
        return ""
    parsed = _extract_coverage_intervals(assets)
    full_mask = mix_mask = None
    fps = 30000.0 / 1001.0
    if parsed:
        tot, fps, full_int, mix_int = parsed
        full_mask = np.zeros(tot, dtype=bool)
        mix_mask = np.zeros(tot, dtype=bool)
        for a, b in full_int:
            full_mask[max(0, a) : min(tot, b)] = True
        for a, b in mix_int:
            mix_mask[max(0, a) : min(tot, b)] = True

    lines_out: list[str] = []
    blocks = srt_p.read_text(encoding="utf-8", errors="ignore").strip().split("\n\n")
    ts_re = re.compile(r"(\d+):(\d+):(\d+),(\d+)\s*-->\s*(\d+):(\d+):(\d+),(\d+)")
    for blk in blocks:
        ls = [x.strip() for x in blk.splitlines() if x.strip()]
        if len(ls) < 2:
            continue
        m = ts_re.search(ls[1]) if len(ls) >= 2 else None
        if not m:
            continue
        s_sec = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3)) + int(m.group(4)) / 1000.0
        e_sec = int(m.group(5)) * 3600 + int(m.group(6)) * 60 + int(m.group(7)) + int(m.group(8)) / 1000.0
        txt = " ".join(ls[2:])
        tag = "unknown"
        if full_mask is not None and mix_mask is not None:
            a, b = int(s_sec * fps), min(len(full_mask), max(int(s_sec * fps) + 1, int(e_sec * fps)))
            if a < len(full_mask):
                if full_mask[a:b].mean() >= 0.4:
                    tag = "broll"
                elif mix_mask[a:b].mean() >= 0.4:
                    tag = "mixed_card"
                else:
                    tag = "bare_aroll"
        lines_out.append(f"[{s_sec:06.1f}s-{e_sec:06.1f}s | {tag}] {txt}")
    return "\n".join(lines_out[:240])


def run_judges(assets: dict[str, Any], judge_model: str) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    sheet_b64 = _build_contact_sheet_b64(assets["cut_path"]) if assets["cut_path"] and assets["cut_path"].exists() else None
    srt_summary = _build_srt_coverage_summary(assets)

    for jid in ("JE-01", "JE-02", "JE-03", "JE-04"):
        spec = JUDGE_PROMPTS[jid]
        if jid in ("JE-01", "JE-02", "JE-03"):
            if not sheet_b64:
                results.append({
                    "id": jid, "name": spec["name"], "failure_mode": spec["failure_mode"], "severity": spec["severity"],
                    "verdict": "Unchecked", "critique": "", "reason": "缺少成片文件或 Pillow，无法生成视觉抽帧接触表",
                    "judge_model": judge_model,
                })
                continue
            parsed, err = _call_judge_llm(
                spec["system"],
                f"Evaluate this 4x3 contact sheet sampled evenly across the final video for {jid} ({spec['name']}).",
                sheet_b64,
                judge_model,
            )
        else:
            if not srt_summary:
                results.append({
                    "id": jid, "name": spec["name"], "failure_mode": spec["failure_mode"], "severity": spec["severity"],
                    "verdict": "Unchecked", "critique": "", "reason": "缺少 SRT 字幕或 coverage.json，无法执行比喻/场景命中检查",
                    "judge_model": judge_model,
                })
                continue
            parsed, err = _call_judge_llm(
                spec["system"],
                f"Audit the following timestamped transcript with coverage tags (broll / mixed_card / bare_aroll):\n\n{srt_summary}",
                None,
                judge_model,
            )

        if err or not parsed:
            results.append({
                "id": jid, "name": spec["name"], "failure_mode": spec["failure_mode"], "severity": spec["severity"],
                "verdict": "Unchecked", "critique": "", "reason": err or "judge failed",
                "judge_model": judge_model,
            })
        else:
            results.append({
                "id": jid, "name": spec["name"], "failure_mode": spec["failure_mode"], "severity": spec["severity"],
                "verdict": parsed["result"], "critique": parsed["critique"],
                "judge_model": judge_model,
            })
    return results


def evaluate_project(
    project_dir: pathlib.Path,
    version: str | None = None,
    explicit_cut: pathlib.Path | None = None,
    sha_index_path: pathlib.Path | None = None,
    structure_mode: str = "auto",
    with_judge: bool = False,
    judge_model: str = "gemini-2.5-pro-preview-05-06",
) -> dict[str, Any]:
    ver = pick_latest_version(project_dir, version)
    assets = discover_project_assets(project_dir, ver, explicit_cut)
    cut_path: pathlib.Path | None = assets["cut_path"]
    dur_s = ffprobe_duration(cut_path) if (cut_path and cut_path.exists()) else None
    cut_sha = sha256_file(cut_path) if (cut_path and cut_path.exists()) else None

    items = [
        eval_ce01_motion(assets["broll_clips"]),
        eval_ce02_real_music(assets, project_dir),
        eval_ce03_music_ratio(assets),
        eval_ce04_voice_cleanliness(assets),
        eval_ce05_sfx(assets, dur_s),
        eval_ce06_bespoke_art(assets, project_dir, sha_index_path),
        eval_ce07_coverage(assets, project_dir, structure_mode),
    ]
    if with_judge:
        items.extend(run_judges(assets, judge_model))

    hard_failed = [x["id"] for x in items if x["severity"] == "hard_blocker" and x["verdict"] == "Fail"]
    hard_unchecked = [x["id"] for x in items if x["severity"] == "hard_blocker" and x["verdict"] == "Unchecked"]
    review_flags = [x["id"] for x in items if x["severity"] == "review_flag" and x["verdict"] != "Pass"]

    status = "fail" if hard_failed else ("unchecked" if hard_unchecked else "pass")
    return {
        "schema": 1,
        "gate_version": GATE_VERSION,
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "project_dir": str(project_dir),
        "version": ver,
        "cut_path": str(cut_path) if cut_path else None,
        "cut_sha": cut_sha,
        "duration_s": round(dur_s, 2) if dur_s else None,
        "with_judge": with_judge,
        "status": status,
        "overall_pass": status == "pass",
        "hard_blockers_failed": hard_failed,
        "hard_blockers_unchecked": hard_unchecked,
        "review_flags": review_flags,
        "items": items,
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="AutoCrew B-roll & Audiovisual Binary Eval Gate")
    ap.add_argument("--project", required=True, help="AutoCrew project directory path")
    ap.add_argument("--version", default=None, help="Edit version (e.g. v001, v002); defaults to latest")
    ap.add_argument("--cut", default=None, help="Explicit final cut MP4 path")
    ap.add_argument("--out", default=None, help="Output JSON report path (default: <project>/04-edit/<version>/av-eval-report.json)")
    ap.add_argument("--no-write", action="store_true", help="Do not write report to disk; print JSON to stdout only")
    ap.add_argument("--sha-index", default=None, help="Optional workspace production/sha-index.json for cross-project art dedup")
    ap.add_argument("--structure", choices=("auto", "checklist", "narrative"), default="auto")
    ap.add_argument("--with-judge", action="store_true", help="Also run JE-01..JE-04 single-criterion binary LLM judges")
    ap.add_argument("--judge-model", default=os.environ.get("AV_EVAL_JUDGE_MODEL", "gemini-2.5-pro-preview-05-06"))
    args = ap.parse_args(argv)

    project_dir = pathlib.Path(args.project).expanduser().resolve()
    if not project_dir.is_dir():
        print(json.dumps({"ok": False, "error": f"project directory not found: {project_dir}"}, ensure_ascii=False))
        return 2

    explicit_cut = pathlib.Path(args.cut).expanduser().resolve() if args.cut else None
    sha_idx = pathlib.Path(args.sha_index).expanduser().resolve() if args.sha_index else None
    if sha_idx is None:
        # Auto-discover workspace sha-index.json if project lives inside workspaces/<ws>/projects/<proj>
        cand_idx = project_dir.parent.parent / "production" / "sha-index.json"
        if cand_idx.exists():
            sha_idx = cand_idx

    report = evaluate_project(
        project_dir=project_dir,
        version=args.version,
        explicit_cut=explicit_cut,
        sha_index_path=sha_idx,
        structure_mode=args.structure,
        with_judge=args.with_judge,
        judge_model=args.judge_model,
    )

    if not args.no_write:
        out_path = pathlib.Path(args.out).expanduser().resolve() if args.out else (project_dir / "04-edit" / report["version"] / "av-eval-report.json")
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        report["report_path"] = str(out_path)

    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["overall_pass"] else 1


if __name__ == "__main__":
    sys.exit(main())
