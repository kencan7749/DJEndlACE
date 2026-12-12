"""Optional zero-VRAM Gemini API lyric generator using Python stdlib only."""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from typing import cast

DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"
DEFAULT_GEMINI_TIMEOUT_SECONDS = 6.0


def _extract_candidate_text(raw: object) -> str | None:
    if not isinstance(raw, dict):
        return None
    candidates = cast(dict[str, object], raw).get("candidates")
    if not isinstance(candidates, list) or not candidates:
        return None
    first: object = cast(list[object], candidates)[0]
    content = cast(dict[str, object], first).get("content") if isinstance(first, dict) else None
    parts = cast(dict[str, object], content).get("parts") if isinstance(content, dict) else None
    if not isinstance(parts, list) or not parts:
        return None
    first_part: object = cast(list[object], parts)[0]
    text = cast(dict[str, object], first_part).get("text") if isinstance(first_part, dict) else None
    cleaned = text.strip().strip("`").strip() if isinstance(text, str) else ""
    return cleaned if cleaned else None


class UrllibGeminiLyricClient:
    """Generate fresh song lyrics via Gemini REST API when an API key is configured."""

    def __init__(
        self,
        api_key: str | None = None,
        model: str = DEFAULT_GEMINI_MODEL,
        timeout_seconds: float = DEFAULT_GEMINI_TIMEOUT_SECONDS,
    ) -> None:
        env_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or ""
        self._api_key = (api_key if api_key is not None else env_key).strip()
        self._model = model
        self._timeout_seconds = timeout_seconds

    @property
    def enabled(self) -> bool:
        """Return True when a Gemini API key is available."""
        return bool(self._api_key)

    def generate(
        self,
        caption: str,
        bpm: int,
        keyscale: str,
        duration_seconds: int,
    ) -> str | None:
        """Request bespoke English song lyrics from Gemini Flash, returning None on failure."""
        if not self._api_key:
            return None

        prompt = (
            "Write original, singable English song lyrics matching this musical brief.\n"
            f"Style/Caption: {caption}\n"
            f"Tempo: {bpm} BPM | Key: {keyscale} | Target Length: {duration_seconds} seconds.\n"
            "Rules:\n"
            "- Open with [Intro] and close with [Outro] so DJ crossfades avoid vocal clash.\n"
            "- Use section tags like [Verse 1], [Chorus], [Verse 2].\n"
            "- Match the mood, imagery, and cadence of the genre.\n"
            "- Fit line count to target length (concise for 60-90s, fuller for 120-150s).\n"
            "- Return ONLY the raw lyrics text with no markdown fences, title, or commentary."
        )
        endpoint = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{self._model}:generateContent?key={self._api_key}"
        )
        body = json.dumps(
            {
                "contents": [{"parts": [{"text": prompt}]}],
                "generationConfig": {"temperature": 1.0, "maxOutputTokens": 512},
            }
        ).encode("utf-8")
        req = urllib.request.Request(
            url=endpoint,
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=self._timeout_seconds) as resp:
                raw: object = json.loads(resp.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError):
            return None
        return _extract_candidate_text(raw)
