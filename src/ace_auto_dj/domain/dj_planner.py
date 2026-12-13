"""Pure domain logic for DJ track planning, BPM ramping, and EQ crossfades."""

from __future__ import annotations

import math
from dataclasses import dataclass

from ace_auto_dj.domain.camelot import (
    CamelotKey,
    TransitionMove,
    choose_next_key,
    parse_keyscale,
)

MIN_BPM = 60
MAX_BPM = 200
MIN_DURATION_SECONDS = 60
MAX_DURATION_SECONDS = 150
MIN_CROSSFADE_SECONDS = 4.0
MAX_CROSSFADE_SECONDS = 18.0
MAX_COMBINED_TEXT_CHARS = 4096
DEFAULT_KEYSCALE = "A minor"
DEFAULT_BPM = 122

_VOCAL_FORWARD_KEYWORDS: tuple[str, ...] = (
    "j-pop",
    "japanese pop",
    "city pop",
    "r&b",
    "neo soul",
    "hip hop",
    "hip-hop",
    "rap",
    "indie rock",
    "reggae",
    "nu-disco",
    "funk",
)
_VOCAL_FORWARD_PATTERN: tuple[bool, ...] = (False, True, True, False, True, False, True)
_CLUB_VOCAL_PATTERN: tuple[bool, ...] = (False, True, False, False, True, False, True, False)
_VOCAL_FORWARD_MAX_STREAK = 2
_CLUB_MAX_INST_STREAK = 3


def should_include_auto_vocals(
    caption: str,
    track_index: int,
    recent_vocals: tuple[bool, ...] = (),
) -> bool:
    """Decide whether Vocals=Auto adds vocals using genre affinity and recent history."""
    if track_index <= 0:
        return False
    lower = caption.lower()
    vocal_forward = any(kw in lower for kw in _VOCAL_FORWARD_KEYWORDS)
    max_vocal_streak = _VOCAL_FORWARD_MAX_STREAK if vocal_forward else 1
    max_inst_streak = _VOCAL_FORWARD_MAX_STREAK if vocal_forward else _CLUB_MAX_INST_STREAK
    pattern = _VOCAL_FORWARD_PATTERN if vocal_forward else _CLUB_VOCAL_PATTERN

    if len(recent_vocals) >= max_vocal_streak and all(recent_vocals[-max_vocal_streak:]):
        return False
    if len(recent_vocals) >= max_inst_streak and not any(recent_vocals[-max_inst_streak:]):
        return True
    return pattern[track_index % len(pattern)]


_MOVE_CYCLE: tuple[tuple[TransitionMove, str], ...] = (
    ("up", "+1 Energy"),
    ("same", "Key Lock"),
    ("relative", "Relative Shift"),
    ("up", "+1 Energy"),
    ("down", "-1 Cool Down"),
    ("relative", "Relative Shift"),
)


@dataclass(frozen=True)
class DjPreset:
    """Curated genre preset for real-time Vibe Steering."""

    id: str
    name: str
    caption: str
    default_bpm: int
    default_keyscale: str
    vibe_tags: tuple[str, ...]


@dataclass(frozen=True)
class VibeState:
    """User-steered musical target for the next generated track."""

    caption: str
    target_bpm: int
    duration_seconds: int
    lyrics: str = ""
    timesignature: int = 4
    preferred_keyscale: str | None = None


@dataclass(frozen=True)
class TrackPlan:
    """Deterministic generation plan for the next DJ deck track."""

    caption: str
    lyrics: str
    bpm: int
    keyscale: str
    camelot: str
    duration_seconds: int
    timesignature: int
    transition_label: str


