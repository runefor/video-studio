#!/usr/bin/env python3
"""Mix and master BGM and voiceover stems for T01-S-Short (18.0s @ 30fps)."""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import tempfile
from dataclasses import dataclass

import librosa
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import soundfile as sf
from scipy.ndimage import maximum_filter1d, uniform_filter1d
from scipy.signal import butter, sosfilt, sosfiltfilt

SR = 48000
FPS = 30
DUR = 18.0
N_SAMPLES = int(round(DUR * SR))

SILENCE_START = 390 / FPS  # 13.000s
SILENCE_END = 406 / FPS    # 13.533333s
IMPACT_TIME = 446 / FPS    # 14.866667s

XFADE_START = 12.750
XFADE_END = 13.550
BGM_PART1_SRC_START = 6.480
BGM_PART2_XFADE_SRC_START = 56.070 - (IMPACT_TIME - XFADE_START)  # aligns 56.070s slam to frame 446


@dataclass(frozen=True)
class VoiceCue:
    key: str
    src_start: float
    src_end: float
    pad_pre: float
    pad_post: float
    fade_in: float
    fade_out: float
    dst_active_start: float
    target_rms_db: float
    visual_start: float
    visual_end: float


VOICE_CUES: tuple[VoiceCue, ...] = (
    VoiceCue("day", 0.970, 2.650, 0.050, 0.100, 0.030, 0.080, 0.950, -12.5, 20 / FPS, 106 / FPS),
    VoiceCue("lineA", 4.630, 5.420, 0.050, 0.100, 0.030, 0.080, 4.450, -12.0, 128 / FPS, 186 / FPS),
    VoiceCue("lineB", 6.120, 7.020, 0.050, 0.100, 0.030, 0.080, 5.950, -11.8, 172 / FPS, 236 / FPS),
    VoiceCue("merge", 8.160, 8.640, 0.050, 0.120, 0.030, 0.080, 7.950, -12.0, 232 / FPS, 268 / FPS),
    VoiceCue("sub", 10.260, 12.210, 0.060, 0.120, 0.030, 0.080, 10.150, -10.5, 298 / FPS, 382 / FPS),
    VoiceCue("title", 14.090, 15.840, 0.050, 0.160, 0.025, 0.100, 14.800, -9.2, SILENCE_END, DUR),
)


def db_to_lin(db: float | np.ndarray) -> float | np.ndarray:
    return 10.0 ** (db / 20.0)


def ensure_stereo(audio: np.ndarray) -> np.ndarray:
    """Convert librosa audio array to shape (N, 2) float64."""
    arr = np.asarray(audio, dtype=np.float64)
    if arr.ndim == 1:
        return np.column_stack([arr, arr])
    if arr.shape[0] == 1:
        return np.column_stack([arr[0], arr[0]])
    if arr.shape[0] == 2:
        return arr.T
    if arr.shape[1] == 2:
        return arr
    return np.column_stack([arr[0], arr[1]])


def apply_cosine_fades(seg: np.ndarray, fade_in_s: float, fade_out_s: float) -> np.ndarray:
    """Apply smooth raised-cosine fade-in and fade-out in place on a copy."""
    out = seg.copy()
    n_in = min(len(out), int(round(fade_in_s * SR)))
    n_out = min(len(out), int(round(fade_out_s * SR)))
    if n_in > 0:
        ramp_in = 0.5 * (1.0 - np.cos(np.pi * np.linspace(0.0, 1.0, n_in)))
        out[:n_in] *= ramp_in[:, None]
    if n_out > 0:
        ramp_out = 0.5 * (1.0 + np.cos(np.pi * np.linspace(0.0, 1.0, n_out)))
        out[-n_out:] *= ramp_out[:, None]
    return out


def soft_saturate(seg: np.ndarray, thr: float = 0.65, lim: float = 0.82) -> np.ndarray:
    """Soft-knee tanh limiter above threshold to tame transient vocal overs."""
    out = seg.copy()
    mag = np.abs(out)
    over = mag > thr
    if np.any(over):
        span = lim - thr
        out[over] = np.sign(out[over]) * (thr + span * np.tanh((mag[over] - thr) / span))
    return out


