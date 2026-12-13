"""Genre-aware procedural English lyric generator with anti-repetition memory."""

from __future__ import annotations

import random
import re
from dataclasses import dataclass

LyricsStyle = str

_VERSE2_MIN_BEATS = 100
_PRE_CHORUS_MIN_BEATS = 120
_FINAL_CHORUS_MIN_BEATS = 140
_BRIDGE_MIN_BEATS = 165

_STYLE_KEYWORDS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("hiphop", ("hip hop", "hip-hop", "boom bap", "rap", "trap", "808", "mpc", "drill")),
    ("soul", ("r&b", "rnb", "neo soul", "neo-soul", "soul", "jazz", "rhodes", "velvet")),
    ("groove", ("disco", "funk", "slap bass", "horn", "boogie", "groove")),
    ("pop", ("pop", "indie", "rock", "synthwave", "80s", "retro", "guitar", "chorus")),
    ("chill", ("lo-fi", "lofi", "chill", "reggae", "dub", "ambient", "soft", "rain", "cozy")),
    ("club", ("house", "techno", "dnb", "drum and bass", "club", "trance", "afterhours")),
)


@dataclass(frozen=True)
class _StylePalette:
    verses: tuple[tuple[str, str, str, str], ...]
    pre_choruses: tuple[tuple[str, str], ...]
    choruses: tuple[tuple[str, str, str, str], ...]
    bridges: tuple[tuple[str, str], ...]


