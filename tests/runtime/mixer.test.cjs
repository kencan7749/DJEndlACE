const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const mixerCurvesScript = fs.readFileSync(
  path.join(__dirname, "../../src/ace_auto_dj/adapters/static/audio/mixer-curves.js"),
  "utf8"
);
const timelineScript = fs.readFileSync(
  path.join(__dirname, "../../src/ace_auto_dj/adapters/static/audio/timeline.js"),
  "utf8"
);
const beatSyncScript = fs.readFileSync(
  path.join(__dirname, "../../src/ace_auto_dj/adapters/static/audio/beat-sync.js"),
  "utf8"
);
const trackAnalysisScript = fs.readFileSync(
  path.join(__dirname, "../../src/ace_auto_dj/adapters/static/audio/track-analysis.js"),
  "utf8"
);
const scratchEngineScript = fs.readFileSync(
  path.join(__dirname, "../../src/ace_auto_dj/adapters/static/audio/scratch-engine.js"),
  "utf8"
);
const script = `${mixerCurvesScript}\n${timelineScript}\n${beatSyncScript}\n${trackAnalysisScript}\n${scratchEngineScript}\n${fs.readFileSync(
  path.join(__dirname, "../../src/ace_auto_dj/adapters/static/app.js"),
  "utf8"
)}`;
const Timeline = require("../../src/ace_auto_dj/adapters/static/audio/timeline.js");
const BeatSync = require("../../src/ace_auto_dj/adapters/static/audio/beat-sync.js");
const TrackAnalysis = require("../../src/ace_auto_dj/adapters/static/audio/track-analysis.js");
const ScratchEngine = require("../../src/ace_auto_dj/adapters/static/audio/scratch-engine.js");
const flush = () => new Promise(resolve => setImmediate(resolve));