def peaking_eq_sos(fc: float, gain_db: float, q: float, fs: float = SR) -> np.ndarray:
    """Return single-biquad Audio EQ Cookbook peaking filter SOS."""
    a = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * np.pi * fc / fs
    alpha = np.sin(w0) / (2.0 * q)
    cos_w0 = np.cos(w0)
    b0 = 1.0 + alpha * a
    b1 = -2.0 * cos_w0
    b2 = 1.0 - alpha * a
    a0 = 1.0 + alpha / a
    a1 = -2.0 * cos_w0
    a2 = 1.0 - alpha / a
    return np.array([[b0 / a0, b1 / a0, b2 / a0, 1.0, a1 / a0, a2 / a0]], dtype=np.float64)


def apply_peaking_eq(sig: np.ndarray, fc: float, gain_db: float, q: float) -> np.ndarray:
    """Apply minimum-phase peaking EQ without pre-ringing or doubled gain."""
    return sosfilt(peaking_eq_sos(fc, gain_db, q), sig, axis=0)


def build_voiceover_stem(vo_path: str) -> np.ndarray:
    """High-pass, add TV vocal presence, phrase-level, de-clip, and time-align the 6 cues."""
    raw, _ = librosa.load(vo_path, sr=SR, mono=False)
    vo_stereo = ensure_stereo(raw)
    hp_sos = butter(4, 95.0, btype="hp", fs=SR, output="sos")
    vo_hp = apply_peaking_eq(sosfiltfilt(hp_sos, vo_stereo, axis=0), 2800.0, 2.0, 1.2)

    stem = np.zeros((N_SAMPLES, 2), dtype=np.float64)
    for cue in VOICE_CUES:
        a0 = int(round(cue.src_start * SR))
        a1 = int(round(cue.src_end * SR))
        active = vo_hp[a0:a1]
        rms = float(np.sqrt(np.mean(active**2) + 1e-12))
        gain = float(db_to_lin(cue.target_rms_db)) / rms

        s0 = max(0, int(round((cue.src_start - cue.pad_pre) * SR)))
        s1 = min(len(vo_hp), int(round((cue.src_end + cue.pad_post) * SR)))
        seg = apply_cosine_fades(soft_saturate(vo_hp[s0:s1] * gain), cue.fade_in, cue.fade_out)

        dst_start = max(0, int(round((cue.dst_active_start - cue.pad_pre) * SR)))
        dst_end = min(N_SAMPLES, dst_start + len(seg))
        stem[dst_start:dst_end] += seg[: dst_end - dst_start]

    sil0, sil1 = int(round(SILENCE_START * SR)), int(round(SILENCE_END * SR))
    if np.max(np.abs(stem[sil0:sil1])) != 0.0:
        raise AssertionError("Voiceover must be strictly silent during Silence Drop")
    return stem


def make_duck_window(
    start_s: float,
    end_s: float,
    depth_db: float,
    attack_s: float,
    release_s: float,
) -> np.ndarray:
    """Return a smooth negative-dB ducking curve over N_SAMPLES."""
    curve = np.zeros(N_SAMPLES, dtype=np.float64)
    s_att = max(0, int(round((start_s - attack_s) * SR)))
    s_hold0 = max(0, int(round(start_s * SR)))
    s_hold1 = min(N_SAMPLES, int(round(end_s * SR)))
    s_rel = min(N_SAMPLES, int(round((end_s + release_s) * SR)))

    if s_hold0 > s_att:
        n_a = s_hold0 - s_att
        curve[s_att:s_hold0] = depth_db * 0.5 * (1.0 - np.cos(np.pi * np.linspace(0.0, 1.0, n_a)))
    if s_hold1 > s_hold0:
        curve[s_hold0:s_hold1] = depth_db
    if s_rel > s_hold1:
        n_r = s_rel - s_hold1
        curve[s_hold1:s_rel] = depth_db * 0.5 * (1.0 + np.cos(np.pi * np.linspace(0.0, 1.0, n_r)))
    return curve


