"""Application service orchestrating DJ planning and validated ACE Music proxying."""

from __future__ import annotations

import json
import re
from collections import deque
from dataclasses import dataclass
from typing import Protocol

from ace_auto_dj.domain.camelot import parse_keyscale
from ace_auto_dj.domain.dj_planner import (
    DEFAULT_BPM,
    DEFAULT_KEYSCALE,
    DJ_PRESETS,
    VibeState,
    plan_next_track,
)
from ace_auto_dj.domain.lyrics import detect_lyric_style, generate_offline_lyrics

_ALLOWED_API_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"^/api/info$"),
    re.compile(r"^/api/sessions$"),
    re.compile(r"^/api/sessions/[a-zA-Z0-9_-]+$"),
    re.compile(r"^/api/sessions/[a-zA-Z0-9_-]+/(events|mp3|wav|cover|stop)$"),
)


@dataclass(frozen=True)
class ProxyResponse:
    """Normalized HTTP response returned by an upstream ACE Music client."""

    status: int
    content_type: str
    body: bytes


class UpstreamClient(Protocol):
    """Protocol for making HTTP requests to the local ACE Music V1 Flash server."""

    def request(
        self,
        method: str,
        path_and_query: str,
        body: bytes | None = None,
        content_type: str | None = None,
    ) -> ProxyResponse:
        """Forward a single HTTP request to ACE Music."""
        ...


class LyricGenerator(Protocol):
    """Protocol for optional LLM-backed song lyric generation."""

    def generate(
        self,
        caption: str,
        bpm: int,
        keyscale: str,
        duration_seconds: int,
    ) -> str | None:
        """Return generated song lyrics or None when unavailable."""
        ...


def is_allowed_ace_path(api_path: str) -> bool:
    """Return True if api_path matches one of the permitted ACE Music API routes."""
    return any(pattern.match(api_path) is not None for pattern in _ALLOWED_API_PATTERNS)


def _read_optional_float(payload: dict[str, object], key: str) -> float | None:
    value = payload.get(key)
    if value is None:
        return None
    if isinstance(value, bool):
        raise TypeError(f"{key} must be a number")
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str) and value.strip():
        return float(value)
    return None


def _read_int(payload: dict[str, object], key: str, default: int) -> int:
    value = payload.get(key)
    if value is None:
        return default
    if isinstance(value, bool):
        raise TypeError(f"{key} must be an integer")
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return round(value)
    if isinstance(value, str) and value.strip():
        return round(float(value))
    return default


def _read_str(payload: dict[str, object], key: str, default: str = "") -> str:
    value = payload.get(key)
    if value is None:
        return default
    if isinstance(value, str):
        return value
    return str(value)


def _read_bool(payload: dict[str, object], key: str, default: bool = False) -> bool:
    value = payload.get(key)
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    return default


def _has_lyric_words(lyrics: str) -> bool:
    return bool(re.sub(r"\[[^\]]*\]", " ", lyrics).strip())