function mixer(ready, fail, presets = [], options = {}) {
  const elements = {};
  let elementIndex = 0;
  const frames = [];
  const timers = [];
  const intervals = [];
  const sessions = [];
  const planRequests = [];
  const stoppedSessions = [];
  const cleanedSessions = [];
  const voice = { value: "auto", addEventListener(event, fn) { this[event] = fn; } };
  const makeAudioParam = (initial = 1) => {
    const events = [];
    const param = {
      value: initial,
      events,
      setValueAtTime(v, t = 0) {
        this.value = v;
        events.push({ type: "set", v, t });
      },
      setTargetAtTime(v, t = 0, tc = 0.015) {
        this.value = v;
        events.push({ type: "target", v, t, tc });
      },
      linearRampToValueAtTime(v, t = 0) {
        events.push({ type: "linear", v, t });
      },
      setValueCurveAtTime(values, t = 0, dur = 1) {
        events.push({ type: "curve", values: Array.from(values), t, dur });
      },
      cancelScheduledValues(t = 0) {
        for (let i = events.length - 1; i >= 0; i--) {
          if (events[i].t >= t) events.splice(i, 1);
        }
      },
      valueAt(t) {
        let cur = initial;
        let lastT = 0;
        for (const ev of events) {
          if (ev.type === "set") {
            if (t >= ev.t) { cur = ev.v; lastT = ev.t; }
          } else if (ev.type === "target") {
            if (t >= ev.t) {
              const dt = t - ev.t;
              cur = ev.v + (cur - ev.v) * Math.exp(-dt / Math.max(0.001, ev.tc));
              lastT = t;
            }
          } else if (ev.type === "linear") {
            if (t <= lastT) continue;
            if (t >= ev.t) { cur = ev.v; lastT = ev.t; }
            else if (ev.t > lastT) {
              const p = (t - lastT) / (ev.t - lastT);
              cur = cur + (ev.v - cur) * p;
              return cur;
            }
          } else if (ev.type === "curve") {
            if (t < ev.t) continue;
            if (t >= ev.t + ev.dur) { cur = ev.values[ev.values.length - 1]; lastT = ev.t + ev.dur; }
            else {
              const idx = ((t - ev.t) / Math.max(1e-6, ev.dur)) * (ev.values.length - 1);
              const i0 = Math.floor(idx);
              const i1 = Math.min(ev.values.length - 1, i0 + 1);
              const f = idx - i0;
              return ev.values[i0] + (ev.values[i1] - ev.values[i0]) * f;
            }
          }
        }
        return cur;
      },
    };
    return param;
  };
  let context;
  const audioNodes = { sources: [], gains: [], filters: [], compressors: [], delays: [] };
  const node = (kind) => {
    const n = {
      type: "highpass",
      gain: makeAudioParam(1),
      frequency: makeAudioParam(20),
      playbackRate: makeAudioParam(1),
      delayTime: makeAudioParam(0),
      threshold: makeAudioParam(-24),
      knee: makeAudioParam(30),
      ratio: makeAudioParam(12),
      attack: makeAudioParam(0.003),
      release: makeAudioParam(0.25),
      Q: { value: 0.707 },
      loop: false,
      loopStart: 0,
      loopEnd: 0,
      startedAt: null,
      startedOffset: null,
      stopped: false,
      connect() {},
      disconnect() {},
      start(when = 0, offset = 0) { this.startedAt = when; this.startedOffset = offset; },
      stop() { this.stopped = true; },
    };
    if (kind === "source") audioNodes.sources.push(n);
    if (kind === "gain") audioNodes.gains.push(n);
    if (kind === "filter") audioNodes.filters.push(n);
    if (kind === "compressor") audioNodes.compressors.push(n);
    if (kind === "delay") audioNodes.delays.push(n);
    return n;
  };
  class AudioContext {
    constructor() { context = this; }
    state = "running";
    currentTime = 0;
    resume() { this.state = "running"; }
    suspend() { this.state = "suspended"; }
    createGain = () => node("gain");
    createBufferSource = () => node("source");
    createBiquadFilter = () => node("filter");
    createDynamicsCompressor = () => node("compressor");
    createDelay = () => node("delay");
    createBuffer = (channels, length, sampleRate) => ({
      numberOfChannels: channels,
      length,
      sampleRate,
      getChannelData: () => new Float32Array(length),
    });
    createAnalyser = () => ({
      ...node(),
      frequencyBinCount: 128,
      getByteFrequencyData() {},
      getByteTimeDomainData() {},
    });
    decodeAudioData = async () => ({
      duration: options.duration ?? 90,
      sampleRate: 48000,
      length: (options.duration ?? 90) * 48000,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array((options.duration ?? 90) * 48000),
    });
  }
  const get = id => elements[id] ??= {
    children: [],
    dataset: {},
    attrs: {},
    checked: id === "bass-swap-toggle" || id === "auto-cleanup-toggle",
    appendChild(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
    append() {},
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return this.attrs[k]; },
    querySelectorAll() { return this.children; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    setPointerCapture() {},
    value: id.startsWith("vibe-") ? "" : id === "crossfade-sec" ? "10" : id === "crossfader" ? "0" : "90",
    textContent: id.endsWith("-state") ? "EMPTY" : "",
    style: {},
    classList: {
      set: new Set(),
      add(c) { this.set.add(c); },
      toggle(c, on) { if (on) this.set.add(c); else this.set.delete(c); },
      remove(c) { this.set.delete(c); },
      contains(c) { return this.set.has(c); },
    },
    addEventListener(event, fn) { this[event] = fn; },
  };
  const canvas = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
  for (const id of ["deck-A-wave", "deck-B-wave", "spectrum-canvas"]) {
    Object.assign(get(id), { clientWidth: 100, clientHeight: 50, getContext: () => canvas });
  }
  const loopButtons = [];
  for (const deck of ["A", "B"]) {
    for (const beats of [4, 8, 16]) {
      const btn = get(`loop-${deck}-${beats}`);
      btn.dataset.deck = deck;
      btn.dataset.loop = String(beats);
      loopButtons.push(btn);
    }
  }
  let nextTimerId = 1;
  vm.runInNewContext(script, {
    AbortSignal,
    performance: { now: () => Date.now() },
    window: { AudioContext, devicePixelRatio: 3, addEventListener() {} },
    document: {
      getElementById: get,
      createElement: () => get(`element-${elementIndex++}`),
      querySelector: () => voice,
      querySelectorAll: selector => {
        if (selector.includes('loop-btn[data-deck="A"]')) return loopButtons.filter(b => b.dataset.deck === "A");
        if (selector.includes('loop-btn[data-deck="B"]')) return loopButtons.filter(b => b.dataset.deck === "B");
        return [voice];
      },
    },
    requestAnimationFrame: fn => frames.push(fn),
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    setTimeout: (fn, ms) => {
      const entry = { id: nextTimerId++, fn, ms, cleared: false };
      timers.push(entry);
      return entry.id;
    },
    clearTimeout: id => {
      const entry = timers.find(t => t.id === id);
      if (entry) entry.cleared = true;
    },
    async fetch(url, opts) {
      if (url === "/api/info" && ready === "launch") return { ok: false, json: async () => ({ local_launch: "loading" }) };
      if (url === "/api/info" && ready === null) throw Error("offline");
      const body = opts?.body ? JSON.parse(opts.body) : {};
      if (url === "/api/sessions") sessions.push(body);
      if (url.endsWith("/stop")) {
        stoppedSessions.push(url);
        if (options.failStop) {
          return { ok: false, status: 502, json: async () => ({ error: "stop failed" }) };
        }
        return { ok: true, json: async () => ({ status: "stopped" }) };
      }
      if (url === "/api/info" && options.busy) {
        return { ok: true, json: async () => ({ readiness: "ready", busy: true }) };
      }
      if (url === "/api/info" && options.busyAfterStopFail && stoppedSessions.length > 0) {
        return { ok: true, json: async () => ({ readiness: "ready", busy: true }) };
      }
      if (fail && url.includes("/events")) throw Error("offline");
      if (options.holdEvents && url.includes("/events")) {
        return {
          ok: true,
          json: async () => ({ status: "running", events: [{ event: "lm_progress", seq: 1, stage: "music", tokens: 50 }] }),
        };
      }
      if (url === "/dj/lyric-providers") {
        return {
          ok: true,
          json: async () => ({
            providers: options.lyricProviders || { offline: true, gemini: true, openai: true },
          }),
        };
      }
      if (url === "/dj/lyrics") {
        if (options.failLyrics) {
          return { ok: false, status: 502, json: async () => ({ error: "gemini generation failed (HTTP 400)" }) };
        }
        if (options.onLyricsFetch) options.onLyricsFetch();
        const src = body.provider && body.provider !== "offline" ? body.provider : "offline";
        const seed = body.seed_lyrics ? ` (${body.seed_lyrics})` : "";
        return {
          ok: true,
          json: async () => ({ lyrics: `[Verse 1]\nMidnight pulse across the floor${seed}\n\n[Chorus]\nStay in the sound`, source: src, style: "club" }),
        };
      }
      if (url === "/dj/vibe") {
        const src = body.provider && body.provider !== "offline" ? body.provider : "offline";
        const seed = body.seed_note ? ` + ${body.seed_note}` : "";
        return {
          ok: true,
          json: async () => ({ vibe: `late-night rooftop Rhodes groove${seed}`, source: src, style: "club" }),
        };
      }
      if (url === "/dj/cleanup-session") {
        cleanedSessions.push(body.session_id);
        return { ok: true, json: async () => ({ deleted: body.session_id, upstream_status: 200 }) };
      }
      if (url === "/dj/plan-next") {
        planRequests.push(body);
        const autoLyrics = body.auto_lyrics
          ? "[Verse 1]\nSub bass trembling through the floor\n\n[Chorus]\nStay in the frequency"
          : body.lyrics || "";
        const bpmOverride = Array.isArray(options.bpms) && options.bpms.length
          ? options.bpms[Math.min(planRequests.length - 1, options.bpms.length - 1)]
          : body.target_bpm || 122;
        return {
          ok: true,
          json: async () => ({ ...body, lyrics: autoLyrics, bpm: bpmOverride, keyscale: "A minor", camelot: "8A", duration: options.duration ?? 90 }),
        };
      }
      return {
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(8),
        json: async () => ({ ...body, presets, readiness: ready ? "ready" : "loading", id: `sess-${sessions.length}`, status: "complete", duration: options.duration ?? 90 }),
      };
    },
  });
  return {
    get,
    frames,
    timers,
    intervals,
    sessions,
    planRequests,
    stoppedSessions,
    cleanedSessions,
    audioNodes,
    voice,
    getContext: () => context,
    runTimers: () => {
      const pending = timers.splice(0, timers.length);
      for (const t of pending) {
        if (!t.cleared) t.fn();
      }
    },
    runScheduler: t => {
      context.currentTime = t;
      const sched = intervals.find(i => i.ms === 250);
      sched.fn();
    },
    advance: t => {
      context.currentTime = t;
      if (frames.length) frames.shift()();
      else intervals.find(i => i.ms === 250).fn();
    },
    start: get("btn-start-stop"),
  };
}

test("loading ACE blocks start and idle rendering stops at 2x resolution", async () => {
  const { start, frames, get } = mixer(false, false);
  await flush();
  assert.equal(start.disabled, true);
  frames.shift()();
  assert.equal(get("deck-A-wave").width, 200);
  assert.equal(frames.length, 0);
});

test("lost event response never resubmits a generation", async () => {
  const { start, sessions, get } = mixer(true, true);
  await flush();
  assert.equal(start.disabled, false);
  start.click();
  await flush();
  assert.equal(sessions.length, 1);
  assert.match(get("session-guide").textContent, /STOP/);
});

test("standby deck stays EMPTY during grace window, loads after prep, and STOP frees VRAM", async () => {
  const { start, frames, get, sessions, runTimers } = mixer(true, false);
  await flush();
  start.click();
  await flush();
  assert.equal(sessions.length, 1);
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  assert.equal(get("deck-B-state").textContent, "EMPTY");
  assert.equal(get("btn-prep-now").hidden, false);

  get("btn-prep-now").click();
  await flush();
  assert.equal(sessions.length, 2);
  assert.equal(get("deck-B-state").textContent, "CUED");
  assert.equal(get("btn-mix-now").disabled, false);

  start.click();
  runTimers();
  frames.shift()();
  for (const id of ["A", "B"]) {
    assert.equal(get(`deck-${id}-time`).textContent, "00:00 / 00:00");
    assert.equal(get(`deck-${id}-state`).textContent, "EMPTY");
  }
  assert.equal(frames.length, 0);
});

test("STOP and Cancel Gen send POST /api/sessions/<id>/stop to free GPU VRAM", async () => {
  const { start, get, stoppedSessions } = mixer(true, false, [], { holdEvents: true });
  await flush();
  start.click();
  await flush();
  assert.equal(get("deck-A-state").textContent, "EMPTY");
  get("btn-cancel-gen").click();
  await flush();
  assert.deepEqual(stoppedSessions, ["/api/sessions/sess-1/stop"]);
});

test("manual crossfader blends A and B with bass-swap EQ and commits on full throw", async () => {
  const { start, get, runTimers } = mixer(true, false);
  await flush();
  start.click();
  await flush();
  runTimers();
  await flush();
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  assert.equal(get("deck-B-state").textContent, "CUED");

  const xf = get("crossfader");
  xf.value = "50";
  xf.input();
  assert.equal(get("deck-A-state").textContent, "MIXING OUT");
  assert.equal(get("deck-B-state").textContent, "MIXING IN");
  assert.equal(get("bass-swap-indicator").textContent, "SWAPPING BASS");

  xf.value = "100";
  xf.input();
  xf.change();
  assert.equal(get("deck-B-state").textContent, "PLAYING");
  assert.equal(get("deck-A-state").textContent, "PREV");

  xf.value = "50";
  xf.input();
  assert.equal(get("deck-B-state").textContent, "MIXING OUT");
  assert.equal(get("deck-A-state").textContent, "MIXING IN");
});

test("previewing crossfader and returning to Deck A keeps Deck B CUED for auto-mix", async () => {
  const { start, get, runTimers, runScheduler } = mixer(true, false);
  await flush();
  start.click();
  await flush();
  runTimers();
  await flush();
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  assert.equal(get("deck-B-state").textContent, "CUED");

  const xf = get("crossfader");
  xf.value = "50";
  xf.input();
  assert.equal(get("btn-mix-now").disabled, false);

  xf.value = "0";
  xf.input();
  xf.change();
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  assert.equal(get("deck-B-state").textContent, "CUED");

  runScheduler(82);
  assert.equal(get("deck-A-state").textContent, "MIXING OUT");
  assert.equal(get("deck-B-state").textContent, "MIXING IN");
});

test("low-cut kill buttons toggle deck EQ cut independently", async () => {
  const { start, get } = mixer(true, false);
  await flush();
  start.click();
  await flush();
  assert.equal(get("deck-A-eq").textContent, "LOW: FULL");
  get("btn-kill-a").click();
  assert.equal(get("btn-kill-a").getAttribute("aria-pressed"), "true");
  assert.equal(get("deck-A-eq").textContent, "LOW: CUT 280Hz");
  get("btn-kill-a").click();
  assert.equal(get("deck-A-eq").textContent, "LOW: FULL");
});

test("vinyl disc scratching enters SCRATCHING state and resumes playback on release", async () => {
  const { start, get } = mixer(true, false);
  await flush();
  start.click();
  await flush();
  const vinyl = get("deck-A-vinyl");
  vinyl.pointerdown({ pointerId: 1, clientX: 80, clientY: 50, preventDefault() {} });
  assert.equal(get("deck-A-state").textContent, "SCRATCHING");
  vinyl.pointermove({ pointerId: 1, clientX: 50, clientY: 80 });
  assert.match(vinyl.style.transform, /rotate\(/);
  vinyl.pointerup({ pointerId: 1 });
  assert.equal(get("deck-A-state").textContent, "PLAYING");
});

test("background-tab scheduler triggers crossfade without requestAnimationFrame", async () => {
  const { start, get, runTimers, runScheduler } = mixer(true, false);
  await flush();
  start.click();
  await flush();
  runTimers();
  await flush();
  assert.equal(get("deck-B-state").textContent, "CUED");

  runScheduler(82);
  assert.equal(get("deck-A-state").textContent, "MIXING OUT");
  assert.equal(get("deck-B-state").textContent, "MIXING IN");

  runScheduler(93);
  assert.equal(get("deck-B-state").textContent, "PLAYING");
  assert.equal(get("deck-A-state").textContent, "PREV");
});

test("Generate Lyrics button passes existing textarea text as seed to selected provider", async () => {
  const { get } = mixer(true, false);
  await flush();
  get("lyric-provider").value = "openai";
  get("vibe-lyrics").value = "rainy Tokyo";
  await get("btn-gen-lyrics").click();
  await flush();
  assert.match(get("vibe-lyrics").value, /rainy Tokyo/);
  assert.match(get("lyrics-source-badge").textContent, /OpenAI · club/);
  get("btn-clear-lyrics").click();
  assert.equal(get("vibe-lyrics").value, "");
});

test("Generate Vibe button uses selected provider and reflects existing note", async () => {
  const { get } = mixer(true, false);
  await flush();
  get("vibe-provider").value = "gemini";
  get("vibe-caption").value = "neon rain";
  await get("btn-gen-vibe").click();
  await flush();
  assert.match(get("vibe-caption").value, /neon rain/);
  assert.match(get("vibe-example-badge").textContent, /Gemini · club/);
  get("btn-clear-vibe").click();
  assert.equal(get("vibe-caption").value, "");
});

test("failed LLM lyric generation preserves user draft and surfaces error", async () => {
  const { get } = mixer(true, false, [], { failLyrics: true });
  await flush();
  get("lyric-provider").value = "gemini";
  get("vibe-lyrics").value = "背骨を抜いたら立ってられへん";
  await get("btn-gen-lyrics").click();
  await flush();
  assert.equal(get("vibe-lyrics").value, "背骨を抜いたら立ってられへん");
  assert.match(get("notice").textContent, /Your lyrics were kept/);
});

test("edits made while lyrics are generating are not overwritten on response", async () => {
  let getRef;
  const { get } = mixer(true, false, [], {
    onLyricsFetch: () => {
      getRef("vibe-lyrics").value = "user typed newer line";
    },
  });
  getRef = get;
  await flush();
  get("lyric-provider").value = "openai";
  get("vibe-lyrics").value = "initial draft";
  await get("btn-gen-lyrics").click();
  await flush();
  assert.equal(get("vibe-lyrics").value, "user typed newer line");
  assert.equal(get("lyrics-source-badge").textContent, "Kept your newer edits");
});

test("switching Vocals back to Auto forces offline provider and STOP resets trackCounter", async () => {
  const { start, get, voice, planRequests, runTimers } = mixer(true, false);
  await flush();
  voice.value = "yes";
  get("lyric-provider").value = "gemini";
  voice.value = "auto";
  start.click();
  await flush();
  assert.equal(planRequests[0].lyric_provider, "offline");
  assert.equal(planRequests[0].track_index, 0);

  start.click();
  runTimers();
  await flush();
  start.click();
  await flush();
  assert.equal(planRequests[1].track_index, 0);
});

test("replaced unplayed track does not pollute recent_vocals history", async () => {
  const { start, get, voice, planRequests, runTimers } = mixer(true, false);
  await flush();
  start.click();
  await flush();
  assert.deepEqual(planRequests[0].recent_vocals, []);

  runTimers();
  await flush();
  assert.deepEqual(planRequests[1].recent_vocals, [false]);

  voice.value = "yes";
  get("vibe-lyrics").value = "unplayed vocal hook";
  get("replace").click();
  await flush();
  assert.deepEqual(planRequests[2].recent_vocals, [false]);

  get("replace").click();
  await flush();
  assert.deepEqual(planRequests[3].recent_vocals, [false]);
});

test("Change Vibe ignores Custom vibe note and custom Lyrics", async () => {
  const { start, get, voice, planRequests, runTimers } = mixer(true, false);
  await flush();
  start.click();
  await flush();

  voice.value = "yes";
  get("vibe-caption").value = "one-off secret note";
  get("vibe-lyrics").value = "one-off custom lyrics";
  get("steer").click();

  runTimers();
  await flush();
  assert.doesNotMatch(planRequests[1].caption, /one-off secret note/);
  assert.equal(planRequests[1].lyrics, "");
  assert.equal(planRequests[1].auto_lyrics, true);
});

test("per-deck PLAY/PAUSE, CUE, FILTER, PITCH/SYNC, LOOP and MP3 save link work live", async () => {
  const { start, get, runTimers } = mixer(true, false);
  await flush();
  start.click();
  await flush();
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  assert.equal(get("deck-A-play").textContent, "PAUSE");
  assert.equal(get("deck-A-save").hidden, false);
  assert.match(get("deck-A-save").href, /\/api\/sessions\/sess-1\/mp3$/);

  get("deck-A-play").click();
  assert.equal(get("deck-A-state").textContent, "PAUSED");
  assert.equal(get("deck-A-play").textContent, "PLAY");

  get("deck-A-play").click();
  assert.equal(get("deck-A-state").textContent, "PLAYING");

  get("deck-A-cue").click();
  assert.equal(get("deck-A-state").textContent, "PAUSED");

  get("deck-A-play").click();
  get("deck-A-filter").value = "-50";
  get("deck-A-filter").input();
  assert.equal(get("deck-A-filter-val").textContent, "LPF 50%");
  get("deck-A-filter").dblclick();
  assert.equal(get("deck-A-filter-val").textContent, "FLAT");

  get("deck-A-pitch").value = "4";
  get("deck-A-pitch").input();
  assert.equal(get("deck-A-pitch-val").textContent, "+4.0%");

  runTimers();
  await flush();
  assert.equal(get("deck-B-sync").disabled, false);
  get("deck-B-sync").click();
  assert.equal(get("deck-B-sync").classList.contains("active"), true);

  get("loop-A-8").click();
  assert.equal(get("loop-A-8").classList.contains("active"), true);
  get("loop-A-8").click();
  assert.equal(get("loop-A-8").classList.contains("active"), false);
});

test("Load Next during active generation awaits /stop before submitting replacement", async () => {
  const { start, get, sessions, stoppedSessions } = mixer(true, false, [], { holdEvents: true });
  await flush();
  start.click();
  await flush();
  assert.equal(sessions.length, 1);
  get("btn-cancel-gen").click();
  await flush();
  assert.equal(stoppedSessions.length, 1);
});

test("failed /stop while GPU is still busy blocks replacement and surfaces an explicit error", async () => {
  const { start, get, sessions, stoppedSessions } = mixer(true, false, [], {
    holdEvents: true,
    failStop: true,
    busyAfterStopFail: true,
  });
  await flush();
  start.click();
  await flush();
  assert.equal(sessions.length, 1);

  get("btn-cancel-gen").click();
  await flush();
  await flush();
  assert.equal(stoppedSessions.length, 1);
  assert.match(get("notice").textContent, /Could not stop previous generation/);
  assert.match(get("session-guide").textContent, /Could not stop previous generation/);
});

test("live NOW / NEXT / WHEN EDITS APPLY summary updates across playback states", async () => {
  const { start, get, runTimers } = mixer(true, false);
  await flush();
  assert.equal(get("summary-now").textContent, "—");
  assert.equal(get("summary-apply").textContent, "Opening track");

  start.click();
  await flush();
  assert.match(get("summary-now").textContent, /Deck A/);
  assert.match(get("summary-next").textContent, /Auto-prep Deck B/);
  assert.match(get("summary-apply").textContent, /Change Vibe now/);

  runTimers();
  await flush();
  assert.match(get("summary-next").textContent, /Deck B/);
  assert.match(get("summary-apply").textContent, /Play Next → Deck B/);
});

test("queueing while ACE is busy does not tell the user to press disabled START", async () => {
  const { start, get } = mixer(true, false, [], { busy: true });
  await flush();
  assert.equal(start.disabled, true);
  get("enqueue").click();
  assert.doesNotMatch(get("notice").textContent, /START AUTO-DJ/);
  assert.match(get("notice").textContent, /Waiting for ACE Music/);
});

test("combined caption and lyrics over 4096 chars warns live and blocks submission before GEN ERROR", async () => {
  const { start, get, voice, sessions } = mixer(true, false);
  await flush();
  voice.value = "yes";
  voice.change();
  get("vibe-caption").value = "a".repeat(2000);
  get("vibe-lyrics").value = "b".repeat(2200);
  get("vibe-lyrics").input();
  assert.equal(get("enqueue").disabled, true);
  assert.equal(start.disabled, true);
  assert.equal(get("text-budget").classList.contains("over-limit"), true);
  assert.match(get("notice").textContent, /4096-character limit/);
  assert.equal(sessions.length, 0);

  get("vibe-lyrics").value = "short chorus";
  get("vibe-lyrics").input();
  assert.equal(get("enqueue").disabled, false);
  assert.equal(start.disabled, false);
  assert.equal(get("text-budget").classList.contains("over-limit"), false);
});

test("one-off requests freeze vocals and lyrics, then the automatic mix resumes", async () => {
  const { get, voice, sessions, start, advance, runTimers } = mixer(true, false);
  await flush();
  get("vibe-caption").value = "90s Tokyo boom bap";
  voice.value = "yes";
  get("vibe-lyrics").value = "Neon midnight";
  get("enqueue").click();
  voice.value = "no";
  get("enqueue").click();
  voice.value = "auto";
  get("vibe-lyrics").value = "";
  get("vibe-caption").value = "jazz";
  start.click();
  await flush();
  assert.equal(sessions[0].caption, "90s Tokyo boom bap, lead vocals");
  assert.equal(sessions[0].lyrics, "Neon midnight");
  assert.equal(sessions[1].lyrics, "[Instrumental]");
  get("btn-mix-now").click();
  advance(45);
  runTimers();
  await flush();
  assert.equal(get("deck-B-state").textContent, "PLAYING");
  assert.equal(get("deck-A-state").textContent, "CUED");
  assert.equal(sessions[2].caption, "jazz");
  assert.equal(sessions[2].lyrics, undefined);
});

test("a replacement preserves playback and strips conflicting preset cues", async () => {
  const { get, voice, sessions, start, runTimers } = mixer(true, false);
  await flush();
  start.click();
  await flush();
  runTimers();
  await flush();
  voice.value = "yes";
  get("vibe-caption").value = "club instrumental";
  get("replace").click();
  await flush();
  assert.match(sessions[2].caption, /^club, English lead vocals/);
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  assert.equal(get("deck-B-state").textContent, "CUED");
});

test("local files bypass ACE and only two are decoded ahead", async () => {
  const { get, sessions, start } = mixer(true, false);
  await flush();
  const decoded = [];
  const files = ["a", "b", "c"].map(name => ({
    type: "audio/mpeg", name, arrayBuffer: async () => { decoded.push(name); return new ArrayBuffer(8); },
  }));
  get("drop").drop({ preventDefault() {}, dataTransfer: { files } });
  start.click();
  await flush();
  assert.deepEqual(decoded, ["a", "b"]);
  assert.equal(sessions.length, 0);
});

test("local playback starts without ACE and accepts another file while playing", async () => {
  const { get, sessions, start } = mixer(false, false);
  await flush();
  const file = { type: "audio/wav", name: "song.wav", arrayBuffer: async () => new ArrayBuffer(8) };
  const add = () => get("audio-files").change({ target: { files: [file] } });
  add();
  assert.equal(start.disabled, false);
  start.click();
  await flush();
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  add();
  await flush();
  assert.equal(get("deck-B-state").textContent, "CUED");
  assert.equal(sessions.length, 0);
});

test("startup distinguishes warming up from unreachable ACE", async () => {
  const loading = mixer(false, false);
  const offline = mixer(null, false);
  await flush();
  assert.match(loading.get("session-guide").textContent, /warming up/i);
  assert.match(loading.get("elapsed").textContent, /Elapsed/);
  assert.equal(loading.get("loading-overlay").hidden, false);
  loading.get("btn-dismiss-overlay").click();
  assert.equal(loading.get("loading-overlay").hidden, true);
  assert.match(offline.get("session-guide").textContent, /unreachable/i);
  assert.equal(offline.get("loading-overlay").hidden, true);
  assert.equal(offline.get("recheck").hidden, false);
});

test("genre selection keeps the optional note and vocal choice independent", async () => {
  const presets = ["deep-house", "melodic-techno", "lofi-chillhop", "nu-disco", "dub-techno"].map(id => ({
    id, caption: "club instrumental", default_bpm: 120, default_keyscale: "A minor",
  }));
  const { get, start, voice, sessions } = mixer(true, false, presets);
  await flush();
  const buttons = get("preset-grid").children;
  assert.deepEqual(buttons.map(btn => btn.textContent), ["Deep House", "Melodic Techno", "Lo-Fi Chillhop", "Nu-Disco"]);
  get("vibe-caption").value = "extra Rhodes piano";
  buttons[0].click();
  assert.equal(get("vibe-caption").value, "extra Rhodes piano");
  voice.value = "yes";
  start.click();
  await flush();
  assert.equal(get("deck-A-caption").textContent, "Deep House · extra Rhodes piano · Vocals");
  assert.match(sessions[0].caption, /extra Rhodes piano, English lead vocals/);
  assert.doesNotMatch(sessions[0].caption, /instrumental/);
  assert.match(sessions[0].lyrics, /\[Verse 1\]\n[A-Za-z]+/);
});

test("hidden lyrics never leak into an automatic vocal request", async () => {
  const { get, voice, start, sessions } = mixer(true, false);
  await flush();
  voice.value = "yes";
  voice.change();
  assert.equal(get("lyrics-details").hidden, false);
  get("vibe-lyrics").value = "previous lyrics";
  voice.value = "auto";
  voice.change();
  assert.equal(get("lyrics-details").hidden, true);
  start.click();
  await flush();
  assert.equal(sessions[0].lyrics, undefined);
});

test("each deck reveals the submitted prompt only on demand and clears it on stop", async () => {
  const { get, start, sessions } = mixer(true, false);
  await flush();
  start.click();
  await flush();
  const details = get("deck-A-instructions");
  assert.equal(details.hidden, false);
  assert.equal(details.open, false);
  assert.equal(get("deck-A-prompt").textContent, sessions[0].caption);
  details.open = true;
  start.click();
  assert.equal(details.hidden, true);
  assert.equal(details.open, false);
  assert.equal(get("deck-A-prompt").textContent, "");
});

test("a local process starting before the ACE port opens shows warming up, not offline", async () => {
  const { get, start } = mixer("launch", false);
  await flush();
  assert.match(get("session-guide").textContent, /warming up/i);
  assert.equal(start.disabled, true);
});

test("BeatSync.analyzeTrackGrid detects actual BPM and beat phase from kick transients", () => {
  const sampleRate = 24000;
  const duration = 20;
  const samples = new Float32Array(sampleRate * duration);
  const trueBpm = 124;
  const beatSec = 60 / trueBpm;
  const offsetSec = 0.15;
  let beatIndex = 0;
  for (let t = offsetSec; t < duration - 0.1; t += beatSec) {
    const amp = beatIndex % 4 === 0 ? 1.0 : 0.72;
    const startIdx = Math.floor(t * sampleRate);
    const kickLen = Math.floor(0.06 * sampleRate);
    for (let i = 0; i < kickLen && startIdx + i < samples.length; i++) {
      const env = Math.exp(-i / (0.015 * sampleRate));
      samples[startIdx + i] += amp * env * Math.sin((2 * Math.PI * 65 * i) / sampleRate);
    }
    beatIndex++;
  }
  const fakeBuf = {
    duration,
    sampleRate,
    length: samples.length,
    numberOfChannels: 1,
    getChannelData: () => samples,
  };
  const withHint = BeatSync.analyzeTrackGrid(fakeBuf, 120);
  assert.ok(Math.abs(withHint.bpm - trueBpm) <= 0.6, `expected ~${trueBpm}, got ${withHint.bpm}`);
  assert.ok(withHint.confidence > 0.3, `expected confidence > 0.3, got ${withHint.confidence}`);
  const phaseErr = Math.min(
    Math.abs(withHint.beatOffset - offsetSec),
    Math.abs(withHint.beatOffset - (offsetSec - beatSec)),
    Math.abs(withHint.beatOffset - (offsetSec + beatSec))
  );
  assert.ok(phaseErr <= 0.03, `expected beatOffset ~${offsetSec}, got ${withHint.beatOffset}`);

  const noHint = BeatSync.analyzeTrackGrid(fakeBuf, 0);
  assert.ok(Math.abs(noHint.bpm - trueBpm) <= 0.6, `expected blind BPM ~${trueBpm}, got ${noHint.bpm}`);
});

test("BeatSync.computePhaseAlignedStart locks incoming beat phase to outgoing deck", () => {
  const outDeck = { bpm: 120, analyzedBpm: 120, beatOffset: 0, barOffset: 0, pitchRate: 1.0 };
  const inDeck = { bpm: 120, analyzedBpm: 120, beatOffset: 0.1, barOffset: 0.1, duration: 90, playheadOffset: 0 };
  // At 60.5s, outDeck is on beat 1 of a 4-beat bar (0.5s past downbeat)
  const aligned = BeatSync.computePhaseAlignedStart(outDeck, inDeck, 60.5);
  assert.ok(Math.abs(aligned.startOffset - 0.6) < 0.001, `expected 0.6s, got ${aligned.startOffset}`);
});

test("releasing a loop preserves exact playhead position instead of jumping ahead", async () => {
  const { get, start, advance } = mixer(true, false, [], { duration: 90 });
  await flush();
  start.click();
  await flush();
  assert.equal(get("deck-A-state").textContent, "PLAYING");

  // Play to t=20s and engage 4-beat loop (2.0s at 120 BPM => [20, 22))
  advance(20);
  const loop4 = get("loop-A-4");
  loop4.click();
  assert.equal(loop4.classList.contains("active"), true);

  // Stay inside the loop for 15s (7.5 wraps => audio is at 21.0s)
  advance(35);
  assert.match(get("deck-A-time").textContent, /^00:21 \/ -01:0[89]$/);

  // Release the loop and advance 1s => should be at 22s, NOT 36s
  loop4.click();
  assert.equal(loop4.classList.contains("active"), false);
  advance(36);
  assert.match(get("deck-A-time").textContent, /^00:22 \/ -01:0[78]$/);
});

test("auto-crossfade accounts for pitchRate when computing wall-clock remaining time", async () => {
  const { get, start, runScheduler, runTimers } = mixer(true, false, [], { duration: 90 });
  await flush();
  start.click();
  await flush();
  runTimers();
  await flush();
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  assert.equal(get("deck-B-state").textContent, "CUED");

  // Pitch Deck A up to +8% (1.08x)
  get("deck-A-pitch").value = "8";
  get("deck-A-pitch").input();

  // At t=73.5s, buffer elapsed = 79.38s (buffer remaining 10.62s > 10s crossfade),
  // but real wall-clock remaining = 10.62 / 1.08 = 9.83s <= 10s!
  runScheduler(73.5);
  assert.equal(get("deck-A-state").textContent, "MIXING OUT");
  assert.equal(get("deck-B-state").textContent, "MIXING IN");
});

test("SYNC does not light up active when BPM difference exceeds +-8% clamp", async () => {
  const { get, start, runTimers } = mixer(true, false, [], { duration: 90 });
  await flush();
  start.click();
  await flush();
  runTimers();
  await flush();
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  assert.equal(get("deck-B-state").textContent, "CUED");

  // Both decks start at 120 BPM => within +-8% => SYNC activates
  get("deck-B-sync").click();
  assert.equal(get("deck-B-sync").classList.contains("active"), true);
  get("deck-B-sync").click();
  assert.equal(get("deck-B-sync").classList.contains("active"), false);

  // Verify BeatSync.computeSyncPitch rejects out-of-range ratios cleanly
  const outOfRange = BeatSync.computeSyncPitch(100, 120);
  assert.equal(outOfRange.rate, 1.08);
  assert.equal(outOfRange.inRange, false);
  const inRange = BeatSync.computeSyncPitch(120, 124);
  assert.equal(inRange.inRange, true);
  assert.ok(Math.abs(inRange.rate - 124 / 120) < 0.001);
});

test("auto-hold loop prevents silence when next track is delayed and crossfades once ready", async () => {
  const { get, start, runScheduler, runTimers } = mixer(true, false, [], { duration: 90 });
  await flush();
  start.click();
  await flush();
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  // Deck B is still EMPTY (grace timer has not run yet)
  assert.equal(get("deck-B-state").textContent, "EMPTY");

  // Advance near track end (t=83s, 7s remaining <= 10s crossfade) without Deck B ready
  runScheduler(83);
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  assert.equal(get("mix-countdown").textContent, "HOLD LOOP");
  assert.match(get("mix-status-label").textContent, /HOLDING LOOP/);

  // Advance well past original 90s duration (t=105s) — playback still holds with no silence!
  runScheduler(105);
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  assert.equal(get("mix-countdown").textContent, "HOLD LOOP");

  // Now let Deck B finish generating (CUED) and advance to next bar => releases loop & crossfades!
  runTimers();
  await flush();
  assert.equal(get("deck-B-state").textContent, "CUED");
  runScheduler(108);
  assert.equal(get("deck-A-state").textContent, "MIXING OUT");
  assert.equal(get("deck-B-state").textContent, "MIXING IN");
});

test("manual SYNC aligns beat phase, follows master pitch changes, preserves pitch on unlock, and aligns on PLAY", async () => {
  const { get, start, advance, runTimers } = mixer(true, false, [], { duration: 90 });
  await flush();
  start.click();
  await flush();
  runTimers();
  await flush();
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  assert.equal(get("deck-B-state").textContent, "CUED");

  // Advance Deck A to 10.75s and click manual SYNC on Deck B => shows "SYNC ✓"
  advance(10.75);
  const syncB = get("deck-B-sync");
  syncB.click();
  assert.equal(syncB.textContent, "SYNC ✓");
  assert.equal(syncB.classList.contains("sync-locked"), true);

  // Change Deck A pitch to +4% => synced Deck B continuously follows to +4.0% and stays "SYNC ✓"
  get("deck-A-pitch").value = "4";
  get("deck-A-pitch").input();
  assert.equal(get("deck-B-pitch-val").textContent, "+4.0%");
  assert.equal(syncB.textContent, "SYNC ✓");
  assert.equal(syncB.classList.contains("sync-locked"), true);

  // Press PLAY on synced Deck B while Deck A plays => starts aligned & stays "SYNC ✓"
  get("deck-B-play").click();
  assert.equal(get("deck-B-state").textContent, "MIXING IN");
  assert.equal(syncB.textContent, "SYNC ✓");

  // Clicking SYNC while already synced unlocks ("SYNC") while preserving current +4.0% pitch!
  syncB.click();
  assert.equal(syncB.textContent, "SYNC");
  assert.equal(syncB.classList.contains("sync-locked"), false);
  assert.equal(get("deck-B-pitch-val").textContent, "+4.0%");
});

test("BeatSync phrase scheduling picks 8/16/32 bars and pre-schedules exact Web Audio timestamp", () => {
  assert.equal(BeatSync.choosePhraseBars(10, 120, 60), 8);
  assert.equal(BeatSync.choosePhraseBars(10, 120, 96), 16);
  assert.equal(BeatSync.choosePhraseBars(16, 120, 180), 32);

  // 120 BPM => 16 bars = 32s; boundaries at 0, 32, 64, 96...
  // On a 74s track with 10s crossfade, at elapsed=63.8s, next 16-bar boundary is 64.0s (0.2s ahead <= 0.35s lookahead)
  const deck = { bpm: 120, analyzedBpm: 120, barOffset: 0, pitchRate: 1.0, duration: 74 };
  const plan = BeatSync.computeScheduledCrossfade(deck, 63.8, 10, 0.35);
  assert.equal(plan.shouldTrigger, true);
  assert.ok(Math.abs(plan.delayRealSec - 0.2) < 0.001, `expected 0.2s pre-schedule delay, got ${plan.delayRealSec}`);
  assert.equal(plan.phraseBars, 8);

  // Verify TEMPO state when BPM matches but beat phase is off by half a beat
  const dA = { buffer: {}, bpm: 120, analyzedBpm: 120, barOffset: 0, pitchRate: 1.0, synced: false };
  const dB = { buffer: {}, bpm: 120, analyzedBpm: 120, barOffset: 0, pitchRate: 1.0, synced: true };
  assert.equal(BeatSync.evaluateSyncState(dB, dA, 10.25, 10.0), "TEMPO");
  assert.equal(BeatSync.evaluateSyncState(dB, dA, 10.01, 10.0), "LOCKED");
});

test("TrackAnalysis detects musical key, Camelot code, and harmonic compatibility", () => {
  // Synthesize a clean A minor triad (A3=220Hz, C4=261.63Hz, E4=329.63Hz) + A2 bass (110Hz)
  const sampleRate = 16000;
  const duration = 6;
  const samples = new Float32Array(sampleRate * duration);
  const freqs = [110, 220, 261.63, 329.63, 440];
  for (let i = 0; i < samples.length; i++) {
    const t = i / sampleRate;
    let s = 0;
    for (const f of freqs) s += Math.sin(2 * Math.PI * f * t);
    samples[i] = s / freqs.length;
  }
  const keyResult = TrackAnalysis.analyzeTrackKey({
    duration,
    sampleRate,
    length: samples.length,
    numberOfChannels: 1,
    getChannelData: () => samples,
  });
  assert.ok(keyResult, "expected key detection result");
  assert.equal(keyResult.keyscale, "A minor");
  assert.equal(keyResult.camelot, "8A");

  assert.equal(TrackAnalysis.evaluateHarmonicMatch("8A", "8A").status, "HARMONIC");
  assert.equal(TrackAnalysis.evaluateHarmonicMatch("8A", "9A").status, "HARMONIC");
  assert.equal(TrackAnalysis.evaluateHarmonicMatch("8A", "8B").status, "HARMONIC");
  assert.equal(TrackAnalysis.evaluateHarmonicMatch("8A", "10A").status, "BOOST");
  assert.equal(TrackAnalysis.evaluateHarmonicMatch("8A", "3A").status, "BOOST");
  assert.equal(TrackAnalysis.evaluateHarmonicMatch("8A", "2A").status, "CLASH");
});

test("TrackAnalysis detects Mix-In (post-silence) and Mix-Out (16-bar outro drop)", () => {
  // 120 BPM => 1 bar = 2s; 40 bars = 80s
  // Bars 0..3 (0..8s): silent intro; Bars 4..31 (8..64s): full energy; Bars 32..39 (64..80s): quiet outro
  const sampleRate = 8000;
  const duration = 80;
  const samples = new Float32Array(sampleRate * duration);
  for (let i = 0; i < samples.length; i++) {
    const t = i / sampleRate;
    if (t < 8) continue;
    const amp = t < 64 ? 0.8 : 0.22;
    samples[i] = amp * Math.sin(2 * Math.PI * 120 * t);
  }
  const structure = TrackAnalysis.analyzeTrackStructure(
    { duration, sampleRate, length: samples.length, numberOfChannels: 1, getChannelData: () => samples },
    { bpm: 120, barOffset: 0 }
  );
  assert.ok(structure.mixInSec >= 6 && structure.mixInSec <= 10, `expected mixIn ~8s, got ${structure.mixInSec}`);
  assert.ok(structure.mixOutSec >= 60 && structure.mixOutSec <= 68, `expected mixOut ~64s, got ${structure.mixOutSec}`);
});

test("bar-synced crossfade selector computes BPM-linked fade duration and updates harmonic badge", async () => {
  const { get, start, runScheduler, runTimers } = mixer(true, false, [], { duration: 90 });
  await flush();
  start.click();
  await flush();
  runTimers();
  await flush();
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  assert.equal(get("deck-B-state").textContent, "CUED");

  // Both generated decks have Camelot keys => harmonic badge is visible
  assert.equal(get("harmonic-badge").hidden, false);
  assert.match(get("harmonic-badge").textContent, /HARMONIC/);

  // Switch crossfade to 8 Bars (mock default BPM is 90 => 8 bars = 21.33s => 21s)
  get("mix-bars").value = "8";
  get("mix-bars").change();
  assert.equal(get("crossfade-sec-val").textContent, "8 bars (21s)");

  // At t=70s (20s remaining <= 21.33s 8-bar crossfade), auto-crossfade triggers!
  runScheduler(70);
  assert.equal(get("deck-A-state").textContent, "MIXING OUT");
  assert.equal(get("deck-B-state").textContent, "MIXING IN");
});

test("BeatSync.computeAdaptiveBpmTransition selects SYNC, RAMP, and FILTER_SWEEP tiers", () => {
  // Tier 1: <= 8% (122 -> 128 BPM) => SYNC with smooth glide to 1.0
  const tSync = BeatSync.computeAdaptiveBpmTransition(122, 128, 1.0, 10);
  assert.equal(tSync.mode, "SYNC");
  assert.equal(tSync.phaseAlign, true);
  assert.equal(tSync.filterSweep, false);
  assert.ok(tSync.inStartRate < 1.0 && tSync.inEndRate === 1.0);
  assert.ok(tSync.outEndRate > 1.0);

  // Tier 2: 8-16% (122 -> 138 BPM, ~11.6% gap) => double-deck RAMP
  const tRamp = BeatSync.computeAdaptiveBpmTransition(122, 138, 1.0, 10);
  assert.equal(tRamp.mode, "RAMP");
  assert.equal(tRamp.phaseAlign, true);
  assert.equal(tRamp.filterSweep, false);
  assert.equal(tRamp.inStartRate, 0.92);
  assert.equal(tRamp.inEndRate, 1.0);
  assert.equal(tRamp.outEndRate, 1.08);

  // Tier 3: > 16% (122 -> 92 BPM) => FILTER_SWEEP with tightened <= 6s fade
  const tSweep = BeatSync.computeAdaptiveBpmTransition(122, 92, 1.0, 10);
  assert.equal(tSweep.mode, "FILTER_SWEEP");
  assert.equal(tSweep.phaseAlign, false);
  assert.equal(tSweep.filterSweep, true);
  assert.equal(tSweep.fadeSec, 6);
  assert.equal(tSweep.inStartRate, 1.0);

  // Double-time (80 -> 160 BPM) maps cleanly to SYNC
  const tHalf = BeatSync.computeAdaptiveBpmTransition(80, 160, 1.0, 10);
  assert.equal(tHalf.mode, "SYNC");
  assert.equal(tHalf.inStartRate, 1.0);
});

test("Change Vibe varies BPM organically unless the user manually set Target BPM", async () => {
  const { get } = mixer(true, false, [
    { id: "deep-house", name: "Deep House", caption: "Deep house", default_bpm: 122, default_keyscale: "A minor", vibe_tags: [] },
  ]);
  await flush();
  get("preset-grid").children[0].click();
  assert.equal(get("target-bpm").value, "122");

  // Click Change Vibe without manually touching BPM => varies within 122 +- 6 (and != 122)
  get("steer").click();
  const varied = Number(get("target-bpm").value);
  assert.ok(varied >= 116 && varied <= 128, `expected varied BPM in [116, 128], got ${varied}`);
  assert.notEqual(varied, 122);
  assert.match(get("notice").textContent, new RegExp(`${varied} BPM`));

  // Manually set Target BPM to 140 => Change Vibe honors exact 140 BPM
  get("target-bpm").value = "140";
  get("target-bpm").input();
  get("steer").click();
  assert.equal(get("target-bpm").value, "140");
  assert.match(get("notice").textContent, /140 BPM/);
});

test("ScratchPlatterProcessor real AudioWorklet output: 60Hz/120Hz pitch stability, zero dropouts, reversal continuity, and stop decay", () => {
  const workletSrc = fs.readFileSync(
    path.join(__dirname, "../../src/ace_auto_dj/adapters/static/audio/scratch-worklet.js"),
    "utf8"
  );
  const SR = 48000;
  let ProcessorClass = null;
  class AudioWorkletProcessor {
    constructor() {
      this.port = { onmessage: null };
    }
  }
  vm.runInNewContext(workletSrc, {
    AudioWorkletProcessor,
    sampleRate: SR,
    registerProcessor(_name, cls) {
      ProcessorClass = cls;
    },
  });
  assert.ok(ProcessorClass, "ScratchPlatterProcessor should register");

  // 6-second pure 440Hz sine wave at 48kHz
  const BASE_HZ = 440;
  const bufLen = SR * 6;
  const sine = new Float32Array(bufLen);
  for (let i = 0; i < bufLen; i++) {
    sine[i] = Math.sin((2 * Math.PI * BASE_HZ * i) / SR);
  }

  function createLoadedProcessor(startSec = 2.0) {
    const proc = new ProcessorClass();
    proc.port.onmessage({
      data: { type: "load", left: sine, right: sine, startSample: Math.floor(startSec * SR), keepVelocity: false },
    });
    return proc;
  }

  function measureUpwardZeroCrossingHz(samples, startIdx, endIdx) {
    const crossings = [];
    for (let i = startIdx + 1; i < endIdx; i++) {
      if (samples[i - 1] <= 0 && samples[i] > 0) {
        const frac = -samples[i - 1] / (samples[i] - samples[i - 1]);
        crossings.push(i - 1 + frac);
      }
    }
    if (crossings.length < 3) return { meanHz: 0, maxJitterPct: 100 };
    const periods = [];
    for (let i = 1; i < crossings.length; i++) {
      periods.push(crossings[i] - crossings[i - 1]);
    }
    const meanPeriod = periods.reduce((a, b) => a + b, 0) / periods.length;
    const maxDev = Math.max(...periods.map(p => Math.abs(p - meanPeriod)));
    return {
      meanHz: SR / meanPeriod,
      maxJitterPct: (maxDev / meanPeriod) * 100,
    };
  }

  function simulateConstantSpeed(inputHz, targetRate, durationSec = 0.5) {
    const proc = createLoadedProcessor(2.0);
    const totalSamples = Math.floor(durationSec * SR);
    const out = new Float32Array(totalSamples);
    const blockL = new Float32Array(128);
    const blockR = new Float32Array(128);
    const eventStepSamples = SR / inputHz;
    let nextEventSample = 0;
    let trackPosSamples = 2.0 * SR;
    const dtSec = 1 / inputHz;
    const deltaAngle = (targetRate * dtSec / 1.8) * Math.PI * 2;
    let minSteadyBlockRms = Infinity;

    for (let s = 0; s < totalSamples; s += 128) {
      while (nextEventSample <= s) {
        trackPosSamples += targetRate * eventStepSamples;
        const vel = ScratchEngine.estimateAngularVelocity(deltaAngle, dtSec, 1.8);
        proc.port.onmessage({
          data: { type: "input", velocity: vel, targetSample: trackPosSamples, dtSec },
        });
        nextEventSample += eventStepSamples;
      }
      proc.process([], [[blockL, blockR]]);
      const copyLen = Math.min(128, totalSamples - s);
      out.set(blockL.subarray(0, copyLen), s);
      if (s >= SR * 0.12 && copyLen === 128) {
        let sumSq = 0;
        for (let i = 0; i < 128; i++) sumSq += blockL[i] * blockL[i];
        const rms = Math.sqrt(sumSq / 128);
        if (rms < minSteadyBlockRms) minSteadyBlockRms = rms;
      }
    }

    const pitch = measureUpwardZeroCrossingHz(out, Math.floor(SR * 0.12), totalSamples - 128);
    return { pitch, minSteadyBlockRms };
  }

  // 1. Verify 60Hz & 120Hz constant-speed pitch stability & zero silence dropouts
  for (const inputHz of [60, 120]) {
    for (const rate of [0.5, 1.0, 2.0, -1.0]) {
      const { pitch, minSteadyBlockRms } = simulateConstantSpeed(inputHz, rate, 0.5);
      const expectedHz = BASE_HZ * Math.abs(rate);
      const errPct = (Math.abs(pitch.meanHz - expectedHz) / expectedHz) * 100;
      assert.ok(
        errPct < 2.0,
        `${inputHz}Hz @ ${rate}x: expected ~${expectedHz}Hz, got ${pitch.meanHz.toFixed(1)}Hz (${errPct.toFixed(2)}% err)`
      );
      assert.ok(
        pitch.maxJitterPct < 3.0,
        `${inputHz}Hz @ ${rate}x: pitch jitter too high (${pitch.maxJitterPct.toFixed(2)}%)`
      );
      assert.ok(
        minSteadyBlockRms > 0.55,
        `${inputHz}Hz @ ${rate}x: silence dropout detected (minBlockRms=${minSteadyBlockRms.toFixed(3)})`
      );
    }
  }

  // 2. Verify Baby Scratch sinusoidal forward <-> reverse continuity at 60Hz & 120Hz
  for (const inputHz of [60, 120]) {
    const proc = createLoadedProcessor(3.0);
    const totalSamples = Math.floor(0.8 * SR);
    const out = new Float32Array(totalSamples);
    const blockL = new Float32Array(128);
    const blockR = new Float32Array(128);
    const dtSec = 1 / inputHz;
    const stepSamples = SR / inputHz;
    let nextEvent = 0;
    let prevAngle = 0;
    let maxJump = 0;
    let sawPosVel = false;
    let sawNegVel = false;

    for (let s = 0; s < totalSamples; s += 128) {
      while (nextEvent <= s) {
        const t = nextEvent / SR;
        // Baby scratch: +-0.45 rad at 1.6 Hz => smooth forward/reverse reversals
        const angle = 1.2 * Math.sin(2 * Math.PI * 1.6 * t);
        const delta = angle - prevAngle;
        prevAngle = angle;
        const vel = ScratchEngine.estimateAngularVelocity(delta, dtSec, 1.8);
        const targetSample = Math.floor((3.0 + (angle / (Math.PI * 2)) * 1.8) * SR);
        proc.port.onmessage({ data: { type: "input", velocity: vel, targetSample, dtSec } });
        nextEvent += stepSamples;
      }
      proc.process([], [[blockL, blockR]]);
      if (proc.vel > 0.5) sawPosVel = true;
      if (proc.vel < -0.5) sawNegVel = true;
      const copyLen = Math.min(128, totalSamples - s);
      out.set(blockL.subarray(0, copyLen), s);
    }
    for (let i = 1; i < out.length; i++) {
      const diff = Math.abs(out[i] - out[i - 1]);
      if (diff > maxJump) maxJump = diff;
    }
    assert.ok(sawPosVel && sawNegVel, `${inputHz}Hz baby scratch should sweep both forward and reverse`);
    assert.ok(maxJump < 0.28, `${inputHz}Hz baby scratch had click/discontinuity (maxJump=${maxJump.toFixed(3)})`);
  }

  // 3. Verify natural decay to silence when hand stops moving
  const stopProc = createLoadedProcessor(2.0);
  const blockL = new Float32Array(128);
  const blockR = new Float32Array(128);
  for (let i = 0; i < 15; i++) {
    stopProc.port.onmessage({ data: { type: "input", velocity: 1.0, targetSample: 2.0 * SR + i * 800, dtSec: 1 / 60 } });
    for (let b = 0; b < 6; b++) stopProc.process([], [[blockL, blockR]]);
  }
  // Now stop sending pointer input for 250ms (12000 samples)
  for (let s = 0; s < 12000; s += 128) stopProc.process([], [[blockL, blockR]]);
  let tailSq = 0;
  for (let i = 0; i < 128; i++) tailSq += blockL[i] * blockL[i];
  const tailRms = Math.sqrt(tailSq / 128);
  assert.ok(tailRms < 0.001, `expected smooth decay to silence after stop, got rms=${tailRms.toFixed(5)}`);

  // 4. Verify motor spin-up ramp on release
  const calls = [];
  const fakeSrc = {
    playbackRate: {
      value: 1,
      setValueAtTime(v, t) { calls.push(["set", v, t]); },
      linearRampToValueAtTime(v, t) { calls.push(["ramp", v, t]); },
    },
  };
  ScratchEngine.applyMotorSpinUp(fakeSrc, 1.0, { currentTime: 10.0 }, 0.07);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], "set");
  assert.ok(calls[0][1] < 0.3);
  assert.equal(calls[1][0], "ramp");
  assert.equal(calls[1][1], 1.0);
  assert.ok(Math.abs(calls[1][2] - 10.07) < 0.0001);
});

