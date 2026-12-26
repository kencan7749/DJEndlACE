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
    should_include_auto_vocals,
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
    expected_target_bpm = 132
    vibe = VibeState(
        caption="Warm deep house instrumental",
        target_bpm=expected_target_bpm,
        duration_seconds=EXPECTED_DURATION_SEC,
    )
    plan = plan_next_track(
        current_bpm=122,
        current_keyscale="A minor",
        vibe=vibe,
        track_index=1,
    )
    assert plan.bpm == expected_target_bpm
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

    def __init__(
        self,
        name: str = "gemini",
        *,
        enabled: bool = True,
        text: str | None = None,
        fail: bool = False,
    ) -> None:
        self._name = name
        self._enabled = enabled
        self._fail = fail
        self._text = text or (
            "[Verse 1]\nNeon skyline humming in the rain\n\n"
            "[Chorus]\nKeep the signal burning bright"
        )
        self.last_seed_text = ""
        self.last_seed_note = ""
        self.last_error = "HTTP 502" if fail else ""

    @property
    def name(self) -> str:
        return self._name

    @property
    def enabled(self) -> bool:
        return self._enabled

    def generate(
        self,
        caption: str,
        bpm: int,
        keyscale: str,
        duration_seconds: int,
        *,
        seed_text: str = "",
        max_chars: int = 2400,
    ) -> str | None:
        _ = (caption, bpm, keyscale, duration_seconds, max_chars)
        self.last_seed_text = seed_text
        if not self._enabled or self._fail:
            return None
        return self._text

    def generate_vibe(
        self,
        caption: str,
        bpm: int,
        keyscale: str,
        seed_note: str = "",
    ) -> str | None:
        _ = (caption, bpm, keyscale)
        self.last_seed_note = seed_note
        if not self._enabled or self._fail:
            return None
        return f"{self._name} vibe from {seed_note or 'blank'}"


def test_genre_aware_offline_lyrics_vary_and_avoid_repeats() -> None:
    """Offline lyrics match genre archetypes; Auto stays offline; explicit API reflects seed."""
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

    gemini_stub = _StubLyricGen("gemini", text="[Verse 1]\nGemini neon skyline")
    openai_stub = _StubLyricGen("openai", text="[Verse 1]\nOpenAI midnight groove")
    multi_service = AutoDjService(
        _StubUpstream(),
        lyric_generators=(gemini_stub, openai_stub),
    )
    assert multi_service.list_lyric_providers() == {
        "providers": {"offline": True, "gemini": True, "openai": True}
    }

    auto_stays_offline = multi_service.generate_lyrics(
        {"caption": "Deep house", "bpm": 122, "duration": 90, "provider": "auto"}
    )
    assert auto_stays_offline["source"] == "offline"

    auto_vibe_offline = multi_service.generate_vibe(
        {"caption": "Deep house", "bpm": 122, "provider": "auto"}
    )
    assert auto_vibe_offline["source"] == "offline"

    explicit_gemini = multi_service.generate_lyrics(
        {
            "caption": "Melodic techno",
            "bpm": 128,
            "duration": 90,
            "provider": "gemini",
            "seed_lyrics": "rainy Shibuya midnight",
        }
    )
    assert explicit_gemini["source"] == "gemini"
    assert gemini_stub.last_seed_text == "rainy Shibuya midnight"

    explicit_openai_vibe = multi_service.generate_vibe(
        {
            "caption": "Deep house",
            "bpm": 122,
            "provider": "openai",
            "seed_note": "rooftop neon piano",
        }
    )
    assert explicit_openai_vibe["source"] == "openai"
    assert openai_stub.last_seed_note == "rooftop neon piano"
    assert "rooftop neon piano" in explicit_openai_vibe["vibe"]

    long_caption = "Deep house groove " * 210
    bounded = service.generate_lyrics({"caption": long_caption, "bpm": 122, "duration": 90})
    assert len(long_caption.strip()) + len(bounded["lyrics"]) <= MAX_COMBINED_TEXT_CHARS


def test_auto_vocals_history_and_empty_budget_guard() -> None:
    """Vocals=Auto ignores external LLM, uses history, and empty budget raises RuntimeError."""
    service = AutoDjService(_StubUpstream())
    multi_service = AutoDjService(
        _StubUpstream(),
        lyric_generators=(
            _StubLyricGen("gemini", text="[Verse 1]\nGemini neon skyline"),
            _StubLyricGen("openai", text="[Verse 1]\nOpenAI midnight groove"),
        ),
    )

    auto_even = service.plan_next(
        {
            "caption": "Deep house club instrumental",
            "target_bpm": 122,
            "duration": 90,
            "vocal_mode": "auto",
            "track_index": 0,
        }
    )
    auto_odd = service.plan_next(
        {
            "caption": "Deep house club instrumental",
            "target_bpm": 122,
            "duration": 90,
            "vocal_mode": "auto",
            "track_index": 1,
        }
    )
    assert auto_even["lyrics"] == ""
    assert "[Verse 1]" in str(auto_odd["lyrics"])
    assert "instrumental" not in str(auto_odd["caption"]).lower()
    assert "lead vocals" in str(auto_odd["caption"]).lower()

    auto_never_calls_external = multi_service.plan_next(
        {
            "caption": "Deep house",
            "target_bpm": 122,
            "duration": 90,
            "vocal_mode": "auto",
            "lyric_provider": "gemini",
            "track_index": 1,
        }
    )
    assert auto_never_calls_external["lyrics_source"] == "offline"

    failing_service = AutoDjService(
        _StubUpstream(), lyric_generators=(_StubLyricGen("gemini", fail=True),)
    )
    with pytest.raises(RuntimeError, match="HTTP 502"):
        failing_service.generate_lyrics(
            {"caption": "Deep house", "bpm": 122, "duration": 90, "provider": "gemini"}
        )

    assert not should_include_auto_vocals("Deep house", 2, recent_vocals=(True,))
    assert should_include_auto_vocals("Deep house", 4, recent_vocals=(False, False, False))
    assert not should_include_auto_vocals("J-Pop", 3, recent_vocals=(True, True))

    full_caption = "a" * MAX_COMBINED_TEXT_CHARS
    with pytest.raises(RuntimeError, match="No character budget left"):
        service.generate_lyrics({"caption": full_caption, "bpm": 122, "duration": 90})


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


def test_delete_ace_session_validates_id_and_posts_delete_song() -> None:
    """delete_ace_session validates the ID and forwards delete_song to /api/library."""
    expected_ok = 200
    stub = _StubUpstream()
    service = AutoDjService(stub)
    resp = service.delete_ace_session("abc_123-def")
    assert resp.status == expected_ok
    assert stub.calls[-1] == ("POST", "/api/library")
    with pytest.raises(ValueError, match="Invalid session_id"):
        service.delete_ace_session("../etc/passwd")
