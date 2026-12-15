"""Property-based invariant tests for Camelot Wheel, BPM ramp, and crossfade math."""

from __future__ import annotations

import math

from hypothesis import given
from hypothesis import strategies as st

from ace_auto_dj.domain.camelot import (
    CamelotMode,
    from_camelot,
    is_harmonically_compatible,
    parse_keyscale,
)
from ace_auto_dj.domain.dj_planner import (
    MAX_BPM,
    MAX_DURATION_SECONDS,
    MIN_BPM,
    MIN_DURATION_SECONDS,
    VibeState,
    compute_bass_swap_cutoffs,
    compute_equal_power_gains,
    plan_next_track,
    step_bpm,
)

MAX_BPM_STEP = 4
BASS_OPEN_HZ = 20.0
BASS_CUT_HZ = 280.0


@given(
    number=st.integers(min_value=1, max_value=12),
    mode=st.sampled_from(["A", "B"]),
)
def test_camelot_roundtrip_invariant(number: int, mode: CamelotMode) -> None:
    """Every Camelot key survives keyscale formatting and re-parsing identically."""
    key = from_camelot(number, mode)
    assert parse_keyscale(key.keyscale) == key
    assert parse_keyscale(key.code) == key


@given(
    current=st.integers(min_value=MIN_BPM, max_value=MAX_BPM),
    target=st.integers(min_value=MIN_BPM, max_value=MAX_BPM),
)
def test_step_bpm_monotonic_and_bounded(current: int, target: int) -> None:
    """Stepping BPM never overshoots target and moves by at most 4 BPM per track."""
    nxt = step_bpm(current, target)
    assert MIN_BPM <= nxt <= MAX_BPM
    assert abs(nxt - current) <= MAX_BPM_STEP
    assert abs(target - nxt) <= abs(target - current)


@given(
    key_spec=st.tuples(st.integers(min_value=1, max_value=12), st.sampled_from(["A", "B"])),
    current_bpm=st.integers(min_value=MIN_BPM, max_value=MAX_BPM),
    target_bpm=st.integers(min_value=MIN_BPM, max_value=MAX_BPM),
    duration=st.integers(min_value=10, max_value=300),
    track_index=st.integers(min_value=0, max_value=100),
)
def test_plan_next_track_always_harmonic_and_clamped(
    key_spec: tuple[int, CamelotMode],
    current_bpm: int,
    target_bpm: int,
    duration: int,
    track_index: int,
) -> None:
    """Planned tracks always preserve harmonic compatibility and duration bounds."""
    current_num, current_mode = key_spec
    current_key = from_camelot(current_num, current_mode)
    vibe = VibeState(
        caption="Driving club track",
        target_bpm=target_bpm,
        duration_seconds=duration,
    )
    plan = plan_next_track(
        current_bpm=current_bpm,
        current_keyscale=current_key.keyscale,
        vibe=vibe,
        track_index=track_index,
    )
    next_key = parse_keyscale(plan.keyscale)
    assert is_harmonically_compatible(current_key, next_key)
    assert MIN_DURATION_SECONDS <= plan.duration_seconds <= MAX_DURATION_SECONDS
    assert plan.bpm == target_bpm
    assert MIN_BPM <= plan.bpm <= MAX_BPM


@given(progress=st.floats(min_value=0.0, max_value=1.0, allow_nan=False, allow_infinity=False))
def test_equal_power_gain_energy_invariant(progress: float) -> None:
    """Equal-power crossfade preserves constant squared sum (gain_a^2 + gain_b^2 == 1)."""
    gain_a, gain_b = compute_equal_power_gains(progress)
    assert 0.0 <= gain_a <= 1.0
    assert 0.0 <= gain_b <= 1.0
    assert math.isclose(gain_a * gain_a + gain_b * gain_b, 1.0, abs_tol=1e-9)


@given(progress=st.floats(min_value=0.0, max_value=1.0, allow_nan=False, allow_infinity=False))
def test_bass_swap_cutoffs_stay_within_bounds(progress: float) -> None:
    """Bass-swap high-pass frequencies remain within [20 Hz, 280 Hz]."""
    out_hz, in_hz = compute_bass_swap_cutoffs(progress)
    assert BASS_OPEN_HZ <= out_hz <= BASS_CUT_HZ
    assert BASS_OPEN_HZ <= in_hz <= BASS_CUT_HZ