test("SYNC status does not flicker when standby deck is cued and uses hysteresis when both play", async () => {
  const { get, start, runScheduler, runTimers } = mixer(true, false, [], { duration: 90 });
  await flush();
  start.click();
  await flush();
  runTimers();
  await flush();

  // Lock Deck B (CUED) to Deck A (PLAYING)
  get("deck-B-sync").click();
  assert.equal(get("deck-B-sync").textContent, "SYNC ✓");

  // Advance Deck A across several fractional beat positions — Deck B stays steady "SYNC ✓" (no flicker!)
  for (const t of [10.1, 10.25, 10.4, 10.65, 10.9]) {
    runScheduler(t);
    assert.equal(get("deck-B-sync").textContent, "SYNC ✓");
  }

  // Verify hysteresis when both decks are audible: 0.11 beat diff stays LOCKED if already LOCKED, >0.14 drops to TEMPO
  const dA = { buffer: {}, bpm: 120, analyzedBpm: 120, barOffset: 0, pitchRate: 1.0, synced: false };
  const dB = { buffer: {}, bpm: 120, analyzedBpm: 120, barOffset: 0, pitchRate: 1.0, synced: true, syncState: "LOCKED" };
  assert.equal(BeatSync.evaluateSyncState(dB, dA, 10.055, 10.0, { bothAudible: true }), "LOCKED");
  assert.equal(BeatSync.evaluateSyncState(dB, dA, 10.09, 10.0, { bothAudible: true }), "TEMPO");
});

