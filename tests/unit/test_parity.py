"""Golden controls shared by the two-deck mixer and its planner."""

import re
from pathlib import Path

from ace_auto_dj.entrypoints.cli import build_parser

STATIC = Path(__file__).resolve().parents[2] / "src/ace_auto_dj/adapters/static"


def test_mixer_controls() -> None:
    """Preserve slider ranges, defaults and the two live deck bindings."""
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    assert re.findall(
        r'id="([^"]+)"[^>]*type="range"[^>]*min="(\d+)"[^>]*max="(\d+)"[^>]*value="(\d+)"',
        html,
    ) == [
        ("master-volume", "0", "100", "85"),
        ("crossfader", "0", "100", "0"),
        ("crossfade-sec", "4", "18", "10"),
        ("target-bpm", "70", "175", "122"),
        ("track-duration", "60", "150", "90"),
    ]
    assert re.findall(r'<canvas id="([^"]+)"', html) == [
        "deck-A-wave",
        "spectrum-canvas",
        "deck-B-wave",
    ]


def test_deck_and_vocal_controls() -> None:
    """Keep both physical scratchable decks and put vocal choice before optional text."""
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    assert '<html lang="en">' in html
    assert re.findall(r'class="deck-letter">([^<]+)', html) == ["DECK A", "DECK B"]
    assert html.count('class="turntable"') == len(("A", "B"))
    assert 'id="deck-A-vinyl"' in html
    assert 'id="deck-B-vinyl"' in html
    assert 'id="btn-kill-a"' in html
    assert 'id="btn-kill-b"' in html
    for deck in ("A", "B"):
        for suffix in ("play", "cue", "sync", "filter", "pitch", "save"):
            assert f'id="deck-{deck}-{suffix}"' in html
    for summary_id in ("summary-now", "summary-next", "summary-apply"):
        assert f'id="{summary_id}"' in html
    assert ">Change Vibe</button>" in html
    assert ">Queue</button>" in html
    assert ">Play Next</button>" in html
    assert html.index('id="preset-grid"') < html.index("<legend>Vocals</legend>")
    assert html.index('name="voice"') < html.index('id="vibe-caption"')
    assert 'id="vibe-provider"' in html
    assert 'id="lyric-provider"' in html
    assert '<details id="lyrics-details" hidden>' in html


def test_local_server_defaults() -> None:
    """Preserve the default UI and ACE ports and opt-in flags."""
    args = build_parser().parse_args([])
    assert (args.host, args.port, args.ace_url, args.check, args.no_ace, args.no_browser) == (
        None,
        None,
        None,
        False,
        False,
        False,
    )
    assert build_parser().parse_args(["--check"]).check
    assert build_parser().parse_args(["--no-ace"]).no_ace
    assert build_parser().parse_args(["--no-browser"]).no_browser


def test_mixer_stylesheet_is_css() -> None:
    """Catch HTML accidentally written into the linked mixer stylesheet."""
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    css = (STATIC / "styles.css").read_text(encoding="utf-8")
    assert 'rel="stylesheet" href="/static/styles.css"' in html
    assert not re.search(r"<!doctype|</?html\b|</?body\b", css, re.IGNORECASE)
    assert re.search(r"\.console-grid\s*\{[^}]*display:\s*grid", css)
    assert re.search(r"\.turntable\s*\{[^}]*position:\s*relative", css)
    assert css.count("{") == css.count("}")
