"""Optional zero-VRAM Gemini and OpenAI API lyric and vibe generators using stdlib only."""

from __future__ import annotations

import json
import logging
import os
import urllib.error
import urllib.request
from typing import cast

DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
DEFAULT_OPENAI_MODEL = "gpt-5.4-nano"
DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1"
DEFAULT_LYRIC_TIMEOUT_SECONDS = 15.0
SHORT_TRACK_DURATION_SEC = 95

_LYRIC_SYSTEM_PROMPT = (
    "You are a songwriter for a live DJ mixer. The user message is JSON with "
    "musical_style, bpm, keyscale, duration_sec, max_chars, and optional lyric_seed.\n"
    "Rules:\n"
    "- Write original, singable lyrics matching the mood and cadence of musical_style.\n"
    "- If lyric_seed is non-empty, write the entire song in the exact same language as "
    "lyric_seed (use musical_style only for instrumentation/mood, not language). "
    "If lyric_seed is empty, write in English.\n"
    "- Open with an empty [Intro] tag and close with an empty [Outro] tag "
    "(no sung words inside [Intro] or [Outro]) for clean DJ crossfades.\n"
    "- Use section tags like [Verse 1], [Chorus], [Verse 2].\n"
    "- Keep total output strictly under max_chars.\n"
    "- Never include translations, romaji, markdown fences, or commentary. Output raw lyrics only."
)

_VIBE_SYSTEM_PROMPT = (
    "You write concise English audio production cues for an AI music generator. "
    "The user message is JSON with base_style, bpm, keyscale, and optional idea_seed.\n"
    "Rules:\n"
    "- Return one plain-text English line (12-24 words, strictly under 180 characters) "
    "describing atmosphere, key instruments, and groove texture.\n"
    "- If idea_seed is non-empty, adapt its mood and imagery into English musical cues.\n"
    "- Return only the single line with no quotes, bullets, or commentary."
)


def build_lyric_request(
    caption: str,
    bpm: int,
    keyscale: str,
    duration_seconds: int,
    *,
    seed_text: str = "",
    max_chars: int = 2400,
) -> tuple[str, str]:
    """Return (system_instruction, structured_user_json) for lyric generation."""
    safe_chars = max(
        120, min(max_chars, 1400 if duration_seconds <= SHORT_TRACK_DURATION_SEC else 2000)
    )
    payload: dict[str, object] = {
        "musical_style": caption[:800],
        "bpm": bpm,
        "keyscale": keyscale,
        "duration_sec": duration_seconds,
        "max_chars": safe_chars,
        "lyric_seed": seed_text.strip()[:1200],
    }
    return (_LYRIC_SYSTEM_PROMPT, json.dumps(payload, ensure_ascii=False))


def build_vibe_request(
    caption: str,
    bpm: int,
    keyscale: str,
    *,
    seed_note: str = "",
) -> tuple[str, str]:
    """Return (system_instruction, structured_user_json) for custom vibe generation."""
    payload: dict[str, object] = {
        "base_style": caption[:400],
        "bpm": bpm,
        "keyscale": keyscale,
        "idea_seed": seed_note.strip()[:500],
    }
    return (_VIBE_SYSTEM_PROMPT, json.dumps(payload, ensure_ascii=False))


def _clean_text(text: object) -> str | None:
    cleaned = text.strip().strip("`").strip() if isinstance(text, str) else ""
    return cleaned if cleaned else None


def extract_gemini_text(raw: object) -> str | None:
    """Extract non-thought text parts from a Gemini generateContent response."""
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
    chunks: list[str] = []
    for part in cast(list[object], parts):
        if not isinstance(part, dict):
            continue
        part_dict = cast(dict[str, object], part)
        if part_dict.get("thought") is True:
            continue
        text = part_dict.get("text")
        if isinstance(text, str) and text.strip():
            chunks.append(text)
    return _clean_text("\n".join(chunks))


def extract_openai_text(raw: object) -> str | None:
    """Extract assistant message text from an OpenAI chat completion response."""
    if not isinstance(raw, dict):
        return None
    choices = cast(dict[str, object], raw).get("choices")
    if not isinstance(choices, list) or not choices:
        return None
    first: object = cast(list[object], choices)[0]
    message = cast(dict[str, object], first).get("message") if isinstance(first, dict) else None
    text = cast(dict[str, object], message).get("content") if isinstance(message, dict) else None
    return _clean_text(text)


def _extract_error_message(raw_bytes: bytes) -> str:
    try:
        parsed = json.loads(raw_bytes.decode("utf-8", errors="replace"))
        if isinstance(parsed, dict):
            err = cast(dict[str, object], parsed).get("error")
            if isinstance(err, dict):
                msg = cast(dict[str, object], err).get("message")
                if isinstance(msg, str) and msg.strip():
                    return msg.strip()[:160]
    except json.JSONDecodeError:
        pass
    return raw_bytes.decode("utf-8", errors="replace").strip()[:160]


def _post_json(
    url: str,
    payload: dict[str, object],
    headers: dict[str, str],
    timeout_seconds: float,
) -> tuple[object | None, str]:
    req = urllib.request.Request(
        url=url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json", **headers},
        method="POST",
    )
    safe_url = url.split("?", maxsplit=1)[0]
    try:
        with urllib.request.urlopen(req, timeout=timeout_seconds) as resp:
            return (cast(object, json.loads(resp.read().decode("utf-8"))), "")
    except urllib.error.HTTPError as err:
        detail = _extract_error_message(err.read())
        msg = f"HTTP {err.code}: {detail}" if detail else f"HTTP {err.code}"
        logging.warning("Lyric API %s for %s", msg, safe_url)
        return (None, msg)
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError) as err:
        msg = str(err)
        logging.warning("Lyric API error for %s: %s", safe_url, msg)
        return (None, msg)