_PALETTES: dict[str, _StylePalette] = {
    "club": _StylePalette(
        verses=(
            (
                "Sub bass trembling through the concrete floor",
                "Shadows flicker by the warehouse door",
                "Static rising as the kick locks in",
                "Nobody knows where the night begins",
            ),
            (
                "Strobe light cutting through a silver haze",
                "Lost in the loop for a hundred days",
                "Hi-hats breathing on the offbeat line",
                "Leave every clock on the edge of time",
            ),
            (
                "Laser halo over silhouettes",
                "Sweat and echo on the vinyl decks",
                "Filter opens till the ceiling shakes",
                "Riding the wave till the morning breaks",
            ),
            (
                "Midnight pulse on a crowded rail",
                "Analog shimmer on a vapor trail",
                "Low end rolling like a distant tide",
                "Close your eyes and let the rhythm drive",
            ),
            (
                "Neon reflections in the basement mist",
                "Every heartbeat synced to the kick",
                "Chords unfold in a warm slow burn",
                "Point of no return on the next four bars",
            ),
            (
                "Four on the floor while the skyline sleeps",
                "Deep in the pocket where the echo creeps",
                "Hands in the air as the tension climbs",
                "Chasing the glow past the closing sign",
            ),
        ),
        pre_choruses=(
            (
                "Hold the pressure, let the low end drop",
                "Don't look back, don't let the motion stop",
            ),
            ("Feel the filter climbing up the spine", "One more bar and then we cross the line"),
            ("Turn the lights low, let the sub take hold", "Every second turning into gold"),
        ),
        choruses=(
            (
                "Stay in the frequency, stay all night",
                "Move in the dark till the morning light",
                "Feel that bassline pulling us through",
                "Lost in the sound with you",
            ),
            (
                "Higher, higher, let the room ignite",
                "Spinning on the edge of satellite light",
                "No last call when the groove feels right",
                "Keep it alive tonight",
            ),
            (
                "Hands up high in the afterglow",
                "Nowhere else that we need to go",
                "Pulse on pulse in the stereo",
                "Don't let the rhythm go",
            ),
            (
                "Under the strobes we disappear",
                "Nothing left but the sound right here",
                "Kick drum calling out your name",
                "Dancing inside the flame",
            ),
            (
                "Into the deep end, into the sound",
                "Feet off the floor when the drop comes down",
                "Echoes spinning all around",
                "Never coming down",
            ),
        ),
        bridges=(
            ("Strip it back to the kick and breath", "Wait for the rush when the chords connect"),
            ("Half-time heartbeat, open sky", "Let the synth line carry us high"),
        ),
    ),
    "hiphop": _StylePalette(
        verses=(
            (
                "Dust on the needle, crackle in the crate",
                "Late train rumbling past the iron gate",
                "Notebook heavy with the lines I keep",
                "City wide awake while the towers sleep",
            ),
            (
                "Snare hits crisp like a winter breeze",
                "Corner lights glowing through the avenue trees",
                "Chopped up chords on a battered pad",
                "Turning every quiet moment into what we had",
            ),
            (
                "Headphones tight on the midnight walk",
                "Footsteps counting on the wet sidewalk",
                "Bassline heavy in the rearview glass",
                "Built something timeless that is made to last",
            ),
            (
                "808 sliding underneath the bridge",
                "Cold wind whistling off the concrete ridge",
                "Gold streetlamps painting up the lane",
                "Finding a cadence in the pouring rain",
            ),
            (
                "Vinyl spins slow in the studio glow",
                "Counting out the bars as the embers blow",
                "Every sample carries a ghost from the past",
                "Flip the whole flip till the groove holds fast",
            ),
            (
                "Rooftop skyline in a purple tint",
                "Fresh ink drying on a brand new print",
                "Pocket stays loose while the drums hit hard",
                "Writing our story on a subway card",
            ),
        ),
        pre_choruses=(
            ("Yeah, keep the head nodding when the beat drops in", "From the first bar to the end"),
            (
                "Turn the volume up, let the sub knock loud",
                "Voice cutting straight through the evening crowd",
            ),
            ("No rush on the flow, let the pocket breathe", "Every word carries what we believe"),
        ),
        choruses=(
            (
                "Still on the avenue, still on the grind",
                "Chasing that rhythm we left behind",
                "Drums knock heavy in the midnight air",
                "Hands up high if you're still right there",
            ),
            (
                "Roll with the tempo, ride with the swing",
                "Hear what the city and the speakers bring",
                "From the basement tape to the open sky",
                "We keep the signal high",
            ),
            (
                "Concrete echoes and a dusty break",
                "Every single step is a move we make",
                "Low end rumbling under our feet",
                "Living inside the beat",
            ),
            (
                "Lights stay low while the bass stays deep",
                "Promises written that we mean to keep",
                "Looping the moment till the break of day",
                "Nothing gets in our way",
            ),
        ),
        bridges=(
            ("Drop the drums out, let the piano float", "Catch your breath on the final note"),
            ("Run it back once from the top of the bar", "Look how far we came from where we are"),
        ),
    ),
    "soul": _StylePalette(
        verses=(
            (
                "Amber light spilling on the wooden floor",
                "Soft rain tapping at the balcony door",
                "Warm chords lingering inside the room",
                "Slow dance drifting through the velvet gloom",
            ),
            (
                "Coffee gone cold on the windowsill",
                "Time slows down when the night stands still",
                "Every quiet word carries twice the weight",
                "Stay a little longer, it is never too late",
            ),
            (
                "Silk on the snare and a honeyed tone",
                "Two shadows leaning by the telephone",
                "No need to hurry when the pocket's right",
                "We got forever in the candle light",
            ),
            (
                "Blue hour fading into indigo",
                "Your laugh echoes where the streetlights glow",
                "Electric keys floating soft and low",
                "Telling me everything I need to know",
            ),
            (
                "Pages turning in the quiet haze",
                "Counting the sparks from our golden days",
                "Warm sub humming underneath the skin",
                "Open up the window, let the evening in",
            ),
        ),
        pre_choruses=(
            ("Don't say a word, just lean into the sound", "Let the whole world spin around"),
            ("Pull me close while the chords unwind", "Leave the rush of the day behind"),
            ("Every heartbeat falling right on cue", "Every melody leads back to you"),
        ),
        choruses=(
            (
                "Stay right here in the velvet glow",
                "Take my hand and take it slow",
                "Nothing else matters when the lights burn low",
                "Hold me close, don't let go",
            ),
            (
                "Ooh, it's a slow burn in the midnight air",
                "Sweet like a promise hanging right there",
                "Swaying together while the record plays",
                "Lost in your warm embrace",
            ),
            (
                "You bring the calm to my restless mind",
                "One of a kind, yeah, you're one of a kind",
                "Soft as a whisper, deep as the sea",
                "Right where I want to be",
            ),
            (
                "Let the night linger, let the rhythm sway",
                "Wash all the static of the week away",
                "Just you and me in the amber light",
                "Everything feels alright",
            ),
        ),
        bridges=(
            (
                "Let the bass walk gentle while the harmonies rise",
                "I can see the morning in your eyes",
            ),
            ("No more rushing, no more chasing shadows in the dark", "We already lit the spark"),
        ),
    ),
    "pop": _StylePalette(
        verses=(
            (
                "Windows rolled down on the coastal road",
                "Radio humming our favorite code",
                "Polaroid sunset in the passenger seat",
                "Singing out loud to a runaway beat",
            ),
            (
                "Neon signs blinking in the summer rain",
                "Writing your name on the windowpane",
                "Heart beats faster when the chorus hits",
                "Every bright second is a piece that fits",
            ),
            (
                "Sneakers on the rooftop, sky turning pink",
                "Moving too fast to even stop and think",
                "Guitar strings ringing in the evening breeze",
                "Chasing the horizon past the city trees",
            ),
            (
                "Arcade lights and a cassette tape",
                "Planning out our midnight great escape",
                "Laughing in the static of the stereo",
                "Counting down three, two, one to go",
            ),
            (
                "Starlight dancing on the harbor glass",
                "Wishing this feeling would forever last",
                "Bright synth shimmer on the highway line",
                "Tonight belongs to us, the world is fine",
            ),
        ),
        pre_choruses=(
            ("Can you feel it rising in the air tonight?", "Every shadow turning into light"),
            ("Count it in, don't let the moment fade", "This is the memory we always made"),
            ("Turn it up until the speakers glow", "Ready or not, here we go"),
        ),
        choruses=(
            (
                "We're shining brighter than the city lights",
                "Chasing the stars through the summer nights",
                "Sing it out loud till the echoes fly",
                "We're wide awake tonight",
            ),
            (
                "Drive into the neon, never look back",
                "Heart on the stereo, right on track",
                "Every single color coming alive",
                "Dancing in the overdrive",
            ),
            (
                "Hold on tight to this electric dream",
                "Louder than the static, brighter than it seems",
                "Spinning like a satellite across the sky",
                "You and I, you and I",
            ),
            (
                "Catch the wave before the morning comes",
                "Beating in time with the racing drums",
                "Everything we wanted is right in sight",
                "Set the sky alight",
            ),
        ),
        bridges=(
            ("When the lights go down we still glow", "Every melody we'll ever know"),
            ("Hands out the window, catching the wind", "This is only where we begin"),
        ),
    ),
    "groove": _StylePalette(
        verses=(
            (
                "Mirrorball spinning like a silver sun",
                "Bassline popping and the night's just begun",
                "Velvet shoes sliding on the parquet floor",
                "Everybody moving when we open the door",
            ),
            (
                "Horn section hitting like a bolt of gold",
                "Rhythm so tight it'll never get old",
                "Clap on the two and the four right now",
                "Show the whole room how we get down",
            ),
            (
                "Slap bass bouncing off the neon wall",
                "No one sitting still in the dance hall",
                "Guitar chops shining like a diamond ring",
                "Feel the good vibration that the speakers bring",
            ),
            (
                "Roller rink shimmer and a satin coat",
                "Every single groove is a love note",
                "Strings sweep high while the kick stays round",
                "Best damn party in the whole downtown",
            ),
        ),
        pre_choruses=(
            ("Step to the left, now bring it on back", "Keep that energy right on track"),
            ("Can you feel the funk rising from the floor?", "Give me just a little bit more"),
        ),
        choruses=(
            (
                "Get on up and let the good times roll",
                "Feel that boogie deep inside your soul",
                "Shake off the week under disco light",
                "We're gonna dance all night",
            ),
            (
                "Groove so sweet, you can't stand still",
                "Riding on the rhythm of a midnight thrill",
                "Hands to the ceiling, feet on fire",
                "Take the funk a little higher",
            ),
            (
                "Turn the spotlight on the dancefloor now",
                "Move your body, yeah, you know how",
                "Bassline talking and the horns reply",
                "Keep the party flying high",
            ),
        ),
        bridges=(
            ("Break it down now, just bass and clap", "Let the whole room fall into the snap"),
            ("One more spin underneath the dome", "The dancefloor feels just like home"),
        ),
    ),
    "chill": _StylePalette(
        verses=(
            (
                "Raindrops tracing lines across the glass",
                "Watching quiet clouds and bicycles pass",
                "Warm tape hiss and a gentle breeze",
                "Sunlight filtering through autumn leaves",
            ),
            (
                "Kettle humming in the afternoon",
                "Paper lantern underneath the moon",
                "Slow tide rolling on a silver shore",
                "Nothing we are rushing for anymore",
            ),
            (
                "Distant train whistle down the hill",
                "Evening air is soft and still",
                "Dusty keys on a mellow loop",
                "Sitting easy on the wooden stoop",
            ),
            (
                "Drifting lanterns on the harbor bay",
                "Let the heavy thoughts float away",
                "Soft guitar and a steady pulse",
                "Quiet peace in every breath we hold",
            ),
        ),
        pre_choruses=(
            ("Breathe it in and let the noise dissolve", "No big puzzles left to solve"),
            ("Float along on a gentle stream", "Half awake inside a daydream"),
        ),
        choruses=(
            (
                "Take it easy, let the hours glide",
                "Everything is calm on the other side",
                "Soft horizon and a steady glow",
                "Nowhere we need to go",
            ),
            (
                "Drift away on a mellow tide",
                "Leave the noisy world outside",
                "Warm and quiet as the evening falls",
                "Listen to the distance call",
            ),
            (
                "Slow down time, let the colors blend",
                "Peaceful road without an end",
                "Gentle rhythm in the twilight air",
                "Everything is lighter here",
            ),
        ),
        bridges=(
            ("Quiet chords echo through the trees", "Carried softly on the evening breeze"),
            ("Let the static fade into the blue", "Nothing left to chase or prove"),
        ),
    ),
}