class AutoDjService:
    """Application facade for presets, harmonic planning, lyrics, and ACE API proxying."""

    def __init__(
        self,
        upstream: UpstreamClient,
        lyric_generator: LyricGenerator | None = None,
    ) -> None:
        self._upstream = upstream
        self._lyric_generator = lyric_generator
        self._recent_lyric_lines: deque[str] = deque(maxlen=16)

    def _record_lyric_lines(self, lyrics: str) -> None:
        for line in lyrics.splitlines():
            stripped = line.strip()
            if stripped and not stripped.startswith("["):
                self._recent_lyric_lines.append(stripped)

    def generate_lyrics(self, payload: dict[str, object]) -> dict[str, str]:
        """Generate fresh English lyrics using Gemini when configured, else genre-aware offline."""
        caption = _read_str(payload, "caption", DJ_PRESETS[0].caption).strip()
        if not caption:
            caption = DJ_PRESETS[0].caption
        bpm = _read_int(payload, "target_bpm", _read_int(payload, "bpm", DEFAULT_BPM))
        duration = _read_int(payload, "duration", 90)
        keyscale = _read_str(payload, "keyscale", DEFAULT_KEYSCALE).strip() or DEFAULT_KEYSCALE
        style = detect_lyric_style(caption)

        if self._lyric_generator is not None:
            llm_lyrics = self._lyric_generator.generate(
                caption=caption,
                bpm=bpm,
                keyscale=keyscale,
                duration_seconds=duration,
            )
            if llm_lyrics and _has_lyric_words(llm_lyrics):
                self._record_lyric_lines(llm_lyrics)
                return {"lyrics": llm_lyrics, "source": "gemini", "style": style}

        lyrics, detected = generate_offline_lyrics(
            caption=caption,
            bpm=bpm,
            duration_seconds=duration,
            avoid_snippets=tuple(self._recent_lyric_lines),
        )
        self._record_lyric_lines(lyrics)
        return {"lyrics": lyrics, "source": "offline", "style": detected}

    def list_presets(self) -> list[dict[str, object]]:
        """Serialize all built-in DJ Vibe Steering presets for the web UI."""
        return [
            {
                "id": preset.id,
                "name": preset.name,
                "caption": preset.caption,
                "default_bpm": preset.default_bpm,
                "default_keyscale": preset.default_keyscale,
                "camelot": parse_keyscale(preset.default_keyscale).code,
                "vibe_tags": list(preset.vibe_tags),
            }
            for preset in DJ_PRESETS
        ]

    def plan_next(self, payload: dict[str, object]) -> dict[str, object]:
        """Compute the next harmonic track plan from UI Vibe Steering parameters."""
        current_bpm = _read_optional_float(payload, "current_bpm")
        current_keyscale_raw = _read_str(payload, "current_keyscale", "").strip()
        current_keyscale = current_keyscale_raw if current_keyscale_raw else None
        preferred_keyscale_raw = _read_str(payload, "preferred_keyscale", "").strip()
        preferred_keyscale = preferred_keyscale_raw if preferred_keyscale_raw else None

        raw_lyrics = _read_str(payload, "lyrics", "")
        auto_lyrics = _read_bool(payload, "auto_lyrics", False)

        vibe = VibeState(
            caption=_read_str(payload, "caption", DJ_PRESETS[0].caption),
            lyrics=raw_lyrics,
            target_bpm=_read_int(payload, "target_bpm", DEFAULT_BPM),
            duration_seconds=_read_int(payload, "duration", 90),
            timesignature=_read_int(payload, "timesignature", 4),
            preferred_keyscale=preferred_keyscale,
        )
        track_index = _read_int(payload, "track_index", 0)

        plan = plan_next_track(
            current_bpm=current_bpm,
            current_keyscale=current_keyscale,
            vibe=vibe,
            track_index=track_index,
        )
        final_lyrics = plan.lyrics
        lyrics_source = "custom" if _has_lyric_words(final_lyrics) else "none"
        if auto_lyrics and not _has_lyric_words(final_lyrics):
            generated = self.generate_lyrics(
                {
                    "caption": plan.caption,
                    "bpm": plan.bpm,
                    "keyscale": plan.keyscale,
                    "duration": plan.duration_seconds,
                }
            )
            final_lyrics = generated["lyrics"]
            lyrics_source = generated["source"]

        return {
            "caption": plan.caption,
            "lyrics": final_lyrics,
            "lyrics_source": lyrics_source,
            "bpm": plan.bpm,
            "keyscale": plan.keyscale,
            "camelot": plan.camelot,
            "duration": plan.duration_seconds,
            "timesignature": plan.timesignature,
            "transition_label": plan.transition_label,
        }

    def resolve_camelot(self, keyscale: str) -> dict[str, str]:
        """Convert any supported keyscale string into canonical keyscale and Camelot code."""
        parsed = parse_keyscale(keyscale)
        return {"keyscale": parsed.keyscale, "camelot": parsed.code}

    def proxy_ace(
        self,
        method: str,
        api_path: str,
        query: str = "",
        body: bytes | None = None,
        content_type: str | None = None,
    ) -> ProxyResponse:
        """Validate the ACE Music route and forward the request upstream."""
        if not is_allowed_ace_path(api_path):
            error_body = json.dumps({"error": f"Disallowed ACE API path: {api_path}"}).encode(
                "utf-8"
            )
            return ProxyResponse(
                status=404,
                content_type="application/json; charset=utf-8",
                body=error_body,
            )

        path_and_query = f"{api_path}?{query}" if query else api_path
        return self._upstream.request(
            method=method,
            path_and_query=path_and_query,
            body=body,
            content_type=content_type,
        )