class UrllibGeminiLyricClient:
    """Generate song lyrics and vibe notes via Gemini REST API when configured."""

    name = "gemini"

    def __init__(
        self,
        api_key: str | None = None,
        model: str | None = None,
        timeout_seconds: float = DEFAULT_LYRIC_TIMEOUT_SECONDS,
    ) -> None:
        env_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or ""
        self._api_key = (api_key if api_key is not None else env_key).strip()
        self._model = (
            model or os.environ.get("GEMINI_LYRIC_MODEL") or DEFAULT_GEMINI_MODEL
        ).strip()
        self._timeout_seconds = timeout_seconds
        self.last_error = ""

    @property
    def enabled(self) -> bool:
        """Return True when a Gemini API key is available."""
        return bool(self._api_key)

    def _call(self, system_prompt: str, user_payload: str, max_tokens: int) -> str | None:
        if not self._api_key:
            self.last_error = "GEMINI_API_KEY not set"
            return None
        endpoint = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{self._model}:generateContent?key={self._api_key}"
        )
        raw, err = _post_json(
            url=endpoint,
            payload={
                "systemInstruction": {"parts": [{"text": system_prompt}]},
                "contents": [{"role": "user", "parts": [{"text": user_payload}]}],
                "generationConfig": {"maxOutputTokens": max_tokens},
            },
            headers={},
            timeout_seconds=self._timeout_seconds,
        )
        self.last_error = err
        text = extract_gemini_text(raw)
        if text is None and not self.last_error:
            self.last_error = "empty response"
        return text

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
        """Request bespoke song lyrics from Gemini Flash, returning None on failure."""
        system_prompt, user_json = build_lyric_request(
            caption, bpm, keyscale, duration_seconds, seed_text=seed_text, max_chars=max_chars
        )
        token_cap = max(256, min(1024, max_chars))
        return self._call(system_prompt, user_json, max_tokens=token_cap)

    def generate_vibe(
        self,
        caption: str,
        bpm: int,
        keyscale: str,
        seed_note: str = "",
    ) -> str | None:
        """Request a concise musical vibe note from Gemini Flash-Lite, returning None on failure."""
        system_prompt, user_json = build_vibe_request(caption, bpm, keyscale, seed_note=seed_note)
        return self._call(system_prompt, user_json, max_tokens=256)


def _uses_reasoning_chat_params(model: str) -> bool:
    lowered = model.strip().lower()
    return lowered.startswith(("gpt-5", "o1", "o3", "o4"))


def _build_openai_payload(
    model: str,
    system_prompt: str,
    user_payload: str,
    max_tokens: int,
) -> dict[str, object]:
    payload: dict[str, object] = {
        "model": model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_payload},
        ],
    }
    if _uses_reasoning_chat_params(model):
        payload["max_completion_tokens"] = max_tokens
        if model.strip().lower().startswith("gpt-5"):
            payload["reasoning_effort"] = "none"
    else:
        payload["temperature"] = 1.0
        payload["max_tokens"] = max_tokens
    return payload


class UrllibOpenAiLyricClient:
    """Generate song lyrics and vibe notes via OpenAI Chat Completions API when configured."""

    name = "openai"

    def __init__(
        self,
        api_key: str | None = None,
        model: str | None = None,
        base_url: str | None = None,
        timeout_seconds: float = DEFAULT_LYRIC_TIMEOUT_SECONDS,
    ) -> None:
        env_key = os.environ.get("OPENAI_API_KEY") or ""
        self._api_key = (api_key if api_key is not None else env_key).strip()
        self._model = (
            model or os.environ.get("OPENAI_LYRIC_MODEL") or DEFAULT_OPENAI_MODEL
        ).strip()
        self._base_url = (
            base_url or os.environ.get("OPENAI_BASE_URL") or DEFAULT_OPENAI_BASE_URL
        ).rstrip("/")
        self._timeout_seconds = timeout_seconds
        self.last_error = ""

    @property
    def enabled(self) -> bool:
        """Return True when an OpenAI API key is available."""
        return bool(self._api_key)

    def _call(self, system_prompt: str, user_payload: str, max_tokens: int) -> str | None:
        if not self._api_key:
            self.last_error = "OPENAI_API_KEY not set"
            return None
        raw, err = _post_json(
            url=f"{self._base_url}/chat/completions",
            payload=_build_openai_payload(self._model, system_prompt, user_payload, max_tokens),
            headers={"Authorization": f"Bearer {self._api_key}"},
            timeout_seconds=self._timeout_seconds,
        )
        self.last_error = err
        text = extract_openai_text(raw)
        if text is None and not self.last_error:
            self.last_error = "empty response"
        return text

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
        """Request bespoke song lyrics from OpenAI, returning None on failure."""
        system_prompt, user_json = build_lyric_request(
            caption, bpm, keyscale, duration_seconds, seed_text=seed_text, max_chars=max_chars
        )
        token_cap = max(256, min(1024, max_chars))
        return self._call(system_prompt, user_json, max_tokens=token_cap)

    def generate_vibe(
        self,
        caption: str,
        bpm: int,
        keyscale: str,
        seed_note: str = "",
    ) -> str | None:
        """Request a concise musical vibe note from OpenAI, returning None on failure."""
        system_prompt, user_json = build_vibe_request(caption, bpm, keyscale, seed_note=seed_note)
        return self._call(system_prompt, user_json, max_tokens=160)
