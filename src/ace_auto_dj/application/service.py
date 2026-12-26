"""Application service orchestrating DJ planning and validated ACE Music proxying."""

from __future__ import annotations

import json
import re
from collections import deque
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol, cast

from ace_auto_dj.domain.camelot import parse_keyscale
from ace_auto_dj.domain.dj_planner import (
    DEFAULT_BPM,
    DEFAULT_KEYSCALE,
    DJ_PRESETS,
    MAX_COMBINED_TEXT_CHARS,
    VibeState,
    plan_next_track,
    should_include_auto_vocals,
)
from ace_auto_dj.domain.lyrics import (
    detect_lyric_style,
    fit_text_budget,
    generate_offline_lyrics,
    generate_offline_vibe,
)

_SESSION_ID_PATTERN = re.compile(r"^[a-zA-Z0-9_-]+$")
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

    @property
    def name(self) -> str:
        """Short identifier such as 'gemini' or 'openai'."""
        ...

    @property
    def enabled(self) -> bool:
        """Return True if credentials are configured for this provider."""
        ...

    @property
    def last_error(self) -> str:
        """Last failure reason recorded by this provider, or empty string."""
        ...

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
        """Return generated song lyrics or None when unavailable."""
        ...

    def generate_vibe(
        self,
        caption: str,
        bpm: int,
        keyscale: str,
        seed_note: str = "",
    ) -> str | None:
        """Return a concise musical vibe note or None when unavailable."""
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