DJ_PRESETS: tuple[DjPreset, ...] = (
    DjPreset(
        id="deep-house",
        name="Deep House",
        caption=(
            "Warm late-night deep house groove, silky Rhodes chords, punchy four-on-the-floor "
            "kick, crisp shuffled hi-hats, rolling sub bassline, subtle dub chord echoes, "
            "club-ready instrumental mix"
        ),
        default_bpm=122,
        default_keyscale="A minor",
        vibe_tags=("Warm", "Hypnotic", "4/4"),
    ),
    DjPreset(
        id="melodic-techno",
        name="Melodic Techno",
        caption=(
            "Driving afterhours melodic techno, analog arpeggiated synth lead, deep rumbling "
            "kick and sub bass, atmospheric cavernous pads, crisp metallic percussion, seamless "
            "club instrumental"
        ),
        default_bpm=128,
        default_keyscale="F minor",
        vibe_tags=("Driving", "Dark", "Peak"),
    ),
    DjPreset(
        id="afro-house",
        name="Afro House",
        caption=(
            "Organic sunset afro house, rich polyrhythmic congas and shakers, deep woody "
            "marimba motifs, warm rolling bassline, hypnotic soulful synth pads, steady club groove"
        ),
        default_bpm=120,
        default_keyscale="D minor",
        vibe_tags=("Organic", "Percussive", "Sunset"),
    ),
    DjPreset(
        id="nu-disco",
        name="Nu-Disco Funk",
        caption=(
            "Uplifting French nu-disco instrumental, rubbery slap bassline, filtered funky "
            "electric guitar chops, shimmering string stabs, tight punchy disco drums, "
            "joyful dancefloor energy"
        ),
        default_bpm=118,
        default_keyscale="G major",
        vibe_tags=("Funky", "Bright", "Groove"),
    ),
    DjPreset(
        id="liquid-dnb",
        name="Liquid DnB",
        caption=(
            "Smooth atmospheric liquid drum and bass, crisp rolling breakbeat, deep warm "
            "sub bass, lush floating jazz-inflected electric piano chords, ethereal pads, "
            "instrumental"
        ),
        default_bpm=172,
        default_keyscale="E minor",
        vibe_tags=("Fast", "Lush", "Breakbeat"),
    ),
    DjPreset(
        id="lofi-chillhop",
        name="Lo-Fi Chillhop",
        caption=(
            "Late-night Tokyo lo-fi chillhop beat, dusty vinyl crackle, warm swung boom-bap "
            "drums, mellow Fender Rhodes chords, gentle muted bassline, cozy nocturnal atmosphere"
        ),
        default_bpm=88,
        default_keyscale="C minor",
        vibe_tags=("Chill", "Dusty", "Swung"),
    ),
    DjPreset(
        id="synthwave",
        name="Nightdrive Synthwave",
        caption=(
            "Cinematic 1980s nightdrive synthwave instrumental, pulsing Juno bassline, gated "
            "reverb snare drums, glowing neon analog arpeggios, nostalgic nocturnal mood"
        ),
        default_bpm=110,
        default_keyscale="G minor",
        vibe_tags=("Neon", "Retro", "Analog"),
    ),
    DjPreset(
        id="dub-techno",
        name="Dub Techno",
        caption=(
            "Deep Berlin dub techno, hypnotic delayed minor chord stabs, sub-heavy minimal "
            "kick drum, textured vinyl noise floor, spacious tape echo modulation, "
            "endless club tool"
        ),
        default_bpm=125,
        default_keyscale="C minor",
        vibe_tags=("Deep", "Dub", "Minimal"),
    ),
    DjPreset(
        id="boom-bap",
        name="Boom Bap",
        caption=(
            "Nineties boom bap hip hop, chopped jazz piano, dusty drum "
            "breaks, tight snare and turntable cuts"
        ),
        default_bpm=92,
        default_keyscale="D minor",
        vibe_tags=("Dusty", "Raw"),
    ),
    DjPreset(
        id="jp-rap",
        name="Japanese Hip-Hop",
        caption=(
            "1990s Japanese hip hop production, Tokyo jazz samples, loose MPC "
            "swing, punchy bass and rhythmic rap flow"
        ),
        default_bpm=94,
        default_keyscale="A minor",
        vibe_tags=("Urban", "Swung"),
    ),
    DjPreset(
        id="trap",
        name="Trap",
        caption=(
            "Half-time trap beat, gliding 808 bass, rapid hi-hat rolls and sparse bell melody"
        ),
        default_bpm=140,
        default_keyscale="F minor",
        vibe_tags=("Heavy", "Sparse"),
    ),
    DjPreset(
        id="rnb",
        name="R&B",
        caption=("Contemporary R&B, soft electric keys, warm sub bass and a syncopated pocket"),
        default_bpm=84,
        default_keyscale="E minor",
        vibe_tags=("Silky", "Intimate"),
    ),
    DjPreset(
        id="neo-soul",
        name="Neo Soul",
        caption=(
            "Neo soul with live drums behind the beat, jazz guitar and buttery seventh chords"
        ),
        default_bpm=82,
        default_keyscale="G major",
        vibe_tags=("Warm", "Laid-back"),
    ),
    DjPreset(
        id="j-pop",
        name="J-Pop",
        caption=("Bright Japanese pop arrangement, piano hooks, melodic bass and a soaring chorus"),
        default_bpm=128,
        default_keyscale="D major",
        vibe_tags=("Bright", "Melodic"),
    ),
    DjPreset(
        id="city-pop",
        name="City Pop",
        caption=(
            "Japanese city pop, clean chorus guitar, slap bass, glossy brass and electric piano"
        ),
        default_bpm=112,
        default_keyscale="A major",
        vibe_tags=("Sunny", "Retro"),
    ),
    DjPreset(
        id="indie-rock",
        name="Indie Rock",
        caption=(
            "Indie rock, jangling electric guitars, energetic live drums and a wide open chorus"
        ),
        default_bpm=132,
        default_keyscale="E major",
        vibe_tags=("Live", "Energetic"),
    ),
    DjPreset(
        id="jazz",
        name="Jazz",
        caption=(
            "Acoustic jazz quartet, walking upright bass, brushed drums and "
            "lyrical piano improvisation"
        ),
        default_bpm=116,
        default_keyscale="F major",
        vibe_tags=("Swing", "Acoustic"),
    ),
    DjPreset(
        id="funk",
        name="Funk",
        caption=("Pocket funk with clipped rhythm guitar, syncopated bass and tight horn stabs"),
        default_bpm=106,
        default_keyscale="E minor",
        vibe_tags=("Groovy", "Live"),
    ),
    DjPreset(
        id="reggae",
        name="Reggae",
        caption=(
            "Roots reggae, one drop drums, offbeat guitar chops, organ bubbles and round bass"
        ),
        default_bpm=78,
        default_keyscale="G major",
        vibe_tags=("Relaxed", "Dub"),
    ),
    DjPreset(
        id="ambient",
        name="Ambient",
        caption=(
            "Ambient electronica, slow shifting pads, delicate piano and a soft distant pulse"
        ),
        default_bpm=72,
        default_keyscale="C major",
        vibe_tags=("Airy", "Soft"),
    ),
)