_STOP_WORDS = frozenset(
    {
        "the",
        "and",
        "with",
        "for",
        "from",
        "into",
        "over",
        "this",
        "that",
        "very",
        "more",
        "music",
        "song",
        "track",
        "beat",
        "vocals",
        "vocal",
        "lead",
        "english",
        "clear",
        "voice",
        "front",
        "first",
        "verse",
        "instrumental",
        "deep",
        "house",
        "techno",
        "disco",
        "club",
        "ready",
        "mix",
    }
)


def detect_lyric_style(caption: str) -> LyricsStyle:
    """Infer the closest lyric archetype from a track caption or genre name."""
    lower = caption.lower()
    for style, keywords in _STYLE_KEYWORDS:
        if any(keyword in lower for keyword in keywords):
            return style
    return "club"


def _extract_motif_word(caption: str) -> str | None:
    words = re.findall(r"[A-Za-z]{4,14}", caption)
    candidates = [w.lower() for w in words if w.lower() not in _STOP_WORDS]
    if not candidates:
        return None
    return candidates[-1]


def generate_offline_lyrics(
    caption: str,
    bpm: int,
    duration_seconds: int,
    *,
    seed: int | None = None,
    avoid_snippets: tuple[str, ...] = (),
) -> tuple[str, LyricsStyle]:
    """Generate fresh, genre-matched English lyrics without external APIs or VRAM."""
    style = detect_lyric_style(caption)
    palette = _PALETTES[style]
    rng = random.Random(seed)

    def pick_distinct(pool: tuple[tuple[str, ...], ...], excluded: set[str]) -> tuple[str, ...]:
        fresh = [item for item in pool if item[0] not in excluded]
        choices = fresh if fresh else list(pool)
        chosen = rng.choice(choices)
        excluded.add(chosen[0])
        return chosen

    excluded = set(avoid_snippets)
    verse_one = list(pick_distinct(palette.verses, excluded))
    pre_chorus = list(pick_distinct(palette.pre_choruses, excluded))
    chorus = list(pick_distinct(palette.choruses, excluded))
    verse_two = list(pick_distinct(palette.verses, excluded))
    bridge = list(pick_distinct(palette.bridges, excluded))

    motif = _extract_motif_word(caption)
    if motif and motif not in " ".join(verse_one).lower():
        verse_one[-1] = f"{verse_one[-1]}, lost in {motif}"

    total_beats = (max(30, duration_seconds) * max(60, bpm)) / 60.0
    sections: list[str] = ["[Intro]", "", "[Verse 1]", *verse_one]
    if total_beats >= _PRE_CHORUS_MIN_BEATS:
        sections.extend(["", "[Pre-Chorus]", *pre_chorus])
    sections.extend(["", "[Chorus]", *chorus])
    if total_beats >= _VERSE2_MIN_BEATS:
        sections.extend(["", "[Verse 2]", *verse_two])
    if total_beats >= _BRIDGE_MIN_BEATS:
        sections.extend(["", "[Bridge]", *bridge])
    if total_beats >= _FINAL_CHORUS_MIN_BEATS:
        sections.extend(["", "[Chorus]", *chorus])
    sections.extend(["", "[Outro]"])

    return ("\n".join(sections), style)