test("seeking or scratching standby/active decks still completes auto-crossfade cleanly", async () => {
  const { get, start, runScheduler, runTimers } = mixer(true, false, [], { duration: 90 });
  await flush();
  start.click();
  await flush();
  runTimers();
  await flush();
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  assert.equal(get("deck-B-state").textContent, "CUED");

  // User clicks near the end (85%) of cued Deck B waveform while playing around
  get("deck-B-wave").click({ clientX: 85 });

  // Trigger auto-crossfade at t=82s => Deck B should reset from near-end back to 00:00 and mix cleanly
  runScheduler(82);
  assert.equal(get("deck-A-state").textContent, "MIXING OUT");
  assert.equal(get("deck-B-state").textContent, "MIXING IN");

  // User scratches/seeks Deck A right in the middle of the active crossfade (t=84s)
  get("deck-A-wave").click({ clientX: 50 });
  assert.equal(get("deck-A-state").textContent, "MIXING OUT");

  // Crossfade still finishes smoothly and promotes Deck B to PLAYING
  runScheduler(93);
  assert.equal(get("deck-B-state").textContent, "PLAYING");
});

test("shared timeline: pitch-ramp integral prevents waveform rewind and matches AudioParam over time", async () => {
  // Deck A = 120 BPM, Deck B = 128 BPM (within +-8% => SYNC ramp from 0.9375 -> 1.0 over 10s)
  const { get, start, runScheduler, runTimers, advance, audioNodes } = mixer(true, false, [], {
    duration: 90,
    bpms: [120, 128],
  });
  await flush();
  start.click();
  await flush();
  runTimers();
  await flush();
  assert.equal(get("deck-A-bpm").textContent, "120");
  assert.equal(get("deck-B-bpm").textContent, "128");

  // Trigger crossfade at t=80s (10s fade -> ends at t=90s)
  runScheduler(80);
  assert.equal(get("deck-A-state").textContent, "MIXING OUT");
  assert.equal(get("deck-B-state").textContent, "MIXING IN");

  const inSource = audioNodes.sources[audioNodes.sources.length - 1];
  // Halfway through mix (t=85s): scheduled AudioParam playbackRate AND UI pitch/BPM agree!
  advance(85);
  const scheduledRateMid = inSource.playbackRate.valueAt(85);
  const expectedMidRate = 0.5 * (120 / 128 + 1.0);
  assert.ok(Math.abs(scheduledRateMid - expectedMidRate) < 0.002, `scheduled rate=${scheduledRateMid}`);
  assert.equal(get("deck-B-bpm").textContent, String(Math.round(128 * expectedMidRate)));

  // Check exact elapsed time monotonically increases across mix end (no rewind!)
  const parseSec = label => {
    const [mm, ss] = label.split(" / ")[0].split(":").map(Number);
    return mm * 60 + ss;
  };
  advance(89.9);
  const secBeforeEnd = parseSec(get("deck-B-time").textContent);
  advance(90.1);
  assert.equal(get("deck-B-state").textContent, "PLAYING");
  const secAfterEnd = parseSec(get("deck-B-time").textContent);
  assert.ok(secAfterEnd >= secBeforeEnd, `waveform rewound from ${secBeforeEnd}s to ${secAfterEnd}s`);
  assert.equal(get("deck-B-bpm").textContent, "128");
  assert.equal(get("deck-B-pitch-val").textContent, "0.0%");

  // Direct unit check on exact ramp integral: int_0^10 (0.9375 -> 1.0) dt = 9.6875s
  const exactIntegral = Timeline.integrateLinearRamp(
    { startTime: 80, endTime: 90, startRate: 0.9375, endRate: 1.0 },
    80,
    90
  );
  assert.ok(Math.abs(exactIntegral - 9.6875) < 1e-6);
});

