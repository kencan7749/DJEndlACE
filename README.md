# DJEndlACE

**Endless Harmonic Auto-DJ powered by local [ACE Music V1 Flash](https://github.com/ace-step/ACE-Step) & Web Audio.**

`DJEndlACE` is a local 2-deck DJ console and endless AI music mixer. It plans harmonic transitions around the Camelot Wheel, steps BPM smoothly, synthesizes upcoming tracks in the background without blocking playback, and gives you tactile hands-on DJ controls directly in the browser.

---

## Features

- **2-Deck Interactive Console (`DECK A` / `DECK B`)**
  - **Vinyl Disc Scratching**: Grab and scrub either loaded platter with real-time forward/reverse audio grains.
  - **Waveform Click-to-Seek**: Jump anywhere in a loaded track; visualizes crossfade zone, active beat loop, and cue point.
  - **Per-Deck Controls**: `PLAY / PAUSE`, `CUE`, `SYNC` & `PITCH (±8%)`, bipolar `FILTER (LPF ↔ HPF)`, beat-synced `LOOP (4 / 8 / 16)`, and one-click `MP3` download.
  - **Previous Track Retention (`PREV`)**: After mixing `Deck A → Deck B`, Deck A retains the previous track until the next generated track finishes loading, so you can blend back or scratch freely.
- **Center Mixer**
  - Live **Master Spectrum**, **Stereo VU Meters**, peak dB readout, and **Mix Countdown**.
  - Interactive **Crossfader** with Equal-Power gain curves, **Auto Bass-Swap EQ (280 Hz)**, and manual **`A LOW CUT` / `B LOW CUT`** kill switches.
- **AI DJ Vibe Steering**
  - Above-the-fold quick bar for **Genre**, **Vocals** (`Yes` / `No` / `Auto`), **Target BPM**, **Track Length**, and unified **`Change Vibe` / `Queue` / `Play Next`** actions.
  - Live **NOW PLAYING / UP NEXT / WHEN EDITS APPLY** status strip and **4,096-character** prompt + lyrics budget indicator.
  - **Zero-VRAM Lyrics**: Genre-aware offline lyric generator with anti-repetition memory, plus optional **Gemini Flash** lyric generation when `GEMINI_API_KEY` is set.
  - **Local Audio Support**: Drag and drop `.mp3` / `.wav` files to mix locally—even when ACE Music is offline.
- **VRAM-Aware Lifecycle**
  - Automatically starts local `acemusic serve` and cleanly stops it on `Ctrl+C` / `SIGTERM`.
  - Preload grace window (8s) avoids wasted GPU generation when steering right after a track starts.
  - Cancels in-flight ACE sessions via `POST /api/sessions/<id>/stop` on `STOP`, `Cancel Gen`, `Play Next`, and tab close—blocking overlapping submissions if the GPU is still busy.

---

## Quick Start

### Prerequisites
- Python 3.12+ and [`uv`](https://docs.astral.sh/uv/)
- Local `acemusic` CLI installed (optional if using `--no-ace` with local audio files)

### Run

```bash
uv run ace-auto-dj
```

Open **http://127.0.0.1:8765** in your browser.

### Options

```bash
# Run without auto-starting local ACE Music (local audio / external server mode)
uv run ace-auto-dj --no-ace

# Point to an external ACE Music server
uv run ace-auto-dj --ace-url http://127.0.0.1:23765

# Custom host and port
uv run ace-auto-dj --host 127.0.0.1 --port 8765

# Health check ACE Music reachability
uv run ace-auto-dj --check
```

### Optional: Gemini Flash Lyrics (Zero Local VRAM)

Set `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) before launching to generate bespoke song lyrics via Gemini Flash instead of the built-in offline generator:

```bash
GEMINI_API_KEY=your_key_here uv run ace-auto-dj
```

---

## Development & Verification

```bash
# Python unit, property, and HTTP runtime tests
uv run pytest

# Browser mixer state-machine tests (Node.js)
node --test tests/runtime/mixer.test.cjs
```

### Architecture

```text
src/ace_auto_dj/
├── domain/        # Pure Camelot wheel, BPM ramp, EQ curves, offline lyrics
├── application/   # AutoDjService facade & validated ACE API allowlist
├── adapters/      # Threaded HTTP server, ACE process lifecycle, Gemini client, Web Audio UI
└── entrypoints/   # CLI (ace-auto-dj)
```
