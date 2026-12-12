# DJEndlACE

**Let AI play the set. Take the decks whenever you want.**

Local 2-deck endless AI DJ powered by [ACE Music V1 Flash](https://github.com/ACE-Music/ACE-Music-V1-Flash) and Web Audio.

![DJEndlACE crossfades from Night Transit on Deck A to Amber Skyline on Deck B. The bass switches decks halfway through.](docs/crossfade.gif)

*Screen recording with two local WAV files (no sound). Watch the center fader during the six-second mix. At the halfway point, the bass moves to Deck B.*

[Requirements](#requirements) · [Generate a set](#generate-a-set) · [Try without models](#try-without-models) · [Take the decks](#take-the-decks) · [Troubleshooting](#troubleshooting)

## Requirements

| Mode | Hardware / Runtime |
| --- | --- |
| **AI Auto-DJ (ACE Music)** | Apple Silicon Mac with **16 GB+ unified memory** (runs MLX 4-bit in `--staged` mode on 16 GB) or a GPU supported by [ACE Music V1 Flash](https://github.com/ACE-Music/ACE-Music-V1-Flash/blob/main/docs/INSTALL.md), plus Python 3.12+, [uv](https://docs.astral.sh/uv/), and a Web Audio browser |
| **Local tracks only (`--no-ace`)** | Any machine with Python 3.12+, `uv`, and a modern browser (no GPU or model download required) |
| **Optional Gemini lyrics** | `GEMINI_API_KEY` or `GOOGLE_API_KEY` (uses Gemini Flash over HTTP, **0 local VRAM**) |

## Generate a set

Install the [ACE Music CLI](https://github.com/ACE-Music/ACE-Music-V1-Flash/blob/main/docs/INSTALL.md) for your hardware, then run:

```bash
git clone https://github.com/kencan7749/DJEndlACE.git
cd DJEndlACE
uv run djendlace
```

Open [127.0.0.1:8765](http://127.0.0.1:8765) while the models warm up. DJEndlACE starts ACE Music on port `23765` if the default port is free, or reuses an existing service. **Ctrl+C** shuts down only the service it started.

### A first set to try

1. Choose any genre and vocal setting, then press **START AUTO-DJ** once ACE shows **Ready**. Playback begins as soon as the opening track finishes generating, and the next track prepares in the background.
2. While it plays, steer the set by picking a new genre or BPM and clicking **Change Vibe** (for upcoming tracks) or **Play Next** (to override the next track immediately).
3. Grab the crossfader, scratch either vinyl, sweep the **FILTER**, or hit a beat **LOOP** whenever you want to take over. When you're done, the auto-mix keeps going seamlessly.

The planner moves toward the target tempo by up to 4 BPM per generated track and chooses compatible keys on the Camelot wheel. A jump from 122 to 88 BPM takes several tracks. The generated audio can vary from the plan.

## Try without models

Want to test the mixer before installing ACE Music? Bring two MP3 or WAV files and start with `--no-ace`:

```bash
uv run djendlace --no-ace
```

1. Open [127.0.0.1:8765](http://127.0.0.1:8765) and drop both files into **Queue & Local Audio**. The browser decodes them locally.
2. Set **AUTO CROSSFADE** to **6s**, leave **Auto Bass-Swap** on and click **START AUTO-DJ**.
3. Deck A plays first. Let it reach the last six seconds for the automatic mix shown above, or press **MIX NOW** once Deck B shows **CUED**.

The `--no-ace` flag skips model startup. If an ACE service is already running, the console can still connect to it.

## Take the decks

| What you want | Control | What happens |
| --- | --- | --- |
| Change the direction of the set | **Change Vibe** | Updates future automatic requests. Keeps queued tracks in order. |
| Add a one-off request | **Queue** | Appends a snapshot of your settings to the queue. |
| Choose the very next track | **Play Next** | Replaces the upcoming selection. If generation is underway, requests cancellation first. |
| Start the transition now | **Mix Now** | Crossfades to the cued deck. |
| Bring the last track back | **PREV** | The outgoing deck keeps the previous track until the next one loads. |

**On each deck**, drag the vinyl to scratch or click the waveform to seek. Use **CUE**, **SYNC**, **PITCH** (±8%), **FILTER** and 4-, 8- or 16-beat loops to shape the mix. The **MP3** link saves a generated track.

**In the center**, the crossfader uses equal-power gain curves. Halfway through a fade, both decks are at about 71% gain. Auto Bass-Swap rolls the bass out of one deck as it brings it back on the other. Use **A LOW CUT** or **B LOW CUT** for manual control.

## Lyrics and privacy

With **Vocals → Yes**, blank lyrics use the built-in genre-aware English lyric writer. It runs locally without loading another language model. Choose **No** for an instrumental. The combined prompt and lyrics budget is 4,096 characters.

If `GEMINI_API_KEY` or `GOOGLE_API_KEY` is set in the server environment, automatic lyric requests can send the caption, tempo, key and duration to Google Gemini. The offline writer handles failed requests. Leave both variables unset to keep lyric writing local.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| **START AUTO-DJ** is disabled | Check the ACE status. While it warms up or handles another job, you can queue a local file first. |
| The console opens but ACE is offline | Run `uv run djendlace --check` in a second terminal. This checks reachability. The console shows model readiness. Confirm `acemusic` is on your PATH. |
| There is a gap between tracks | Generation can take longer than playback. Try **Prep Now** during the countdown, or queue a local track. |
| The default UI port is taken | Start with `uv run djendlace --port 8766` and open [port 8766](http://127.0.0.1:8766). |

For a separately managed ACE service, use `uv run djendlace --no-ace --ace-url http://127.0.0.1:23765`. Keep the console on loopback unless you have secured access to the proxy.

## Development

```bash
uv run pytest
node --test tests/runtime/mixer.test.cjs
```

The Python suite includes HTTP tests that bind to loopback. The Node.js suite uses simulated Web Audio and ACE responses. Neither measures real-world generation speed or audio quality.

See the [feature map](docs/feature-map.md) for implementation and test coverage, the [Web Audio mixer](src/ace_auto_dj/adapters/static/app.js) for playback, and the [domain logic](src/ace_auto_dj/domain/) for harmonic planning and lyrics.
