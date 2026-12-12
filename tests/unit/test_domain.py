"""Unit tests for Camelot harmonic transitions, BPM ramping, EQ curves, and proxy validation."""

from __future__ import annotations

import math
from http import HTTPStatus

import pytest

from ace_auto_dj.application.service import AutoDjService, ProxyResponse, is_allowed_ace_path
from ace_auto_dj.domain.camelot import (
    choose_next_key,
    compatible_transitions,
    is_harmonically_compatible,
    parse_keyscale,
)
from ace_auto_dj.domain.dj_planner import (
    MAX_COMBINED_TEXT_CHARS,
    VibeState,
    compute_bass_swap_cutoffs,
    compute_equal_power_gains,
    plan_next_track,
    step_bpm,
)
from ace_auto_dj.domain.lyrics import detect_lyric_style, generate_offline_lyrics

EXPECTED_DURATION_SEC = 90
EXPECTED_TIMESIG = 4
BASS_OPEN_HZ = 20.0
BASS_CUT_HZ = 280.0


class _StubUpstream:
    """In-memory upstream stub for unit testing AutoDjService."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []

    def request(
        self,
        method: str,
        path_and_query: str,
        body: bytes | None = None,
        content_type: str | None = None,
    ) -> ProxyResponse:
        _ = (body, content_type)
        self.calls.append((method, path_and_query))
        return ProxyResponse(
            status=int(HTTPStatus.OK),
            content_type="application/json; charset=utf-8",
            body=b'{"readiness":"ready"}',
        )


def test_parse_keyscale_and_enharmonics() -> None:
    """Enharmonic equivalents and Camelot codes map to the same canonical key."""
    assert parse_keyscale("A minor").code == "8A"
    assert parse_keyscale("8A").keyscale == "A minor"
    assert parse_keyscale("F# major").code == "2B"
    assert parse_keyscale("Gb major").code == "2B"
    assert parse_keyscale("C# minor").code == "12A"
    assert parse_keyscale("Db minor").code == "12A"
    assert parse_keyscale("D major").code == "10B"

    with pytest.raises(ValueError, match="must not be empty"):
        parse_keyscale("")
    with pytest.raises(ValueError, match="Unsupported keyscale"):
        parse_keyscale("H minor")


def test_camelot_transitions_wrap_around_twelve() -> None:
    """Camelot wheel wraps cleanly between 12 and 1 and supports relative shifts."""
    key_12a = parse_keyscale("12A")
    assert choose_next_key(key_12a, "up").code == "1A"
    assert choose_next_key(key_12a, "down").code == "11A"
    assert choose_next_key(key_12a, "relative").code == "12B"
    assert choose_next_key(key_12a, "same").code == "12A"

    for neighbor in compatible_transitions(key_12a):
        assert is_harmonically_compatible(key_12a, neighbor)


def test_step_bpm_ramps_smoothly() -> None:
    """BPM steps toward target by 2-4 BPM when far and snaps when within 4 BPM."""
    cases: tuple[tuple[float | None, int, int], ...] = (
        (None, 124, 124),
        (120, 120, 120),
        (120, 123, 123),
        (120, 140, 124),
        (140, 120, 136),
        (120, 126, 122),
    )
    for current, target, expected in cases:
        assert step_bpm(current, target) == expected


def test_plan_next_track_produces_harmonic_step() -> None:
    """Planned follow-up track stays harmonically compatible with current key."""
    vibe = VibeState(
        caption="Warm deep house instrumental",
        target_bpm=132,
        duration_seconds=EXPECTED_DURATION_SEC,
    )
    plan = plan_next_track(
        current_bpm=122,
        current_keyscale="A minor",
        vibe=vibe,
        track_index=1,
    )
    assert plan.bpm in range(124, 127)
    assert is_harmonically_compatible(parse_keyscale("A minor"), parse_keyscale(plan.keyscale))
    assert plan.duration_seconds == EXPECTED_DURATION_SEC
    assert plan.timesignature == EXPECTED_TIMESIG


def test_equal_power_and_bass_swap_endpoints() -> None:
    """Crossfade gains maintain unit energy and bass-swap flips cutoffs across midpoint."""
    g_a0, g_b0 = compute_equal_power_gains(0.0)
    g_a_mid, g_b_mid = compute_equal_power_gains(0.5)
    g_a1, g_b1 = compute_equal_power_gains(1.0)
    assert math.isclose(g_a0, 1.0, abs_tol=1e-9)
    assert math.isclose(g_b0, 0.0, abs_tol=1e-9)
    assert math.isclose(g_a_mid**2 + g_b_mid**2, 1.0, abs_tol=1e-9)
    assert math.isclose(g_a1, 0.0, abs_tol=1e-9)
    assert math.isclose(g_b1, 1.0, abs_tol=1e-9)

    hp_out_start, hp_in_start = compute_bass_swap_cutoffs(0.1)
    hp_out_end, hp_in_end = compute_bass_swap_cutoffs(0.9)
    assert hp_out_start == BASS_OPEN_HZ
    assert hp_in_start == BASS_CUT_HZ
    assert hp_out_end == BASS_CUT_HZ
    assert hp_in_end == BASS_OPEN_HZ


def test_proxy_path_allowlist_and_service_forwarding() -> None:
    """Only explicit ACE Music endpoints are forwarded; arbitrary paths return 404."""
    assert is_allowed_ace_path("/api/info")
    assert is_allowed_ace_path("/api/sessions")
    assert is_allowed_ace_path("/api/sessions/abc123/events")
    assert is_allowed_ace_path("/api/sessions/abc123/mp3")
    assert is_allowed_ace_path("/api/sessions/abc123/wav")
    assert is_allowed_ace_path("/api/sessions/abc123/stop")
    assert not is_allowed_ace_path("/api/admin/shutdown")
    assert not is_allowed_ace_path("/../etc/passwd")

    stub = _StubUpstream()
    service = AutoDjService(stub)
    ok = service.proxy_ace("GET", "/api/info")
    assert ok.status == HTTPStatus.OK
    assert stub.calls == [("GET", "/api/info")]

    blocked = service.proxy_ace("GET", "/api/secret")
    assert blocked.status == HTTPStatus.NOT_FOUND
    assert len(stub.calls) == 1


class _StubLyricGen:
    """Deterministic stub mimicking an external LLM lyric generator."""

    def generate(
        self,
        caption: str,
        bpm: int,
        keyscale: str,
        duration_seconds: int,
    ) -> str | None:
        _ = (caption, bpm, keyscale, duration_seconds)
        return (
            "[Verse 1]\nNeon skyline humming in the rain\n\n"
            "[Chorus]\nKeep the signal burning bright"
        )


def test_genre_aware_offline_lyrics_vary_and_avoid_repeats() -> None:
    """Offline lyrics match genre archetypes and avoid repeating consecutive tracks."""
    assert detect_lyric_style("Nineties boom bap hip hop") == "hiphop"
    assert detect_lyric_style("Contemporary R&B slow groove") == "soul"
    assert detect_lyric_style("Late-night Tokyo lo-fi chillhop") == "chill"
    assert detect_lyric_style("French nu-disco slap bass") == "groove"
    assert detect_lyric_style("Bright J-Pop chorus") == "pop"
    assert detect_lyric_style("Warm deep house club mix") == "club"

    first_lyrics, first_style = generate_offline_lyrics("Deep house", 122, 90, seed=1)
    assert first_style == "club"
    assert "[Verse 1]" in first_lyrics
    assert "[Chorus]" in first_lyrics

    service = AutoDjService(_StubUpstream())
    a = service.generate_lyrics({"caption": "Deep house", "bpm": 122, "duration": 90})
    b = service.generate_lyrics({"caption": "Deep house", "bpm": 122, "duration": 90})
    assert a["source"] == "offline"
    assert b["source"] == "offline"
    assert a["lyrics"] != b["lyrics"]

    llm_service = AutoDjService(_StubUpstream(), lyric_generator=_StubLyricGen())
    planned = llm_service.plan_next(
        {"caption": "Melodic techno", "target_bpm": 128, "duration": 90, "auto_lyrics": True}
    )
    assert planned["lyrics_source"] == "gemini"
    assert "Neon skyline" in str(planned["lyrics"])


def test_plan_next_rejects_combined_text_over_ace_limit() -> None:
    """Caption plus lyrics exceeding ACE Music's 4096-char limit fails fast in domain."""
    too_long = VibeState(
        caption="Deep house " * 200,
        lyrics="word " * 600,
        target_bpm=122,
        duration_seconds=90,
    )
    assert len(too_long.caption.strip()) + len(too_long.lyrics.strip()) > MAX_COMBINED_TEXT_CHARS
    with pytest.raises(ValueError, match=str(MAX_COMBINED_TEXT_CHARS)):
        plan_next_track(
            current_bpm=None,
            current_keyscale=None,
            vibe=too_long,
            track_index=0,
        )
