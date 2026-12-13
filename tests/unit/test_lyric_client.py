"""Unit tests for Gemini/OpenAI structured lyric and vibe request payloads."""

from __future__ import annotations

import json
import urllib.request
from typing import cast
from unittest.mock import MagicMock, patch

from ace_auto_dj.adapters.lyric_client import (
    DEFAULT_OPENAI_MODEL,
    UrllibGeminiLyricClient,
    UrllibOpenAiLyricClient,
    build_lyric_request,
    build_vibe_request,
    extract_gemini_text,
)

EXPECTED_BPM = 106
EXPECTED_DURATION = 90


def _fake_urlopen(response_body: dict[str, object]) -> MagicMock:
    cm = MagicMock()
    cm.__enter__.return_value.read.return_value = json.dumps(response_body).encode("utf-8")
    return cm


def test_structured_requests_separate_musical_style_from_seed() -> None:
    """System prompt holds rules while user JSON isolates musical_style from lyric_seed."""
    system_prompt, user_json = build_lyric_request(
        "Pocket funk, tight drums",
        EXPECTED_BPM,
        "E minor",
        EXPECTED_DURATION,
        seed_text="背骨を抜いたら立ってられへん",
    )
    assert "exact same language as lyric_seed" in system_prompt
    parsed = cast(dict[str, object], json.loads(user_json))
    assert parsed["musical_style"] == "Pocket funk, tight drums"
    assert parsed["bpm"] == EXPECTED_BPM
    assert parsed["duration_sec"] == EXPECTED_DURATION
    assert parsed["lyric_seed"] == "背骨を抜いたら立ってられへん"

    vibe_sys, vibe_json = build_vibe_request(
        "Deep house", EXPECTED_BPM, "E minor", seed_note="雨の渋谷"
    )
    assert "English" in vibe_sys
    vibe_parsed = cast(dict[str, object], json.loads(vibe_json))
    assert vibe_parsed["idea_seed"] == "雨の渋谷"


def test_gemini_client_sends_system_instruction_and_skips_thought_parts() -> None:
    """Gemini requests omit deprecated sampling params and ignore thought=True parts."""
    captured: list[dict[str, object]] = []

    def fake_open(req: urllib.request.Request, timeout: float = 0.0) -> MagicMock:
        _ = timeout
        assert isinstance(req.data, bytes)
        captured.append(cast(dict[str, object], json.loads(req.data.decode("utf-8"))))
        return _fake_urlopen(
            {
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {"text": "internal thought", "thought": True},
                                {"text": "[Intro]\n\n[Verse 1]\n背骨を抜いたら立ってられへん"},
                            ]
                        }
                    }
                ]
            }
        )

    client = UrllibGeminiLyricClient(api_key="test-key")
    with patch("urllib.request.urlopen", side_effect=fake_open):
        lyrics = client.generate(
            "Pocket funk",
            EXPECTED_BPM,
            "E minor",
            EXPECTED_DURATION,
            seed_text="背骨を抜いたら立ってられへん",
        )
    assert lyrics == "[Intro]\n\n[Verse 1]\n背骨を抜いたら立ってられへん"
    assert "systemInstruction" in captured[0]
    gen_cfg = cast(dict[str, object], captured[0]["generationConfig"])
    assert "temperature" not in gen_cfg
    assert "thinkingConfig" not in gen_cfg
    assert (
        extract_gemini_text(
            {"candidates": [{"content": {"parts": [{"text": "x", "thought": True}]}}]}
        )
        is None
    )


def test_openai_client_sends_system_and_user_json_messages() -> None:
    """OpenAI requests separate system rules from the structured user JSON payload."""
    captured: list[dict[str, object]] = []

    def fake_open(req: urllib.request.Request, timeout: float = 0.0) -> MagicMock:
        _ = timeout
        assert isinstance(req.data, bytes)
        captured.append(cast(dict[str, object], json.loads(req.data.decode("utf-8"))))
        return _fake_urlopen(
            {"choices": [{"message": {"content": "[Intro]\n\n[Verse 1]\n夜のビートに揺られて"}}]}
        )

    client = UrllibOpenAiLyricClient(api_key="test-key")
    with patch("urllib.request.urlopen", side_effect=fake_open):
        lyrics = client.generate(
            "Deep house", EXPECTED_BPM, "E minor", EXPECTED_DURATION, seed_text="夜のビート"
        )
    assert lyrics == "[Intro]\n\n[Verse 1]\n夜のビートに揺られて"
    assert captured[0]["model"] == DEFAULT_OPENAI_MODEL
    assert captured[0]["reasoning_effort"] == "none"
    assert "max_completion_tokens" in captured[0]
    assert "max_tokens" not in captured[0]
    assert "temperature" not in captured[0]
    messages = cast(list[dict[str, object]], captured[0]["messages"])
    assert [m["role"] for m in messages] == ["system", "user"]
    user_payload = cast(dict[str, object], json.loads(str(messages[1]["content"])))
    assert user_payload["lyric_seed"] == "夜のビート"


def test_openai_client_uses_legacy_params_for_non_gpt5_override() -> None:
    """Non-GPT-5 model overrides keep max_tokens and omit reasoning_effort."""
    captured: list[dict[str, object]] = []

    def fake_open(req: urllib.request.Request, timeout: float = 0.0) -> MagicMock:
        _ = timeout
        assert isinstance(req.data, bytes)
        captured.append(cast(dict[str, object], json.loads(req.data.decode("utf-8"))))
        return _fake_urlopen({"choices": [{"message": {"content": "Warm tape chords"}}]})

    client = UrllibOpenAiLyricClient(api_key="test-key", model="gpt-4o-mini")
    with patch("urllib.request.urlopen", side_effect=fake_open):
        vibe = client.generate_vibe("Deep house", EXPECTED_BPM, "E minor")
    assert vibe == "Warm tape chords"
    assert captured[0]["model"] == "gpt-4o-mini"
    assert "max_tokens" in captured[0]
    assert "max_completion_tokens" not in captured[0]
    assert "reasoning_effort" not in captured[0]