def process_bgm_segment_for_tv(seg: np.ndarray) -> np.ndarray:
    """Enhance mono compatibility and carve TV-speaker vocal pocket via minimum-phase EQ."""
    mid = 0.5 * (seg[:, 0] + seg[:, 1])
    side = 0.5 * (seg[:, 0] - seg[:, 1])
    ms = np.column_stack([mid * 1.15 + side * 0.50, mid * 1.15 - side * 0.50])
    hp_sos = butter(2, 90.0, btype="hp", fs=SR, output="sos")
    out = sosfilt(hp_sos, ms, axis=0)
    out = apply_peaking_eq(out, 220.0, 2.5, 1.0)
    out = apply_peaking_eq(out, 2200.0, -3.0, 1.1)
    return out


def build_bgm_stem(bgm_path: str, bgm_db: float) -> tuple[np.ndarray, np.ndarray]:
    """Arrange BGM for TV speakers with continuous transition crossfade and speech ducking."""
    raw, _ = librosa.load(bgm_path, sr=SR, mono=False)
    bgm_src = ensure_stereo(raw)

    stem = np.zeros((N_SAMPLES, 2), dtype=np.float64)
    xf0 = int(round(XFADE_START * SR))
    xf1 = int(round(XFADE_END * SR))

    p1_src0 = int(round(BGM_PART1_SRC_START * SR))
    p1_eq = apply_cosine_fades(process_bgm_segment_for_tv(bgm_src[p1_src0 : p1_src0 + xf1]), 0.150, 0.0)

    p2_len = N_SAMPLES - xf0
    p2_src0 = int(round(BGM_PART2_XFADE_SRC_START * SR))
    p2_eq = apply_cosine_fades(process_bgm_segment_for_tv(bgm_src[p2_src0 : p2_src0 + p2_len]), 0.0, 0.450)

    stem[:xf0] = p1_eq[:xf0]
    u = np.linspace(0.0, 1.0, xf1 - xf0, dtype=np.float64)[:, None]
    stem[xf0:xf1] = p1_eq[xf0:xf1] * np.cos(0.5 * np.pi * u) + p2_eq[: xf1 - xf0] * np.sin(0.5 * np.pi * u)
    stem[xf1:] = p2_eq[xf1 - xf0 :]

    t_sec = np.arange(N_SAMPLES, dtype=np.float64) / SR
    ride_db = np.interp(
        t_sec,
        [0.0, 3.60, 4.00, 8.60, 9.00, XFADE_START, XFADE_END, 16.20, 17.40, DUR],
        [3.0, 3.0, 1.5, 1.5, 0.0, 0.0, 1.5, 1.5, 4.5, 4.5],
    )

    duck_db = np.zeros(N_SAMPLES, dtype=np.float64)
    for cue in VOICE_CUES[:-1]:
        cue_end = cue.dst_active_start + (cue.src_end - cue.src_start)
        w = make_duck_window(cue.dst_active_start - 0.040, cue_end + 0.050, -5.5, 0.070, 0.280)
        duck_db = np.minimum(duck_db, w)

    breath_dip = make_duck_window(13.020, 13.360, -4.5, 0.160, 0.180)
    duck_db = np.minimum(duck_db, breath_dip)

    # Start title ducking right after the 14.867s orchestral slam transient
    title_duck = make_duck_window(14.920, 16.580, -4.5, 0.070, 0.320)
    duck_db = np.minimum(duck_db, title_duck)

    net_bgm_db = ride_db + duck_db
    stem *= db_to_lin(bgm_db + net_bgm_db)[:, None]
    return stem, net_bgm_db