def _strip_instrumental_cues(caption: str) -> str:
    cleaned = re.sub(r"\binstrumental\b", "", caption, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s+,", ",", cleaned)
    cleaned = re.sub(r",\s*,+", ",", cleaned)
    return cleaned.strip().rstrip(",").strip()


class AutoDjService:
    """Application facade for presets, harmonic planning, lyrics, and ACE API proxying."""

    def __init__(
        self,
        upstream: UpstreamClient,
        lyric_generator: LyricGenerator | None = None,
        lyric_generators: Sequence[LyricGenerator] | None = None,
    ) -> None:
        self._upstream = upstream
        generators: list[LyricGenerator] = []
        if lyric_generators is not None:
            generators.extend(lyric_generators)
        elif lyric_generator is not None:
            generators.append(lyric_generator)
        self._lyric_generators = tuple(generators)
        self._recent_lyric_lines: deque[str] = deque(maxlen=16)
        self._recent_vibe_notes: deque[str] = deque(maxlen=8)

    def list_lyric_providers(self) -> dict[str, object]:
        """Report which lyric providers are configured without exposing credentials."""
        providers: dict[str, bool] = {"offline": True}
        for gen in self._lyric_generators:
            providers[gen.name] = gen.enabled
        return {"providers": providers}

    def _record_lyric_lines(self, lyrics: str) -> None:
        for line in lyrics.splitlines():
            stripped = line.strip()
            if stripped and not stripped.startswith("["):
                self._recent_lyric_lines.append(stripped)

    def _pick_lyric_generators(self, requested: str) -> tuple[LyricGenerator, ...]:
        mode = requested.strip().lower() or "offline"
        if mode in ("auto", "offline"):
            return ()
        return tuple(gen for gen in self._lyric_generators if gen.name == mode)

    def generate_lyrics(self, payload: dict[str, object]) -> dict[str, str]:
        """Generate lyrics via explicit Gemini/OpenAI (raising on failure) or offline."""
        caption = _read_str(payload, "caption", DJ_PRESETS[0].caption).strip()
        if not caption:
            caption = DJ_PRESETS[0].caption
        bpm = _read_int(payload, "target_bpm", _read_int(payload, "bpm", DEFAULT_BPM))
        duration = _read_int(payload, "duration", 90)
        keyscale = _read_str(payload, "keyscale", DEFAULT_KEYSCALE).strip() or DEFAULT_KEYSCALE
        provider = _read_str(payload, "provider", "offline").strip().lower() or "offline"
        seed_lyrics = _read_str(payload, "seed_lyrics", "").strip()
        remaining_budget = max(0, MAX_COMBINED_TEXT_CHARS - len(caption))
        style = detect_lyric_style(caption)

        if provider not in ("auto", "offline"):
            matches = self._pick_lyric_generators(provider)
            if not matches or not matches[0].enabled:
                raise RuntimeError(f"{provider} API key is not configured")
            gen = matches[0]
            llm_lyrics = gen.generate(
                caption=caption,
                bpm=bpm,
                keyscale=keyscale,
                duration_seconds=duration,
                seed_text=seed_lyrics,
                max_chars=remaining_budget,
            )
            if not llm_lyrics or not _has_lyric_words(llm_lyrics):
                detail = gen.last_error or "empty response"
                raise RuntimeError(f"{gen.name} generation failed ({detail})")
            bounded = fit_text_budget(llm_lyrics, remaining_budget)
            if not _has_lyric_words(bounded):
                raise RuntimeError(f"{gen.name} output exceeded remaining character budget")
            self._record_lyric_lines(bounded)
            return {"lyrics": bounded, "source": gen.name, "style": style}

        lyrics, detected = generate_offline_lyrics(
            caption=caption,
            bpm=bpm,
            duration_seconds=duration,
            avoid_snippets=tuple(self._recent_lyric_lines),
        )
        bounded_offline = fit_text_budget(lyrics, remaining_budget)
        if not _has_lyric_words(bounded_offline):
            raise RuntimeError(
                f"No character budget left for lyrics (limit is {MAX_COMBINED_TEXT_CHARS} chars)"
            )
        self._record_lyric_lines(bounded_offline)
        return {"lyrics": bounded_offline, "source": "offline", "style": detected}

    def generate_vibe(self, payload: dict[str, object]) -> dict[str, str]:
        """Generate a vibe note via explicit Gemini/OpenAI (raising on failure) or offline."""
        caption = _read_str(payload, "caption", DJ_PRESETS[0].caption).strip()
        if not caption:
            caption = DJ_PRESETS[0].caption
        bpm = _read_int(payload, "target_bpm", _read_int(payload, "bpm", DEFAULT_BPM))
        keyscale = _read_str(payload, "keyscale", DEFAULT_KEYSCALE).strip() or DEFAULT_KEYSCALE
        provider = _read_str(payload, "provider", "offline").strip().lower() or "offline"
        seed_note = _read_str(payload, "seed_note", "").strip()
        style = detect_lyric_style(caption)

        if provider not in ("auto", "offline"):
            matches = self._pick_lyric_generators(provider)
            if not matches or not matches[0].enabled:
                raise RuntimeError(f"{provider} API key is not configured")
            gen = matches[0]
            llm_vibe = gen.generate_vibe(
                caption=caption,
                bpm=bpm,
                keyscale=keyscale,
                seed_note=seed_note,
            )
            if not llm_vibe or not llm_vibe.strip():
                detail = gen.last_error or "empty response"
                raise RuntimeError(f"{gen.name} generation failed ({detail})")
            cleaned = llm_vibe.strip()
            self._recent_vibe_notes.append(cleaned)
            return {"vibe": cleaned, "source": gen.name, "style": style}

        vibe_note, detected = generate_offline_vibe(
            caption=caption,
            seed_note=seed_note,
            avoid_notes=tuple(self._recent_vibe_notes),
        )
        self._recent_vibe_notes.append(vibe_note)
        return {"vibe": vibe_note, "source": "offline", "style": detected}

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
        vocal_mode = _read_str(payload, "vocal_mode", "").strip().lower()
        lyric_provider = _read_str(payload, "lyric_provider", "offline")
        raw_recent = payload.get("recent_vocals")
        recent_vocals = (
            tuple(bool(v) for v in cast(list[object], raw_recent))
            if isinstance(raw_recent, list)
            else ()
        )

        track_index = _read_int(payload, "track_index", 0)
        raw_caption = _read_str(payload, "caption", DJ_PRESETS[0].caption)
        auto_mix_vocal = (
            vocal_mode == "auto"
            and not _has_lyric_words(raw_lyrics)
            and should_include_auto_vocals(raw_caption, track_index, recent_vocals)
        )
        if auto_mix_vocal:
            base = _strip_instrumental_cues(raw_caption)
            raw_caption = (
                f"{base}, English lead vocals, clear voice up front from the first verse"
                if base
                else "English lead vocals, clear voice up front from the first verse"
            )

        vibe = VibeState(
            caption=raw_caption,
            lyrics=raw_lyrics,
            target_bpm=_read_int(payload, "target_bpm", DEFAULT_BPM),
            duration_seconds=_read_int(payload, "duration", 90),
            timesignature=_read_int(payload, "timesignature", 4),
            preferred_keyscale=preferred_keyscale,
        )

        plan = plan_next_track(
            current_bpm=current_bpm,
            current_keyscale=current_keyscale,
            vibe=vibe,
            track_index=track_index,
        )
        final_lyrics = plan.lyrics
        lyrics_source = "custom" if _has_lyric_words(final_lyrics) else "none"
        if (auto_lyrics or auto_mix_vocal) and not _has_lyric_words(final_lyrics):
            effective_provider = "offline" if vocal_mode == "auto" else lyric_provider
            try:
                generated = self.generate_lyrics(
                    {
                        "caption": plan.caption,
                        "bpm": plan.bpm,
                        "keyscale": plan.keyscale,
                        "duration": plan.duration_seconds,
                        "provider": effective_provider,
                    }
                )
            except RuntimeError:
                try:
                    generated = self.generate_lyrics(
                        {
                            "caption": plan.caption,
                            "bpm": plan.bpm,
                            "keyscale": plan.keyscale,
                            "duration": plan.duration_seconds,
                            "provider": "offline",
                        }
                    )
                except RuntimeError:
                    generated = {"lyrics": "", "source": "none"}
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

    def delete_ace_session(self, session_id: str) -> ProxyResponse:
        """Delete a single DJEndlACE-created song from ACE Music's library."""
        cleaned = session_id.strip()
        if not cleaned or not _SESSION_ID_PATTERN.match(cleaned):
            msg = f"Invalid session_id: {session_id!r}"
            raise ValueError(msg)
        payload = json.dumps({"action": "delete_song", "id": cleaned}).encode("utf-8")
        return self._upstream.request(
            method="POST",
            path_and_query="/api/library",
            body=payload,
            content_type="application/json",
        )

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