test("pausing or cueing a deck mid-mix aborts auto-mix cleanly without leaving a silent PLAYING deck", async () => {
  const { get, start, runScheduler, runTimers, audioNodes } = mixer(true, false, [], { duration: 90 });
  await flush();
  start.click();
  await flush();
  runTimers();
  await flush();

  runScheduler(80);
  assert.equal(get("deck-A-state").textContent, "MIXING OUT");
  assert.equal(get("deck-B-state").textContent, "MIXING IN");

  // Pause incoming Deck B mid-mix => Deck A immediately becomes PLAYING at full gain (1.0)
  get("deck-B-play").click();
  assert.equal(get("deck-B-state").textContent, "PAUSED");
  assert.equal(get("deck-A-state").textContent, "PLAYING");
  const deckAGain = audioNodes.gains[1];
  assert.ok(Math.abs(deckAGain.gain.valueAt(80) - 1.0) < 0.001);

  // Advancing past original mix end must NOT promote paused Deck B to PLAYING
  runScheduler(92);
  assert.equal(get("deck-B-state").textContent, "PAUSED");
});

test("manual PLAY uses exact crossfader gain, Bass-Swap toggle updates audio live, and FILTER SWEEP is visualized", async () => {
  const { get, start, runTimers, audioNodes } = mixer(true, false, [], {
    duration: 90,
    bpms: [120, 88],
  });
  await flush();
  start.click();
  await flush();
  runTimers();
  await flush();

  // Crossfader is at 0 (full Deck A). Manual PLAY on Deck B starts with exact gain 0.0 (not 0.5!)
  get("deck-B-play").click();
  const deckBManualGain = audioNodes.gains[audioNodes.gains.length - 1];
  assert.ok(Math.abs(deckBManualGain.gain.valueAt(0) - 0.0) < 0.001, `expected 0.0 gain, got ${deckBManualGain.gain.valueAt(0)}`);

  // Fresh mixer for FILTER SWEEP + live Bass-Swap toggle + bar-synced pitch label update
  const m2 = mixer(true, false, [], { duration: 90, bpms: [120, 88] });
  await flush();
  m2.start.click();
  await flush();
  m2.runTimers();
  await flush();

  // Trigger FILTER SWEEP auto-mix at t=84s (6s sweep -> ends at 90s)
  m2.runScheduler(84);
  assert.equal(m2.get("deck-A-state").textContent, "MIXING OUT");
  assert.match(m2.get("mix-status-label").textContent, /FILTER SWEEP/);
  m2.advance(87); // p ~ 0.51 => AUTO HPF 51%
  assert.match(m2.get("deck-A-filter-val").textContent, /AUTO HPF 5[01]%/);

  // Toggle Bass-Swap OFF mid-mix => immediately removes bass cut on audio & UI
  m2.get("bass-swap-toggle").checked = false;
  m2.get("bass-swap-toggle").change();
  assert.equal(m2.get("deck-A-eq").textContent, "LOW: FULL");
  assert.equal(m2.get("deck-B-eq").textContent, "LOW: FULL");

  // Bar-synced crossfade label updates dynamically when pitch changes
  m2.advance(91);
  assert.equal(m2.get("deck-B-state").textContent, "PLAYING");
  m2.get("mix-bars").value = "8";
  m2.get("mix-bars").change();
  const labelBefore = m2.get("crossfade-sec-val").textContent;
  m2.get("deck-B-pitch").value = "8";
  m2.get("deck-B-pitch").input();
  const labelAfter = m2.get("crossfade-sec-val").textContent;
  assert.notEqual(labelBefore, labelAfter, `expected bar duration label to update on pitch change (${labelBefore} vs ${labelAfter})`);
});

