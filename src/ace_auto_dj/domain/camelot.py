"""Camelot Wheel harmonic key mapping and transition rules."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

CamelotMode = Literal["A", "B"]
TransitionMove = Literal["same", "up", "down", "relative"]

_CAMELOT_MINOR: dict[int, str] = {
    1: "Ab minor",
    2: "Eb minor",
    3: "Bb minor",
    4: "F minor",
    5: "C minor",
    6: "G minor",
    7: "D minor",
    8: "A minor",
    9: "E minor",
    10: "B minor",
    11: "F# minor",
    12: "Db minor",
}

_CAMELOT_MAJOR: dict[int, str] = {
    1: "B major",
    2: "F# major",
    3: "Db major",
    4: "Ab major",
    5: "Eb major",
    6: "Bb major",
    7: "F major",
    8: "C major",
    9: "G major",
    10: "D major",
    11: "A major",
    12: "E major",
}

_MINOR_NOTE_TO_NUM: dict[str, int] = {
    "ab": 1,
    "g#": 1,
    "eb": 2,
    "d#": 2,
    "bb": 3,
    "a#": 3,
    "f": 4,
    "e#": 4,
    "c": 5,
    "b#": 5,
    "g": 6,
    "d": 7,
    "a": 8,
    "e": 9,
    "fb": 9,
    "b": 10,
    "cb": 10,
    "f#": 11,
    "gb": 11,
    "c#": 12,
    "db": 12,
}

_MAJOR_NOTE_TO_NUM: dict[str, int] = {
    "b": 1,
    "cb": 1,
    "f#": 2,
    "gb": 2,
    "db": 3,
    "c#": 3,
    "ab": 4,
    "g#": 4,
    "eb": 5,
    "d#": 5,
    "bb": 6,
    "a#": 6,
    "f": 7,
    "e#": 7,
    "c": 8,
    "b#": 8,
    "g": 9,
    "d": 10,
    "a": 11,
    "e": 12,
    "fb": 12,
}

_CAMELOT_CODE_RE = re.compile(r"^\s*(1[0-2]|[1-9])\s*([abAB])\s*$")
_KEYSCALE_RE = re.compile(
    r"^\s*([a-gA-G])\s*([#b♯♭]?)\s*(minor|major|min|maj|m)?\s*$",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class CamelotKey:
    """Canonical representation of a musical key on the Camelot Wheel."""

    number: int
    mode: CamelotMode
    keyscale: str

    @property
    def code(self) -> str:
        """Return Camelot notation such as '8A' or '10B'."""
        return f"{self.number}{self.mode}"


def from_camelot(number: int, mode: CamelotMode) -> CamelotKey:
    """Construct a CamelotKey from a wheel number (1-12) and mode ('A' or 'B')."""
    wrapped = ((number - 1) % 12) + 1
    keyscale = _CAMELOT_MINOR[wrapped] if mode == "A" else _CAMELOT_MAJOR[wrapped]
    return CamelotKey(number=wrapped, mode=mode, keyscale=keyscale)


def parse_keyscale(raw: str) -> CamelotKey:
    """Parse a keyscale string (e.g. 'A minor', 'F# major', '8A') into a CamelotKey."""
    text = raw.strip()
    if not text:
        raise ValueError("keyscale must not be empty")

    camelot_match = _CAMELOT_CODE_RE.match(text)
    if camelot_match:
        num = int(camelot_match.group(1))
        mode: CamelotMode = "A" if camelot_match.group(2).upper() == "A" else "B"
        return from_camelot(num, mode)

    key_match = _KEYSCALE_RE.match(text)
    if not key_match:
        raise ValueError(f"Unsupported keyscale format: {raw!r}")

    letter = key_match.group(1).lower()
    accidental = key_match.group(2).replace("♯", "#").replace("♭", "b")
    quality = (key_match.group(3) or "major").lower()
    note = f"{letter}{accidental}"

    is_minor = quality in ("minor", "min", "m")
    if is_minor:
        num = _MINOR_NOTE_TO_NUM.get(note)
        if num is None:
            raise ValueError(f"Unsupported minor root note: {raw!r}")
        return from_camelot(num, "A")

    num = _MAJOR_NOTE_TO_NUM.get(note)
    if num is None:
        raise ValueError(f"Unsupported major root note: {raw!r}")
    return from_camelot(num, "B")


def compatible_transitions(
    current: CamelotKey,
) -> tuple[CamelotKey, CamelotKey, CamelotKey, CamelotKey]:
    """Return the four Camelot-compatible keys: same, +1, -1, and relative."""
    same = current
    up = from_camelot(current.number + 1, current.mode)
    down = from_camelot(current.number - 1, current.mode)
    other_mode: CamelotMode = "B" if current.mode == "A" else "A"
    relative = from_camelot(current.number, other_mode)
    return (same, up, down, relative)


def choose_next_key(current: CamelotKey, move: TransitionMove) -> CamelotKey:
    """Apply a specific Camelot harmonic transition move."""
    same, up, down, relative = compatible_transitions(current)
    if move == "same":
        return same
    if move == "up":
        return up
    if move == "down":
        return down
    return relative


def is_harmonically_compatible(first: CamelotKey, second: CamelotKey) -> bool:
    """Return True if two Camelot keys can be mixed harmonically."""
    if first.mode == second.mode:
        diff = (second.number - first.number) % 12
        return diff in (0, 1, 11)
    return first.number == second.number