_VIBE_NOTES: dict[str, tuple[str, ...]] = {
    "club": (
        "late-night rooftop vibe, lush Rhodes chords and shimmering hi-hats",
        "rainy Tokyo afterhours, cavernous dub chord echoes and rolling sub bass",
        "sunrise terrace energy, hypnotic analog arpeggios and crisp percussion",
        "underground warehouse groove, warm tape saturation and deep 4/4 kick",
    ),
    "hiphop": (
        "dusty vinyl crackle, chopped midnight jazz piano and loose MPC swing",
        "rainy subway commute, moody electric keys and gliding 808 bass",
        "golden-era rooftop cypher, warm upright bass and crisp snare snaps",
        "neon alley nightdrive, sparse haunting bells and heavy half-time pocket",
    ),
    "soul": (
        "candlelit lounge, buttery seventh chords and silky electric guitar",
        "rain on the windowpane, warm Fender Rhodes and laid-back live drums",
        "velvet midnight slow burn, soft vocal textures and deep round bass",
    ),
    "pop": (
        "sunset coastal highway, glossy chorus guitar and nostalgic 80s synth pads",
        "neon city rain, sparkling piano hooks and soaring emotional chorus",
        "golden hour rooftop, jangly guitars and upbeat driving live drums",
    ),
    "groove": (
        "mirrorball dancefloor, rubbery slap bass and bright brass horn stabs",
        "French filter disco, funky muted guitar chops and shimmering strings",
        "roller-rink midnight boogie, tight pocket drums and warm clavinet",
    ),
    "chill": (
        "cozy rainy cafe, soft tape wobble, mellow piano and gentle vinyl crackle",
        "quiet ocean breeze, dub organ bubbles and warm offbeat guitar",
        "floating twilight pads, delicate felt piano and soft distant pulse",
    ),
}


def fit_text_budget(text: str, max_chars: int) -> str:
    """Trim generated text at line boundaries so it never exceeds max_chars."""
    if max_chars <= 0:
        return ""
    stripped = text.strip()
    if len(stripped) <= max_chars:
        return stripped
    lines: list[str] = []
    used = 0
    for line in stripped.splitlines():
        extra = len(line) + (1 if lines else 0)
        if used + extra > max_chars:
            break
        lines.append(line)
        used += extra
    if lines:
        return "\n".join(lines).strip()
    return stripped[:max_chars].strip()


def generate_offline_vibe(
    caption: str,
    *,
    seed_note: str = "",
    avoid_notes: tuple[str, ...] = (),
    seed: int | None = None,
) -> tuple[str, LyricsStyle]:
    """Generate a concise genre-matched vibe note offline without VRAM."""
    style = detect_lyric_style(caption)
    pool = _VIBE_NOTES[style]
    rng = random.Random(seed)
    excluded = set(avoid_notes)
    if seed_note.strip():
        excluded.add(seed_note.strip())
    fresh = [item for item in pool if item not in excluded]
    choices = fresh if fresh else list(pool)
    return (rng.choice(choices), style)