def apply_master(
    bgm: np.ndarray, vo: np.ndarray, gain_db: float, ceil_db: float = -4.6
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Scale both stems identically and apply a smooth zero-overshoot look-ahead limiter."""
    scale = float(db_to_lin(gain_db))
    b = bgm * scale
    v = vo * scale
    peak = np.max(np.abs(b + v), axis=1)

    ahead = maximum_filter1d(peak, size=int(0.008 * SR), mode="constant")
    rel = np.empty_like(ahead)
    decay = np.exp(-1.0 / (0.045 * SR))
    cur = 0.0
    for i, val in enumerate(ahead):
        cur = val if val >= cur else cur * decay
        rel[i] = cur

    smooth_env = np.maximum(uniform_filter1d(rel, size=int(0.004 * SR), mode="nearest"), peak)
    ceil_lin = float(db_to_lin(ceil_db))
    lim_gain = np.where(smooth_env > ceil_lin, ceil_lin / np.maximum(smooth_env, 1e-12), 1.0)

    b_out = b * lim_gain[:, None]
    v_out = v * lim_gain[:, None]
    return b_out, v_out, b_out + v_out


def measure_aac_ebur128(mix: np.ndarray, tmp_dir: str) -> tuple[float, float]:
    """Encode combined mix to AAC M4A and measure EBU R128 integrated LUFS & true peak."""
    wav_path = os.path.join(tmp_dir, "cal_mix.wav")
    m4a_path = os.path.join(tmp_dir, "cal_mix.m4a")
    sf.write(wav_path, mix, SR, subtype="PCM_24")
    enc = subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", wav_path, "-c:a", "aac", "-b:a", "320k", m4a_path],
        capture_output=True,
        text=True,
        check=True,
    )
    _ = enc
    res = subprocess.run(
        ["ffmpeg", "-nostats", "-i", m4a_path, "-af", "ebur128=peak=true", "-f", "null", "-"],
        capture_output=True,
        text=True,
        check=True,
    )
    i_lufs = float(re.findall(r"I:\s+([-\d.]+)\s+LUFS", res.stderr)[-1])
    t_peak = float(re.findall(r"Peak:\s+([-\d.]+)\s+dBFS", res.stderr)[-1])
    return i_lufs, t_peak


def calibrate_master(
    bgm: np.ndarray, vo: np.ndarray, master_db: float | None
) -> tuple[np.ndarray, np.ndarray, np.ndarray, float, float, float]:
    """Calibrate master gain and ceiling against AAC EBU R128 targets (-16 LUFS, < -4 dBFS)."""
    gain_db = 0.0 if master_db is None else master_db
    ceil_db = -4.6
    with tempfile.TemporaryDirectory() as tmp_dir:
        for step in range(6):
            b_m, v_m, mix = apply_master(bgm, vo, gain_db, ceil_db)
            i_lufs, t_peak = measure_aac_ebur128(mix, tmp_dir)
            print(f"[calibrate {step + 1}] gain={gain_db:+.2f}dB ceil={ceil_db:.2f}dB -> {i_lufs:.2f} LUFS, peak={t_peak:.2f} dBFS")
            if master_db is not None or (abs(i_lufs + 16.0) <= 0.25 and t_peak <= -4.3):
                return b_m, v_m, mix, gain_db, i_lufs, t_peak
            if t_peak > -4.3:
                ceil_db -= t_peak - (-4.5)
            if abs(i_lufs + 16.0) > 0.25:
                gain_db += -16.0 - i_lufs
    return b_m, v_m, mix, gain_db, i_lufs, t_peak


def plot_qc(
    qc_png: str,
    bgm_m: np.ndarray,
    vo_m: np.ndarray,
    mix_m: np.ndarray,
    duck_db: np.ndarray,
    i_lufs: float,
    t_peak: float,
) -> None:
    """Save 3-panel waveform + ducking + visual-cue sync QC figure."""
    os.makedirs(os.path.dirname(os.path.abspath(qc_png)), exist_ok=True)
    stride = 48  # 1ms plotting resolution
    t = np.arange(0, N_SAMPLES, stride) / SR
    cuts = [4.0, 9.0, SILENCE_START, SILENCE_END, IMPACT_TIME]

    fig, axes = plt.subplots(3, 1, figsize=(14, 7.5), sharex=True)

    # Panel 1: BGM + ducking curve
    ax0 = axes[0]
    ax0.plot(t, bgm_m[::stride, 0], color="#4A90D9", lw=0.5, alpha=0.85, label="BGM (L)")
    ax0.set_ylim(-0.65, 0.65)
    ax0.set_ylabel("BGM Amp")
    ax0.set_title("1. BGM Stem & Net Gain Ride + Ducking Curve")
    ax0_d = ax0.twinx()
    ax0_d.plot(t, duck_db[::stride], color="#E67E22", lw=1.4, label="Net Ride+Duck (dB)")
    ax0_d.set_ylim(-9.0, 6.0)
    ax0_d.set_ylabel("Net Gain (dB)", color="#E67E22")
    for c in cuts:
        ax0.axvline(c, color="#E74C3C", ls="--", lw=1.0, alpha=0.8)

    # Panel 2: VO + visual cue spans
    ax1 = axes[1]
    ax1.plot(t, vo_m[::stride, 0], color="#2ECC71", lw=0.6, label="VO (L)")
    ax1.set_ylim(-0.65, 0.65)
    ax1.set_ylabel("VO Amp")
    ax1.set_title("2. Voiceover Stem vs Visual Text Windows")
    palette = ["#3498DB", "#9B59B6", "#1ABC9C", "#F1C40F", "#E67E22", "#E74C3C"]
    for idx, cue in enumerate(VOICE_CUES):
        col = palette[idx % len(palette)]
        ax1.axvspan(cue.visual_start, cue.visual_end, color=col, alpha=0.14)
        v_end = cue.dst_active_start + (cue.src_end - cue.src_start)
        ax1.axvline(cue.dst_active_start, color=col, ls=":", lw=1.2)
        ax1.axvline(v_end, color=col, ls=":", lw=1.2)
        ax1.text(
            (cue.visual_start + cue.visual_end) * 0.5,
            0.52,
            cue.key,
            ha="center",
            va="top",
            fontsize=8,
            fontweight="bold",
            color=col,
        )

    # Panel 3: Combined master
    ax2 = axes[2]
    ax2.plot(t, mix_m[::stride, 0], color="#2C3E50", lw=0.5)
    ax2.axvspan(SILENCE_START, SILENCE_END, color="#000000", alpha=0.12, label="Transition Crossfade")
    for c in cuts:
        ax2.axvline(c, color="#E74C3C", ls="--", lw=1.0, alpha=0.8)
    ax2.set_ylim(-0.68, 0.68)
    ax2.set_xlim(0.0, DUR)
    ax2.set_xlabel("Video Time (s)")
    ax2.set_ylabel("Master Amp")
    ax2.set_title(f"3. Combined Master ({i_lufs:.2f} LUFS integrated, {t_peak:.2f} dBFS true peak)")

    plt.tight_layout()
    plt.savefig(qc_png, dpi=120)
    plt.close(fig)


def rms_db(sig: np.ndarray) -> float:
    return float(20.0 * np.log10(np.sqrt(np.mean(sig**2)) + 1e-12))


def print_tv_qc(bgm_m: np.ndarray, vo_m: np.ndarray) -> None:
    """Print stereo-to-mono collapse and TV-speaker band (150Hz-6kHz) SNR table."""
    bgm_mono = 0.5 * (bgm_m[:, 0] + bgm_m[:, 1])
    vo_mono = 0.5 * (vo_m[:, 0] + vo_m[:, 1])
    st_db = rms_db(bgm_m)
    mn_db = rms_db(bgm_mono)
    print("\n=== TV-Speaker Mono QC (150 Hz - 6 kHz) ===")
    print(f"BGM stereo={st_db:.1f} dBFS, mono={mn_db:.1f} dBFS (mono diff={mn_db - st_db:+.1f} dB)")

    tv_sos = butter(4, [150.0, 6000.0], btype="bp", fs=SR, output="sos")
    bgm_tv = sosfiltfilt(tv_sos, bgm_mono)
    vo_tv = sosfiltfilt(tv_sos, vo_mono)

    sections: list[tuple[str, float, float]] = [
        ("intro 0.00-0.90s", 0.00, 0.90),
        ("gap1  2.75-4.35s", 2.75, 4.35),
        ("drop  9.00-10.05s", 9.00, 10.05),
        ("breath 13.00-13.53s", SILENCE_START, SILENCE_END),
        ("build 13.55-14.75s", 13.55, 14.75),
        ("tail  16.65-17.65s", 16.65, 17.65),
    ]
    for cue in VOICE_CUES:
        v_end = cue.dst_active_start + (cue.src_end - cue.src_start)
        sections.append((f"cue:{cue.key}", cue.dst_active_start, v_end))

    sections.sort(key=lambda item: item[1])
    print(f"{'section':<20} {'TV BGM':>8} {'TV VO':>8} {'TV SNR':>8}")
    for label, t0, t1 in sections:
        s0, s1 = int(round(t0 * SR)), int(round(t1 * SR))
        b_db = rms_db(bgm_tv[s0:s1])
        v_db = rms_db(vo_tv[s0:s1])
        snr_s = f"{v_db - b_db:+7.1f}dB" if v_db > -60.0 else "      --"
        print(f"{label:<20} {b_db:7.1f}dB {v_db:7.1f}dB {snr_s}")


def main() -> None:
    ap = argparse.ArgumentParser(description="Mix and master T01-S-Short BGM + voiceover stems")
    ap.add_argument("--bgm", required=True, help="Path to raw BGM WAV")
    ap.add_argument("--vo", required=True, help="Path to voiceover MP3/WAV")
    ap.add_argument("--out-dir", default="public/teaser-01/audio", help="Directory for output WAV stems")
    ap.add_argument("--qc-png", default="out/teaser-01/audio-sync-qc.png", help="Output path for sync QC image")
    ap.add_argument("--bgm-db", type=float, default=-2.5, help="Base BGM gain before ducking (dB)")
    ap.add_argument("--master-db", type=float, default=None, help="Optional manual master gain override (dB)")
    args = ap.parse_args()

    vo = build_voiceover_stem(args.vo)
    bgm, duck_db = build_bgm_stem(args.bgm, args.bgm_db)
    bgm_m, vo_m, mix_m, gain_db, i_lufs, t_peak = calibrate_master(bgm, vo, args.master_db)

    os.makedirs(args.out_dir, exist_ok=True)
    bgm_out = os.path.join(args.out_dir, "bgm-galactic-s.wav")
    vo_out = os.path.join(args.out_dir, "vo-001-s.wav")
    sf.write(bgm_out, bgm_m, SR, subtype="PCM_24")
    sf.write(vo_out, vo_m, SR, subtype="PCM_24")
    plot_qc(args.qc_png, bgm_m, vo_m, mix_m, duck_db, i_lufs, t_peak)

    print("\n=== Visual vs Voice Sync Summary ===")
    print(f"{'cue':<7} {'visual':<15} {'voice':<15} {'lead_ms':>8} {'hold_ms':>8}")
    for cue in VOICE_CUES:
        v_end = cue.dst_active_start + (cue.src_end - cue.src_start)
        lead_ms = (cue.dst_active_start - cue.visual_start) * 1000.0
        hold_ms = (cue.visual_end - v_end) * 1000.0
        vis_s = f"{cue.visual_start:.2f}-{cue.visual_end:.2f}s"
        voc_s = f"{cue.dst_active_start:.2f}-{v_end:.2f}s"
        print(f"{cue.key:<7} {vis_s:<15} {voc_s:<15} {lead_ms:8.0f} {hold_ms:8.0f}")
    print_tv_qc(bgm_m, vo_m)
    print(f"\nMaster gain: {gain_db:+.2f} dB | Calibrated AAC: {i_lufs:.2f} LUFS, True Peak: {t_peak:.2f} dBFS")
    print(f"Wrote: {bgm_out}, {vo_out}, {args.qc_png}")


if __name__ == "__main__":
    main()