def clamp_bpm(bpm: float) -> int:
    """Clamp a BPM value into the valid DJ range."""
    return max(MIN_BPM, min(MAX_BPM, round(bpm)))


def clamp_duration(seconds: float) -> int:
    """Clamp track duration to the 60-150 second range."""
    return max(MIN_DURATION_SECONDS, min(MAX_DURATION_SECONDS, round(seconds)))


def clamp_crossfade(seconds: float) -> float:
    """Clamp crossfade duration to the 4-18 second range."""
    return max(MIN_CROSSFADE_SECONDS, min(MAX_CROSSFADE_SECONDS, float(seconds)))


def step_bpm(
    current_bpm: float | None,
    target_bpm: float,
    min_step: int = 2,
    max_step: int = 4,
) -> int:
    """Move smoothly toward target_bpm by 2-4 BPM per track for natural DJ pacing."""
    clamped_target = clamp_bpm(target_bpm)
    if current_bpm is None:
        return clamped_target

    clamped_current = clamp_bpm(current_bpm)
    diff = clamped_target - clamped_current
    if diff == 0:
        return clamped_current

    abs_diff = abs(diff)
    if abs_diff <= max_step:
        return clamped_target

    step_size = max(min_step, min(max_step, round(abs_diff / 3)))
    next_val = clamped_current + step_size if diff > 0 else clamped_current - step_size
    return clamp_bpm(next_val)