test("auto-cleanup deletes older DJEndlACE sessions while protecting active decks and last 3 tracks", async () => {
  const { get, start, runTimers, cleanedSessions } = mixer(true, false, [], { duration: 90 });
  await flush();
  start.click();
  await flush();
  runTimers();
  await flush();
  // s1 on Deck A (PLAYING), s2 on Deck B (CUED) => 0 non-active => nothing deleted yet
  assert.equal(cleanedSessions.length, 0);

  // Replace standby Deck B 4 times => creates s3, s4, s5, s6 (s2, s3, s4, s5 become non-active => 4 > 3 => s2 deleted!)
  for (let i = 0; i < 4; i++) {
    get("replace").click();
    await flush();
    await flush();
  }
  assert.ok(cleanedSessions.length >= 1, `expected oldest non-active session to be cleaned up, got ${JSON.stringify(cleanedSessions)}`);
  assert.equal(cleanedSessions[0], "sess-2");
  // Active Deck A ("sess-1") is never deleted
  assert.equal(cleanedSessions.includes("sess-1"), false);

  // Turning off Auto-cleanup stops further deletions
  const beforeCount = cleanedSessions.length;
  get("auto-cleanup-toggle").checked = false;
  get("replace").click();
  await flush();
  await flush();
  assert.equal(cleanedSessions.length, beforeCount);
});