def plan_next_track(
    current_bpm: float | None,
    current_keyscale: str | None,
    vibe: VibeState,
    track_index: int,
) -> TrackPlan:
    """Compute the next harmonic key, smooth BPM step, and metadata for ACE Music."""
    caption = vibe.caption.strip()
    if not caption:
        caption = DJ_PRESETS[0].caption
    lyrics = vibe.lyrics.strip()
    combined_len = len(caption) + len(lyrics)
    if combined_len > MAX_COMBINED_TEXT_CHARS:
        raise ValueError(
            f"Combined caption and lyrics ({combined_len} chars) exceed "
            f"ACE Music's {MAX_COMBINED_TEXT_CHARS}-character limit"
        )

    next_bpm = step_bpm(current_bpm, vibe.target_bpm)
    duration = clamp_duration(vibe.duration_seconds)
    timesignature = 4 if vibe.timesignature <= 0 else vibe.timesignature

    next_key: CamelotKey
    if current_keyscale is None or not current_keyscale.strip():
        seed_key = vibe.preferred_keyscale or DEFAULT_KEYSCALE
        next_key = parse_keyscale(seed_key)
        transition_label = f"Opening · {next_key.code} ({next_key.keyscale}) · {next_bpm} BPM"
    else:
        current_key = parse_keyscale(current_keyscale)
        move, move_name = _MOVE_CYCLE[abs(track_index) % len(_MOVE_CYCLE)]
        next_key = choose_next_key(current_key, move)
        bpm_delta = next_bpm - clamp_bpm(current_bpm if current_bpm is not None else next_bpm)
        delta_str = f"{bpm_delta:+d}" if bpm_delta != 0 else "±0"
        transition_label = (
            f"{current_key.code} -> {next_key.code} ({move_name}) · {next_bpm} BPM ({delta_str})"
        )

    return TrackPlan(
        caption=caption,
        lyrics=lyrics,
        bpm=next_bpm,
        keyscale=next_key.keyscale,
        camelot=next_key.code,
        duration_seconds=duration,
        timesignature=timesignature,
        transition_label=transition_label,
    )


def compute_equal_power_gains(progress: float) -> tuple[float, float]:
    """Compute equal-power crossfade gains (outgoing_a, incoming_b) for progress in [0, 1]."""
    p = max(0.0, min(1.0, progress))
    angle = p * (math.pi / 2.0)
    return (math.cos(angle), math.sin(angle))


def compute_bass_swap_cutoffs(
    progress: float,
    low_hz: float = 20.0,
    cut_hz: float = 280.0,
    swap_start: float = 0.42,
    swap_end: float = 0.58,
) -> tuple[float, float]:
    """Compute high-pass cutoff frequencies (outgoing_hp_hz, incoming_hp_hz) for DJ Bass-Swap."""
    p = max(0.0, min(1.0, progress))
    if p <= swap_start:
        return (low_hz, cut_hz)
    if p >= swap_end:
        return (cut_hz, low_hz)
    t = (p - swap_start) / (swap_end - swap_start)
    smooth = t * t * (3.0 - 2.0 * t)
    outgoing_hz = low_hz * ((cut_hz / low_hz) ** smooth)
    incoming_hz = cut_hz * ((low_hz / cut_hz) ** smooth)
    return (outgoing_hz, incoming_hz)