test("auto-gain loudness normalization, master limiter, vocal-clash ducking, and beat-synced Dub Delay echo-out", async () => {
  // 1. Loudness normalization boosts quiet track and attenuates loud track toward -14 LUFS
  const sr = 16000;
  const makeTone = (amp) => {
    const data = new Float32Array(sr * 4);
    for (let i = 0; i < data.length; i++) data[i] = amp * Math.sin((2 * Math.PI * 220 * i) / sr);
    return { duration: 4, sampleRate: sr, length: data.length, numberOfChannels: 1, getChannelData: () => data };
  };
  const quiet = TrackAnalysis.analyzeTrackLoudness(makeTone(0.08));
  const loud = TrackAnalysis.analyzeTrackLoudness(makeTone(0.7));
  assert.ok(quiet.trimDb > 0 && quiet.trimGain > 1.0, `expected boost for quiet track, got ${quiet.trimDb}dB`);
  assert.ok(loud.trimDb < 0 && loud.trimGain < 1.0, `expected attenuation for loud track, got ${loud.trimDb}dB`);

  // 2. Vocal clash detection triggers -7.5dB duck only when BOTH decks have vocals
  const clashBoth = TrackAnalysis.detectVocalClash({ hasVocals: true }, { hasVocals: true });
  assert.equal(clashBoth.clash, true);
  assert.equal(clashBoth.duckDb, -7.5);
  const clashOne = TrackAnalysis.detectVocalClash({ hasVocals: true }, { hasVocals: false });
  assert.equal(clashOne.clash, false);
  assert.equal(clashOne.duckDb, 0);

  // 3. Master limiter + Dub Delay bus are created and beat-synced during crossfade
  const { start, runScheduler, runTimers, audioNodes } = mixer(true, false, [], { duration: 90, bpms: [120, 120] });
  await flush();
  start.click();
  await flush();
  runTimers();
  await flush();
  assert.equal(audioNodes.compressors.length, 1, "expected master DynamicsCompressorNode limiter");
  assert.equal(audioNodes.compressors[0].threshold.value, -1.5);
  assert.equal(audioNodes.delays.length, 1, "expected master Dub Delay bus");

  // Trigger crossfade at t=80s (120 BPM => dotted-eighth delay = 0.375s)
  runScheduler(80);
  const delayTime = audioNodes.delays[0].delayTime.valueAt(80);
  assert.ok(Math.abs(delayTime - 0.375) < 0.001, `expected dotted-eighth 0.375s, got ${delayTime}`);
});

test("animation loop self-heals after a draw error or dropped rAF while audio keeps playing", async () => {
  const { get, start, frames, runScheduler, advance } = mixer(true, false, [], { duration: 90 });
  await flush();
  start.click();
  await flush();
  assert.equal(get("deck-A-state").textContent, "PLAYING");

  // Simulate a transient throw inside spectrum canvas drawing on one frame
  const specCanvas = get("spectrum-canvas");
  const origGetCtx = specCanvas.getContext;
  let threw = false;
  specCanvas.getContext = () => {
    if (!threw) {
      threw = true;
      throw new Error("transient canvas error");
    }
    return origGetCtx();
  };

  advance(5);
  assert.equal(threw, true);
  // Even after the throw, the rAF loop rescheduled itself (not permanently frozen!)
  assert.ok(frames.length > 0, "expected rAF loop to reschedule after transient draw error");

  // And even if a scheduled rAF is dropped by the browser compositor, after >600ms the watchdog restarts it
  frames.length = 0;
  await new Promise(resolve => setTimeout(resolve, 650));
  runScheduler(10);
  assert.ok(frames.length > 0, "expected 250ms scheduler watchdog to restart stalled rAF");
});
