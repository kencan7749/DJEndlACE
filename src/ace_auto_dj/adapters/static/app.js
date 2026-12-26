(() => {
  "use strict";

  const BeatSync = globalThis.DJBeatSync;
  const MixerCurves = globalThis.DJMixerCurves;
  const TrackAnalysis = globalThis.DJTrackAnalysis;
  const ScratchEngine = globalThis.DJScratchEngine;
  const Timeline = globalThis.DJTimeline;

  const LOW_PASS_OPEN_HZ = MixerCurves ? MixerCurves.LOW_PASS_OPEN_HZ : 20;
  const BASS_CUT_HZ = MixerCurves ? MixerCurves.BASS_CUT_HZ : 280;
  const CURVE_SAMPLES = 64;
  const VINYL_SEC_PER_TURN = 1.8;
  const PRELOAD_GRACE_MS = 8000;
  const SHORT_TRACK_IMMEDIATE_SEC = 65;
  const MAX_COMBINED_TEXT_CHARS = 4096;

  const state = {
    queue: [],
    automatic: null,
    vibeDirty: false,
    bpmTouched: false,
    running: false,
    available: false,
    localOnly: false,
    frame: null,
    lastTickAt: 0,
    runToken: 0,
    activeDeck: null,
    mixing: false,
    manualBlend: false,
    crossfader: 0,
    mixStartCtxTime: 0,
    mixDuration: 10,
    mixFrom: null,
    mixTo: null,
    mixToWasCued: false,
    mixMode: "SYNC",
    mixFilterSweep: false,
    mixVocalDuck: false,
    mixOutStartRate: 1.0,
    mixOutEndRate: 1.0,
    mixInStartRate: 1.0,
    mixInEndRate: 1.0,
    lowKill: { A: false, B: false },
    trackCounter: 0,
    recentVocals: [],
    preset: null,
    connection: "checking",
    checking: false,
    overlayDismissed: false,
    waitSince: Date.now(),
    preferredKeyscale: "A minor",
    history: [],
    generatedSessions: [],
    audioCtx: null,
    masterGain: null,
    masterLimiter: null,
    delayInput: null,
    delayNode: null,
    delayFilter: null,
    delayFeedback: null,
    delayReturn: null,
    analyser: null,
    freqBins: null,
    timeBins: null,
    peakCaps: new Float32Array(48),
    spectrumGrad: null,
    spectrumGradHeight: 0,
    generation: createEmptyGeneration(),
    decks: {
      A: createEmptyDeck("A"),
      B: createEmptyDeck("B"),
    },
  };

  function createEmptyGeneration() {
    return {
      active: false,
      targetDeckId: null,
      sessionId: null,
      token: 0,
      progress: 0,
      stage: "Idle",
      error: null,
      startedAt: 0,
      graceTimer: null,
      graceUntil: 0,
      pendingArgs: null,
      stopPromise: null,
    };
  }

  function createEmptyDeck(id) {
    return {
      id,
      status: "EMPTY",
      sessionId: null,
      buffer: null,
      peaks: null,
      source: null,
      trimGainNode: null,
      filter: null,
      vocalDuckFilter: null,
      fxFilter: null,
      gainNode: null,
      delaySend: null,
      startCtxTime: 0,
      playheadOffset: 0,
      cuePoint: 0,
      duration: 0,
      bpm: null,
      analyzedBpm: null,
      beatOffset: 0,
      barOffset: 0,
      beatConfidence: 0,
      mixInSec: 0,
      mixOutSec: null,
      sections: [],
      barVocalScores: [],
      trimDb: 0,
      trimGain: 1.0,
      vocalDucked: false,
      pitchRate: 1.0,
      pitchRamp: null,
      filterAmount: 0,
      autoFilterSweep: false,
      autoFilterSweepPct: 0,
      loopBeats: 0,
      loopStart: 0,
      loopEnd: 0,
      autoHoldLoop: false,
      autoHoldSince: 0,
      synced: false,
      syncState: "OFF",
      keyscale: null,
      camelot: null,
      caption: "",
      prompt: "",
      hasVocals: false,
      transitionLabel: "--",
      currentGain: 0,
      bassCut: false,
      vinylAngle: 0,
      waveDirty: true,
      scratch: null,
    };
  }

  const dom = {
    queue: document.getElementById("queue"),
    enqueue: document.getElementById("enqueue"),
    replace: document.getElementById("replace"),
    steer: document.getElementById("steer"),
    textBudget: document.getElementById("text-budget"),
    notice: document.getElementById("notice"),
    elapsed: document.getElementById("elapsed"),
    recheck: document.getElementById("recheck"),
    guide: document.getElementById("session-guide"),
    summaryNow: document.getElementById("summary-now"),
    summaryNext: document.getElementById("summary-next"),
    summaryApply: document.getElementById("summary-apply"),
    btnStartStop: document.getElementById("btn-start-stop"),
    btnStartStopLabel: document.getElementById("btn-start-stop-label"),
    btnMixNow: document.getElementById("btn-mix-now"),
    masterVolume: document.getElementById("master-volume"),
    masterVolumeVal: document.getElementById("master-volume-val"),
    aceStatusPill: document.getElementById("ace-status-pill"),
    aceStatusText: document.getElementById("ace-status-text"),
    loadingOverlay: document.getElementById("loading-overlay"),
    overlayStatus: document.getElementById("overlay-status"),
    overlayElapsed: document.getElementById("overlay-elapsed"),
    btnDismissOverlay: document.getElementById("btn-dismiss-overlay"),
    crossfader: document.getElementById("crossfader"),
    crossfadeSec: document.getElementById("crossfade-sec"),
    crossfadeSecVal: document.getElementById("crossfade-sec-val"),
    mixBars: document.getElementById("mix-bars"),
    harmonicBadge: document.getElementById("harmonic-badge"),
    bassSwapToggle: document.getElementById("bass-swap-toggle"),
    autoCleanupToggle: document.getElementById("auto-cleanup-toggle"),
    bassSwapIndicator: document.getElementById("bass-swap-indicator"),
    btnKillA: document.getElementById("btn-kill-a"),
    btnKillB: document.getElementById("btn-kill-b"),
    mixStatusLabel: document.getElementById("mix-status-label"),
    mixCountdown: document.getElementById("mix-countdown"),
    masterDb: document.getElementById("master-db"),
    vuLeft: document.getElementById("vu-left"),
    vuRight: document.getElementById("vu-right"),
    genStage: document.getElementById("gen-stage"),
    genPct: document.getElementById("gen-pct"),
    genBar: document.getElementById("gen-bar"),
    btnPrepNow: document.getElementById("btn-prep-now"),
    btnCancelGen: document.getElementById("btn-cancel-gen"),
    spectrumCanvas: document.getElementById("spectrum-canvas"),
    moreGenres: document.getElementById("more-genres"),
    presetGrid: document.getElementById("preset-grid"),
    vibeCaption: document.getElementById("vibe-caption"),
    vibeProvider: document.getElementById("vibe-provider"),
    btnGenVibe: document.getElementById("btn-gen-vibe"),
    btnClearVibe: document.getElementById("btn-clear-vibe"),
    vibeExampleBadge: document.getElementById("vibe-example-badge"),
    vibeLyrics: document.getElementById("vibe-lyrics"),
    lyricProvider: document.getElementById("lyric-provider"),
    btnGenLyrics: document.getElementById("btn-gen-lyrics"),
    btnClearLyrics: document.getElementById("btn-clear-lyrics"),
    lyricsSourceBadge: document.getElementById("lyrics-source-badge"),
    apiSetupHint: document.getElementById("api-setup-hint"),
    targetBpm: document.getElementById("target-bpm"),
    targetBpmVal: document.getElementById("target-bpm-val"),
    trackDuration: document.getElementById("track-duration"),
    trackDurationVal: document.getElementById("track-duration-val"),
    nextPlanPreview: document.getElementById("next-plan-preview"),
    setlistList: document.getElementById("setlist-list"),
    historyCount: document.getElementById("history-count"),
    decks: {
      A: queryDeckDom("A"),
      B: queryDeckDom("B"),
    },
  };

  function queryDeckDom(id) {
    return {
      card: document.getElementById(`deck-card-${id}`),
      state: document.getElementById(`deck-${id}-state`),
      bpm: document.getElementById(`deck-${id}-bpm`),
      key: document.getElementById(`deck-${id}-key`),
      camelot: document.getElementById(`deck-${id}-camelot`),
      vinyl: document.getElementById(`deck-${id}-vinyl`),
      wave: document.getElementById(`deck-${id}-wave`),
      time: document.getElementById(`deck-${id}-time`),
      eq: document.getElementById(`deck-${id}-eq`),
      instructions: document.getElementById(`deck-${id}-instructions`),
      prompt: document.getElementById(`deck-${id}-prompt`),
      caption: document.getElementById(`deck-${id}-caption`),
      transition: document.getElementById(`deck-${id}-transition`),
      gain: document.getElementById(`deck-${id}-gain`),
      play: document.getElementById(`deck-${id}-play`),
      cue: document.getElementById(`deck-${id}-cue`),
      sync: document.getElementById(`deck-${id}-sync`),
      save: document.getElementById(`deck-${id}-save`),
      filter: document.getElementById(`deck-${id}-filter`),
      filterVal: document.getElementById(`deck-${id}-filter-val`),
      pitch: document.getElementById(`deck-${id}-pitch`),
      pitchVal: document.getElementById(`deck-${id}-pitch-val`),
    };
  }

  function otherDeckId(id) {
    return id === "A" ? "B" : "A";
  }

  function formatTime(sec) {
    return MixerCurves ? MixerCurves.formatTime(sec) : "00:00";
  }

  function configureAudioSession() {
    try {
      if (typeof navigator !== "undefined" && navigator.audioSession) {
        navigator.audioSession.type = "playback";
      }
    } catch {
      // Ignore on browsers without mutable AudioSession API.
    }
  }

  function unlockAudioContext(ctx) {
    if (!ctx) return;
    configureAudioSession();
    if (ctx.state && ctx.state !== "running" && typeof ctx.resume === "function") {
      try {
        const res = ctx.resume();
        if (res && typeof res.catch === "function") res.catch(() => {});
      } catch {
        // Ignore resume errors outside a user gesture.
      }
    }
    if (
      !state.audioUnlocked &&
      typeof ctx.createBuffer === "function" &&
      typeof ctx.createBufferSource === "function"
    ) {
      try {
        const silent = ctx.createBuffer(1, 1, ctx.sampleRate || 48000);
        const src = ctx.createBufferSource();
        src.buffer = silent;
        src.connect(ctx.destination);
        src.start(0);
        state.audioUnlocked = true;
      } catch {
        // Retry on next user gesture.
      }
    }
  }

  function startAudioKeepAlive(ctx) {
    if (
      state.keepAliveSource ||
      !ctx ||
      typeof ctx.createBuffer !== "function" ||
      typeof ctx.createBufferSource !== "function"
    ) {
      return;
    }
    try {
      const sampleRate = ctx.sampleRate || 48000;
      const silent = ctx.createBuffer(1, Math.min(sampleRate, 4096), sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.loop = true;
      src.connect(ctx.destination);
      src.start(0);
      state.keepAliveSource = src;
    } catch {
      // Optional keep-alive for mobile browsers during async track generation.
    }
  }

  function stopAudioKeepAlive() {
    if (!state.keepAliveSource) return;
    try {
      state.keepAliveSource.stop();
      state.keepAliveSource.disconnect();
    } catch {
      // Already stopped.
    }
    state.keepAliveSource = null;
  }

  function ensureAudioContext() {
    configureAudioSession();
    if (!state.audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      try {
        state.audioCtx = new AudioCtx({ sampleRate: 48000 });
      } catch {
        state.audioCtx = new AudioCtx();
      }
      state.masterGain = state.audioCtx.createGain();
      state.masterGain.gain.value = Number(dom.masterVolume.value) / 100;
      state.analyser = state.audioCtx.createAnalyser();
      state.analyser.fftSize = 256;
      state.analyser.smoothingTimeConstant = 0.78;
      state.freqBins = new Uint8Array(state.analyser.frequencyBinCount);
      state.timeBins = new Uint8Array(state.analyser.frequencyBinCount);
      if (typeof state.audioCtx.createDynamicsCompressor === "function") {
        const limiter = state.audioCtx.createDynamicsCompressor();
        if (limiter.threshold) limiter.threshold.value = -1.5;
        if (limiter.knee) limiter.knee.value = 3.0;
        if (limiter.ratio) limiter.ratio.value = 12.0;
        if (limiter.attack) limiter.attack.value = 0.003;
        if (limiter.release) limiter.release.value = 0.12;
        state.masterLimiter = limiter;
        state.masterGain.connect(limiter);
        limiter.connect(state.analyser);
      } else {
        state.masterGain.connect(state.analyser);
      }
      state.analyser.connect(state.audioCtx.destination);
      if (typeof state.audioCtx.createDelay === "function") {
        const delayInput = state.audioCtx.createGain();
        const delayNode = state.audioCtx.createDelay(2.0);
        if (delayNode.delayTime) delayNode.delayTime.value = 0.375;
        const delayFilter = state.audioCtx.createBiquadFilter();
        delayFilter.type = "highpass";
        delayFilter.frequency.value = 450;
        const delayFeedback = state.audioCtx.createGain();
        delayFeedback.gain.value = 0.42;
        const delayReturn = state.audioCtx.createGain();
        delayReturn.gain.value = 0.4;
        delayInput.connect(delayNode);
        delayNode.connect(delayFilter);
        delayFilter.connect(delayFeedback);
        delayFeedback.connect(delayNode);
        delayFilter.connect(delayReturn);
        delayReturn.connect(state.masterGain);
        state.delayInput = delayInput;
        state.delayNode = delayNode;
        state.delayFilter = delayFilter;
        state.delayFeedback = delayFeedback;
        state.delayReturn = delayReturn;
      }
      if (ScratchEngine) ScratchEngine.preloadWorklet(state.audioCtx);
    }
    unlockAudioContext(state.audioCtx);
    return state.audioCtx;
  }

  function computePeaks(audioBuffer, numBuckets = 240) {
    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0;
    const blockSize = Math.max(1, Math.floor(ch0.length / numBuckets));
    const peaks = new Float32Array(numBuckets);
    for (let i = 0; i < numBuckets; i++) {
      const start = i * blockSize;
      const end = Math.min(ch0.length, start + blockSize);
      let maxVal = 0;
      const stride = Math.max(1, Math.floor((end - start) / 48));
      for (let j = start; j < end; j += stride) {
        const v = Math.max(Math.abs(ch0[j]), Math.abs(ch1[j]));
        if (v > maxVal) maxVal = v;
      }
      peaks[i] = maxVal;
    }
    return peaks;
  }

  function buildEqualPowerCurves(samples) {
    return MixerCurves.buildEqualPowerCurves(samples);
  }

  function computeBassSwapPair(p) {
    return MixerCurves.computeBassSwapPair(p);
  }

  function buildBassSwapCurves(samples) {
    return MixerCurves.buildBassSwapCurves(samples);
  }

  function getDeckEffectiveBpm(deck) {
    return deck.analyzedBpm || deck.bpm || 120;
  }

  function getDeckCurrentPitchRate(deck) {
    if (deck.pitchRamp && state.audioCtx && Timeline) {
      return Timeline.evalLinearRamp(deck.pitchRamp, state.audioCtx.currentTime);
    }
    return deck.pitchRate || 1.0;
  }

  function freezeDeckPitchRamp(deck, now) {
    if (!deck) return;
    const curRate = getDeckCurrentPitchRate(deck);
    if (isDeckAudible(deck) && state.audioCtx) {
      deck.playheadOffset = getDeckElapsed(deck);
      deck.startCtxTime = now;
    }
    deck.pitchRate = curRate;
    deck.pitchRamp = null;
    if (deck.source && deck.source.playbackRate) {
      if (typeof deck.source.playbackRate.cancelScheduledValues === "function") {
        deck.source.playbackRate.cancelScheduledValues(now);
      }
      if (typeof deck.source.playbackRate.setValueAtTime === "function") {
        deck.source.playbackRate.setValueAtTime(curRate, now);
      } else {
        deck.source.playbackRate.value = curRate;
      }
    }
  }

  function getDeckRealRemaining(deck) {
    return BeatSync.computeRealRemaining(deck.duration, getDeckElapsed(deck), getDeckCurrentPitchRate(deck));
  }

  function getRequestedCrossfadeSec(deck) {
    const rawBars = dom.mixBars ? Number(dom.mixBars.value) : 0;
    if (rawBars === 4 || rawBars === 8 || rawBars === 16) {
      const effBpm = deck ? getDeckEffectiveBpm(deck) * getDeckCurrentPitchRate(deck) : 120;
      return Math.min(36, (rawBars * 4 * 60) / Math.max(60, effBpm));
    }
    return Number(dom.crossfadeSec.value);
  }

  function updateCrossfadeLabel() {
    if (!dom.crossfadeSecVal) return;
    const rawBars = dom.mixBars ? Number(dom.mixBars.value) : 0;
    const active = state.activeDeck ? state.decks[state.activeDeck] : state.decks.A;
    if (rawBars === 4 || rawBars === 8 || rawBars === 16) {
      const sec = Math.round(getRequestedCrossfadeSec(active));
      dom.crossfadeSecVal.textContent = `${rawBars} bars (${sec}s)`;
    } else {
      dom.crossfadeSecVal.textContent = `${dom.crossfadeSec.value}s`;
    }
  }

  function updateHarmonicBadge() {
    if (!dom.harmonicBadge || !TrackAnalysis) return;
    const match = TrackAnalysis.evaluateHarmonicMatch(state.decks.A.camelot, state.decks.B.camelot);
    if (match.status === "NONE") {
      dom.harmonicBadge.hidden = true;
      dom.harmonicBadge.textContent = "";
      dom.harmonicBadge.className = "harmonic-badge";
      return;
    }
    dom.harmonicBadge.hidden = false;
    dom.harmonicBadge.textContent = match.label;
    dom.harmonicBadge.title = match.detail;
    const cls =
      match.status === "HARMONIC"
        ? "harmonic-ok"
        : match.status === "BOOST"
          ? "harmonic-boost"
          : "harmonic-clash";
    dom.harmonicBadge.className = `harmonic-badge ${cls}`;
  }

  function isDeckAudible(deck) {
    return deck.status === "PLAYING" || deck.status === "MIXING_IN" || deck.status === "MIXING_OUT";
  }

  function getDeckElapsed(deck) {
    if (!deck.duration) return 0;
    const now = state.audioCtx ? state.audioCtx.currentTime : 0;
    if (Timeline) {
      return Timeline.computeDeckPosition(deck, now, isDeckAudible(deck));
    }
    if (deck.scratch) return Math.max(0, Math.min(deck.duration, deck.playheadOffset));
    if (state.audioCtx && isDeckAudible(deck)) {
      let elapsed = deck.playheadOffset + (now - deck.startCtxTime) * deck.pitchRate;
      if (deck.loopBeats > 0 && deck.loopEnd > deck.loopStart && elapsed >= deck.loopStart) {
        const len = deck.loopEnd - deck.loopStart;
        elapsed = deck.loopStart + ((elapsed - deck.loopStart) % len);
      }
      return Math.max(0, Math.min(deck.duration, elapsed));
    }
    return Math.max(0, Math.min(deck.duration, deck.playheadOffset));
  }

  function setDeckStatus(deck, status) {
    deck.status = status;
    const d = dom.decks[deck.id];
    const spinning = isDeckAudible(deck);
    d.card.classList.toggle("spinning", spinning);
    d.card.classList.toggle("deck-loaded", Boolean(deck.buffer));
    d.card.classList.toggle("scratching", status === "SCRATCHING");
    const el = d.state;
    el.textContent = status.replace("_", " ");
    el.className = "state-badge";
    if (status === "PLAYING") el.classList.add("state-playing");
    else if (status === "CUED") el.classList.add("state-cued");
    else if (status === "PREV") el.classList.add("state-prev");
    else if (status === "PAUSED") el.classList.add("state-paused");
    else if (status === "MIXING_IN" || status === "MIXING_OUT") el.classList.add("state-mixing");
    else if (status === "SCRATCHING") el.classList.add("state-scratching");
    else if (status === "ERROR") el.classList.add("state-error");
    else el.classList.add("state-idle");
    deck.waveDirty = true;
    updateMixNowButton();
    updateGuide();
  }

  function formatFilterLabel(amount) {
    if (Math.abs(amount) <= 3) return "FLAT";
    return amount < 0 ? `LPF ${Math.abs(amount)}%` : `HPF ${amount}%`;
  }

  function updateDeckSyncUi(deck) {
    const d = dom.decks[deck.id];
    if (!d || !d.sync) return;
    const other = state.decks[otherDeckId(deck.id)];
    const loaded = Boolean(deck.buffer);
    const syncState = BeatSync.evaluateSyncState(
      deck,
      other,
      getDeckElapsed(deck),
      getDeckElapsed(other),
      {
        bothAudible: isDeckAudible(deck) && isDeckAudible(other),
        mixing: state.mixing && state.mixMode === "SYNC" && (deck.id === state.mixFrom || deck.id === state.mixTo),
      }
    );
    deck.syncState = syncState;
    d.sync.disabled = !loaded || !deck.bpm || !other.bpm;
    d.sync.classList.toggle("active", deck.synced);
    d.sync.classList.toggle("sync-locked", syncState === "LOCKED");
    d.sync.classList.toggle("sync-tempo", syncState === "TEMPO");
    d.sync.classList.toggle("sync-drift", syncState === "DRIFT");
    if (syncState === "LOCKED") {
      d.sync.textContent = "SYNC ✓";
      d.sync.title = "Synced (BPM and beat locked) — click to turn SYNC off (keeps current pitch)";
    } else if (syncState === "TEMPO") {
      d.sync.textContent = "SYNC BPM";
      d.sync.title = "BPM matched, beat phase offset — click to re-align beat";
    } else if (syncState === "DRIFT") {
      d.sync.textContent = "SYNC !";
      d.sync.title = "Out of sync (±8% limit or tempo drift) — click to re-sync";
    } else {
      d.sync.textContent = "SYNC";
      d.sync.title = "Match BPM and beat phase to the other deck";
    }
  }

  function renderDeckMetadata(deck) {
    const d = dom.decks[deck.id];
    const baseBpm = deck.analyzedBpm || deck.bpm;
    const curRate = getDeckCurrentPitchRate(deck);
    const effectiveBpm = baseBpm ? Math.round(baseBpm * curRate) : null;
    d.bpm.textContent = effectiveBpm ? String(effectiveBpm) : "--";
    d.key.textContent = deck.keyscale || "--";
    d.camelot.textContent = deck.camelot || "--";
    d.caption.textContent = deck.caption || "—";
    d.transition.textContent = deck.transitionLabel || "--";
    if (d.prompt.textContent !== deck.prompt) {
      d.instructions.open = false;
      d.instructions.hidden = !deck.prompt;
      d.prompt.textContent = deck.prompt;
    }
    d.gain.textContent = `GAIN ${Math.round(deck.currentGain * 100)}%`;
    const cut = deck.bassCut || state.lowKill[deck.id];
    d.eq.textContent = cut ? `LOW: CUT ${BASS_CUT_HZ}Hz` : "LOW: FULL";
    d.eq.className = `eq-badge ${cut ? "eq-cut" : "eq-full"}`;
    if (d.vinyl && !deck.buffer) {
      d.vinyl.style.transform = "";
    }

    const loaded = Boolean(deck.buffer);
    const audible = isDeckAudible(deck);
    if (d.play) {
      d.play.disabled = !loaded;
      d.play.textContent = audible ? "PAUSE" : "PLAY";
      d.play.classList.toggle("active", audible);
    }
    if (d.cue) d.cue.disabled = !loaded;
    updateDeckSyncUi(deck);
    if (d.save) {
      d.save.hidden = !deck.sessionId;
      if (deck.sessionId) {
        d.save.href = `/api/sessions/${encodeURIComponent(deck.sessionId)}/mp3`;
        d.save.setAttribute("download", `djendlace-${deck.sessionId}.mp3`);
      }
    }
    if (d.filter) d.filter.value = String(Math.round(deck.filterAmount));
    if (d.filterVal) {
      d.filterVal.textContent = deck.autoFilterSweep
        ? `AUTO HPF ${Math.round(deck.autoFilterSweepPct)}%`
        : formatFilterLabel(Math.round(deck.filterAmount));
    }
    const pitchPct = (curRate - 1) * 100;
    if (d.pitch) d.pitch.value = String(Number(pitchPct.toFixed(1)));
    if (d.pitchVal) d.pitchVal.textContent = `${pitchPct > 0 ? "+" : ""}${pitchPct.toFixed(1)}%`;
    for (const btn of document.querySelectorAll(`.loop-btn[data-deck="${deck.id}"]`)) {
      btn.disabled = !loaded;
      btn.classList.toggle("active", deck.loopBeats === Number(btn.dataset.loop));
    }
  }

  function renderPipeline() {
    const g = state.generation;
    let stageText = g.stage;
    if (g.graceTimer && g.graceUntil > Date.now() && !g.active) {
      const waitSec = Math.max(1, Math.ceil((g.graceUntil - Date.now()) / 1000));
      stageText = `Auto-prep for Deck ${g.targetDeckId} in ${waitSec}s…`;
    }
    dom.genStage.textContent = stageText;
    const pct = Math.max(0, Math.min(100, Math.round(g.progress)));
    dom.genPct.textContent = `${pct}%`;
    dom.genBar.style.width = `${pct}%`;
    dom.btnPrepNow.hidden = !g.graceTimer || g.active;
    dom.btnCancelGen.hidden = !g.active && !g.graceTimer;
    updateLiveSummary();
  }

  function updateLiveSummary() {
    const active = state.activeDeck ? state.decks[state.activeDeck] : null;
    const standby = state.activeDeck ? state.decks[otherDeckId(state.activeDeck)] : null;
    const g = state.generation;

    if (dom.summaryNow) {
      if (state.mixing && state.mixFrom && state.mixTo) {
        dom.summaryNow.textContent = `Mixing Deck ${state.mixFrom} → Deck ${state.mixTo}`;
      } else if (state.manualBlend) {
        dom.summaryNow.textContent = `Manual blend (Deck A + Deck B)`;
      } else if (active && active.buffer) {
        const bpm = active.bpm ? `${Math.round(active.bpm * active.pitchRate)} BPM` : "-- BPM";
        const key = active.camelot ? ` · ${active.camelot}` : "";
        dom.summaryNow.textContent = `Deck ${active.id} · ${active.caption} (${bpm}${key})`;
      } else if (state.running) {
        dom.summaryNow.textContent = "Loading…";
      } else {
        dom.summaryNow.textContent = "—";
      }
    }

    if (dom.summaryNext) {
      if (standby?.status === "CUED") {
        dom.summaryNext.textContent = `Deck ${standby.id} · ${standby.caption}`;
      } else if (g.active) {
        dom.summaryNext.textContent = `${g.stage} (${Math.round(g.progress)}%)`;
      } else if (g.graceTimer && g.graceUntil > Date.now()) {
        const waitSec = Math.max(1, Math.ceil((g.graceUntil - Date.now()) / 1000));
        dom.summaryNext.textContent = state.queue.length
          ? `Queued: ${state.queue[0].file?.name || state.queue[0].label}`
          : `Auto-prep Deck ${g.targetDeckId} in ${waitSec}s`;
      } else if (state.queue.length) {
        dom.summaryNext.textContent = `Queued (${state.queue.length}): ${state.queue[0].file?.name || state.queue[0].label}`;
      } else if (state.running) {
        dom.summaryNext.textContent = `Auto · ${state.automatic?.label || "Deep House"}`;
      } else {
        dom.summaryNext.textContent = "—";
      }
    }

    if (dom.summaryApply) {
      if (!state.running) {
        dom.summaryApply.textContent = state.queue.length ? "After queue" : "Opening track";
      } else if (g.graceTimer && !g.active) {
        dom.summaryApply.textContent = "Change Vibe now → before auto-prep";
      } else if (standby?.status === "CUED") {
        dom.summaryApply.textContent = `Play Next → Deck ${standby.id} · Change Vibe → after`;
      } else if (g.active) {
        dom.summaryApply.textContent = "Play Next → cancels & replaces · Change Vibe → after";
      } else {
        dom.summaryApply.textContent = "Next auto-mix track";
      }
    }
  }

  function updateNextPreview() {
    const bpm = Number(dom.targetBpm.value);
    const dur = Number(dom.trackDuration.value);
    const active = state.activeDeck ? state.decks[state.activeDeck] : null;
    const keyHint = active?.camelot ? ` · from ${active.camelot}` : "";
    dom.nextPlanPreview.textContent = `Target ${bpm} BPM · ${dur}s${keyHint}`;
  }

  function markVibeDirty(dirty) {
    state.vibeDirty = Boolean(dirty && state.running);
    dom.steer.classList.toggle("dirty", state.vibeDirty);
  }

  function getTextBudget() {
    const req = readRequest();
    const total = req.caption.length + req.lyrics.length;
    const overBy = Math.max(0, total - MAX_COMBINED_TEXT_CHARS);
    return { total, overBy, overLimit: overBy > 0 };
  }

  function updateTextBudget() {
    const { total, overBy, overLimit } = getTextBudget();
    if (dom.textBudget) {
      dom.textBudget.textContent = overLimit
        ? `${total} / ${MAX_COMBINED_TEXT_CHARS} chars (+${overBy} over)`
        : `${total} / ${MAX_COMBINED_TEXT_CHARS} chars`;
      dom.textBudget.classList.toggle("over-limit", overLimit);
      dom.textBudget.classList.toggle("near-limit", !overLimit && total >= 3600);
    }
    if (dom.enqueue) dom.enqueue.disabled = overLimit;
    if (overLimit) {
      dom.notice.textContent =
        `Prompt + lyrics exceed ACE Music's ${MAX_COMBINED_TEXT_CHARS}-character limit by ${overBy} chars. Shorten the vibe note or lyrics.`;
    } else if (dom.notice.textContent.includes(`${MAX_COMBINED_TEXT_CHARS}-character limit`)) {
      dom.notice.textContent = "";
    }
    return { total, overBy, overLimit };
  }

  function updateGuide() {
    const { overLimit, overBy } = updateTextBudget();
    const localFirst = Boolean(state.queue[0]?.file);
    const queuedFirst = state.queue.length > 0;
    const blockedByText = overLimit && !queuedFirst;
    dom.btnStartStop.disabled = !state.running && ((!state.available && !localFirst) || blockedByText);
    dom.steer.disabled = !state.running;
    const standby = state.activeDeck ? state.decks[otherDeckId(state.activeDeck)] : null;
    const canReplace =
      state.running &&
      !state.localOnly &&
      !state.mixing &&
      !state.manualBlend &&
      !overLimit &&
      Boolean(state.activeDeck) &&
      (standby?.status === "CUED" ||
        standby?.status === "PREV" ||
        state.generation.active ||
        Boolean(state.generation.graceTimer));
    dom.replace.disabled = !canReplace;
    for (const button of dom.queue.querySelectorAll(".promote")) {
      button.disabled =
        !state.running ||
        state.mixing ||
        state.manualBlend ||
        !state.activeDeck ||
        (state.localOnly && !button.local);
    }

    dom.recheck.hidden = !["offline", "timeout", "error"].includes(state.connection);
    dom.recheck.disabled = state.checking;

    let message;
    if (overLimit && !state.running && !queuedFirst) {
      message = `Prompt + lyrics are ${overBy} chars over ACE Music's ${MAX_COMBINED_TEXT_CHARS}-character limit. Shorten them to start.`;
    } else if (state.generation.error) {
      message = `Generation issue (${state.generation.error}). Press STOP to reset or Play Next to retry.`;
    } else if (!state.running && localFirst) {
      message = "Local audio queued.";
    } else if (state.running && state.localOnly && !state.mixing && standby?.status !== "CUED") {
      message = "Local playback · drop tracks or wait for ACE.";
    } else if (!state.running) {
      message = {
        checking: "Connecting to ACE Music…",
        loading: "ACE Music warming up…",
        busy: "ACE Music is busy with another job…",
        offline: "ACE Music unreachable · local audio still works.",
        timeout: "ACE Music timed out · retrying…",
        error: "ACE Music failed to initialize.",
        ready: "Ready.",
      }[state.connection];
    } else if (state.manualBlend) {
      message = "Manual blend active.";
    } else if (state.mixing) {
      message = `Mixing Deck ${state.mixFrom} → Deck ${state.mixTo}.`;
    } else if (!state.activeDeck) {
      message = state.generation.active ? state.generation.stage : "Waiting for opening track…";
    } else if (standby?.status === "CUED") {
      message = `Deck ${standby.id} ready.`;
    } else if (state.generation.active) {
      message = `Generating Deck ${state.generation.targetDeckId} (${Math.round(state.generation.progress)}%).`;
    } else if (state.generation.graceTimer) {
      message = `Deck ${state.activeDeck} on air.`;
    } else {
      message = `Deck ${state.activeDeck} on air.`;
    }
    updateElapsed();
    updateLiveSummary();
    if (dom.loadingOverlay) {
      const showOverlay =
        !state.running &&
        !state.overlayDismissed &&
        ["checking", "loading"].includes(state.connection);
      dom.loadingOverlay.hidden = !showOverlay;
      if (dom.overlayStatus) {
        dom.overlayStatus.textContent =
          state.connection === "checking"
            ? "Connecting to ACE Music…"
            : "Warming up ACE Music models…";
      }
    }
    if (dom.guide.textContent !== message) dom.guide.textContent = message;
  }

  function updateMixNowButton() {
    if (!state.running || state.mixing || !state.activeDeck) {
      dom.btnMixNow.disabled = true;
      return;
    }
    if (state.manualBlend) {
      dom.btnMixNow.disabled = false;
      return;
    }
    const standby = state.decks[otherDeckId(state.activeDeck)];
    dom.btnMixNow.disabled = standby.status !== "CUED";
  }

  function addHistoryEntry(deck) {
    state.recentVocals.push(Boolean(deck.hasVocals));
    if (state.recentVocals.length > 8) state.recentVocals.shift();
    state.history.unshift({
      number: state.trackCounter,
      deckId: deck.id,
      bpm: deck.bpm ? Math.round(deck.bpm) : "--",
      keyscale: deck.keyscale || "--",
      camelot: deck.camelot || "--",
      duration: Math.round(deck.duration || 0),
      transition: deck.transitionLabel,
      caption: deck.caption,
      sessionId: deck.sessionId || null,
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    });
    if (state.history.length > 50) state.history.pop();
    dom.historyCount.textContent = `${state.history.length} TRACK${state.history.length === 1 ? "" : "S"}`;
    dom.setlistList.innerHTML = state.history
      .map(
        (item) => `
      <div class="history-item">
        <div class="history-top">
          <div class="history-badges">
            <span class="mono">#${item.number}</span>
            <span class="deck-chip-${item.deckId}">DECK ${item.deckId}</span>
            <span class="mono">${item.bpm} BPM</span>
            <span class="mono">${item.camelot} (${item.keyscale})</span>
            ${item.sessionId ? `<a class="save-link btn-mini" href="/api/sessions/${encodeURIComponent(item.sessionId)}/mp3" download="djendlace-${encodeURIComponent(item.sessionId)}.mp3">MP3</a>` : ""}
          </div>
          <span class="mono" style="color: var(--text-dim); font-size: 11px;">${item.time} · ${item.duration}s</span>
        </div>
        <div class="history-caption">${escapeHtml(item.caption)}</div>
      </div>`
      )
      .join("");
  }

  function escapeHtml(text) {
    return String(text)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  async function resolveCamelot(keyscale) {
    if (!keyscale) return null;
    try {
      const resp = await fetch(`/dj/camelot?key=${encodeURIComponent(keyscale)}`);
      if (!resp.ok) return null;
      return await resp.json();
    } catch {
      return null;
    }
  }

  const AUTO_CLEANUP_KEEP_RECENT = 3;

  function cleanupOldGeneratedSessions() {
    if (dom.autoCleanupToggle && !dom.autoCleanupToggle.checked) return;
    if (!state.generatedSessions.length) return;
    const activeIds = new Set(
      [state.decks.A.sessionId, state.decks.B.sessionId, state.generation.sessionId].filter(Boolean)
    );
    const nonActive = state.generatedSessions.filter(id => !activeIds.has(id));
    if (nonActive.length <= AUTO_CLEANUP_KEEP_RECENT) return;
    const toDelete = nonActive.slice(0, nonActive.length - AUTO_CLEANUP_KEEP_RECENT);
    const deleteSet = new Set(toDelete);
    state.generatedSessions = state.generatedSessions.filter(id => !deleteSet.has(id));
    for (const sessionId of toDelete) {
      fetch("/dj/cleanup-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId }),
      }).catch(() => {});
    }
  }

  function recordGeneratedSession(sessionId) {
    if (!sessionId) return;
    if (!state.generatedSessions.includes(sessionId)) {
      state.generatedSessions.push(sessionId);
    }
  }

  async function sendStopSession(sessionId, options = {}) {
    if (!sessionId) return { ok: true, status: 200, detail: "" };
    if (options.keepalive) {
      try {
        fetch(`/api/sessions/${encodeURIComponent(sessionId)}/stop`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
          keepalive: true,
        }).catch(() => {});
      } catch {
      }
      return { ok: true, status: 200, detail: "" };
    }
    try {
      const resp = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (resp.ok || resp.status === 404) {
        return { ok: true, status: resp.status, detail: "" };
      }
      const detail = `HTTP ${resp.status}`;
      try {
        const infoResp = await fetch("/api/info");
        if (infoResp.ok) {
          const info = await infoResp.json();
          if (info && info.busy === false) {
            return { ok: true, status: resp.status, detail: "" };
          }
        }
      } catch {
      }
      return { ok: false, status: resp.status, detail };
    } catch (err) {
      return { ok: false, status: 0, detail: err?.message || "network error" };
    }
  }

  function cancelActiveGeneration(stageLabel = "Idle · Next track loads on completion") {
    const g = state.generation;
    if (g.graceTimer) {
      clearTimeout(g.graceTimer);
      g.graceTimer = null;
    }
    const prevSession = g.sessionId;
    g.token += 1;
    const cancelToken = g.token;
    g.active = false;
    g.sessionId = null;
    g.targetDeckId = null;
    g.progress = 0;
    g.stage = stageLabel;
    g.error = null;
    g.graceUntil = 0;
    g.pendingArgs = null;
    if (prevSession) {
      const stopTask = sendStopSession(prevSession).then((result) => {
        if (g.stopPromise === stopTask) g.stopPromise = null;
        if (!result.ok && g.token === cancelToken) {
          const reason = `Could not stop previous generation (${result.detail}). GPU may still be busy`;
          g.error = reason;
          g.stage = `Stop failed: ${result.detail}`;
          dom.notice.textContent = `${reason} — check ACE Music before retrying.`;
          renderPipeline();
          updateGuide();
        }
        return result;
      });
      g.stopPromise = stopTask;
    }
    renderPipeline();
    updateGuide();
  }

  function readRequest(options = {}) {
    const includePromptAndLyrics = options.includePromptAndLyrics !== false;
    const voice = document.querySelector('input[name="voice"]:checked').value;
    const lyrics = includePromptAndLyrics && voice === "yes" ? dom.vibeLyrics.value.trim() : "";
    const autoLyrics = voice === "yes" && !lyrics.replace(/\[[^\]]*\]/g, "").trim();
    const note = includePromptAndLyrics ? dom.vibeCaption.value.trim() : "";
    let caption = [state.preset?.caption, note].filter(Boolean).join(", ") || "Deep house";
    if (voice === "yes") {
      caption = caption.replace(/\binstrumental\b/gi, "").replace(/\s+,/g, ",").trim().replace(/,$/, "");
      caption = [caption, autoLyrics ? "English lead vocals, clear voice up front from the first verse" : "lead vocals"].filter(Boolean).join(", ");
    } else if (voice === "no") {
      caption += ", instrumental, no vocals";
    }
    const vocals = { yes: "Vocals", no: "Instrumental", auto: "Auto vocals" };
    const style = [state.preset?.label, note].filter(Boolean).join(" · ") || "Deep House";
    return {
      label: `${style} · ${vocals[voice]}`,
      caption,
      vocalMode: voice,
      autoLyrics,
      lyricProvider: voice === "yes" ? dom.lyricProvider?.value || "offline" : "offline",
      lyrics: voice === "no" ? "[Instrumental]" : lyrics,
      preferred_keyscale: state.preferredKeyscale,
      target_bpm: Number(dom.targetBpm.value),
      duration: Number(dom.trackDuration.value),
    };
  }

  function renderQueue() {
    dom.queue.replaceChildren();
    state.queue.forEach((item, index) => {
      const row = document.createElement("li");
      const title = document.createElement("span");
      title.textContent = `${index + 1}. ${item.file?.name || item.label}`;
      const remove = document.createElement("button");
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove queued item ${index + 1}`);
      remove.addEventListener("click", () => {
        state.queue.splice(index, 1);
        renderQueue();
      });
      const promote = document.createElement("button");
      promote.className = "promote";
      promote.local = Boolean(item.file);
      promote.textContent = "Play Next";
      promote.addEventListener("click", () => {
        if (promote.disabled) return;
        state.queue.splice(index, 1);
        renderQueue();
        replaceNextTrack(item);
      });
      row.append(title, promote, remove);
      dom.queue.appendChild(row);
    });
    updateGuide();
    resumeLocalQueue();
  }

  async function requestNextPlan(previousDeck, request) {
    const payload = {
      current_bpm: previousDeck ? previousDeck.bpm : null,
      current_keyscale: previousDeck ? previousDeck.keyscale : null,
      caption: request.caption,
      lyrics: request.lyrics,
      vocal_mode: request.vocalMode || "auto",
      auto_lyrics: Boolean(request.autoLyrics),
      lyric_provider: request.vocalMode === "yes" ? request.lyricProvider || "offline" : "offline",
      recent_vocals: state.recentVocals.slice(-4),
      preferred_keyscale: request.preferred_keyscale,
      target_bpm: request.target_bpm,
      duration: request.duration,
      timesignature: 4,
      track_index: state.trackCounter,
    };
    const resp = await fetch("/dj/plan-next", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      throw new Error(`Track planning failed (${resp.status})`);
    }
    return await resp.json();
  }

  async function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function resumeLocalQueue() {
    if (!state.running || !state.localOnly || state.mixing || state.manualBlend) return;
    const active = state.activeDeck ? state.decks[state.activeDeck] : null;
    const targetId = active ? otherDeckId(active.id) : "A";
    if (!["EMPTY", "PREV"].includes(state.decks[targetId].status)) return;
    if (state.generation.active || state.generation.graceTimer) return;
    if (state.available) state.localOnly = false;
    if (!state.localOnly || state.queue[0]?.file) {
      scheduleNextGeneration(targetId, active, state.runToken, { immediate: true });
    }
  }

  function scheduleNextGeneration(targetDeckId, previousDeck, runToken, options = {}) {
    if (!state.running || runToken !== state.runToken) return;
    if (state.localOnly && !options.replacement && !state.queue[0]?.file) {
      updateGuide();
      return;
    }

    cancelActiveGeneration("Preparing next track…");

    const shouldStartNow =
      Boolean(options.immediate) ||
      Boolean(options.replacement) ||
      !previousDeck ||
      state.queue.length > 0 ||
      (previousDeck.duration > 0 && previousDeck.duration <= SHORT_TRACK_IMMEDIATE_SEC);

    if (shouldStartNow) {
      runGeneration(targetDeckId, previousDeck, runToken, options.replacement || null);
      return;
    }

    const g = state.generation;
    g.targetDeckId = targetDeckId;
    g.graceUntil = Date.now() + PRELOAD_GRACE_MS;
    g.pendingArgs = { targetDeckId, previousDeck, runToken };
    g.graceTimer = setTimeout(() => {
      g.graceTimer = null;
      g.graceUntil = 0;
      const args = g.pendingArgs;
      g.pendingArgs = null;
      if (
        args &&
        state.running &&
        args.runToken === state.runToken &&
        state.decks[args.targetDeckId].status !== "CUED"
      ) {
        runGeneration(args.targetDeckId, args.previousDeck, args.runToken, null);
      }
    }, PRELOAD_GRACE_MS);
    renderPipeline();
    updateGuide();
  }

  function replaceNextTrack(replacementRequest) {
    if (!state.running || !state.activeDeck || state.mixing || state.manualBlend) return;
    const standbyId = otherDeckId(state.activeDeck);
    scheduleNextGeneration(standbyId, state.decks[state.activeDeck], state.runToken, {
      immediate: true,
      replacement: replacementRequest,
    });
  }

  async function runGeneration(targetDeckId, previousDeck, runToken, replacement) {
    if (!state.running || runToken !== state.runToken) return;
    const request = replacement || state.queue.shift() || state.automatic;
    if (!request) return;

    const g = state.generation;
    g.token += 1;
    const genToken = g.token;
    g.active = true;
    g.targetDeckId = targetDeckId;
    g.sessionId = null;
    g.startedAt = Date.now();
    g.progress = 3;
    g.error = null;
    g.stage = `Planning Deck ${targetDeckId}…`;
    renderQueue();
    renderPipeline();
    updateGuide();

    const isStale = () => runToken !== state.runToken || genToken !== state.generation.token || !state.running;

    try {
      if (request.file) {
        g.stage = `Decoding local file for Deck ${targetDeckId}…`;
        g.progress = 55;
        renderPipeline();
        const bytes = await request.file.arrayBuffer();
        if (isStale()) return;
        await finishAndLoadDeck(
          targetDeckId,
          {
            caption: request.file.name,
            prompt: "",
            hasVocals: false,
            bpm: null,
            keyscale: null,
            camelot: null,
            transitionLabel: "Local audio",
            sessionId: null,
          },
          bytes,
          runToken,
          genToken
        );
        return;
      }

      const plan = await requestNextPlan(previousDeck, request);
      if (isStale()) return;

      if (request.autoLyrics && !plan.lyrics?.trim()) {
        throw new Error("Could not generate English lyrics");
      }

      if (g.stopPromise) {
        g.stage = "Stopping previous generation…";
        renderPipeline();
        const stopRes = await g.stopPromise;
        if (isStale()) return;
        if (stopRes && !stopRes.ok) {
          throw new Error(`Could not stop previous generation (${stopRes.detail}); GPU may still be busy`);
        }
      }

      g.stage = `Submitting Deck ${targetDeckId} to ACE Music…`;
      g.progress = 6;
      renderPipeline();

      const sessionBody = {
        caption: plan.caption,
        duration: plan.duration,
        bpm: plan.bpm,
        keyscale: plan.keyscale,
        timesignature: plan.timesignature,
      };
      if (plan.lyrics) sessionBody.lyrics = plan.lyrics;

      let createResp;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (isStale()) return;
        createResp = await fetch("/api/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(sessionBody),
        });
        if (createResp.ok || ![409, 429, 503].includes(createResp.status)) break;
        g.stage = "Waiting for ACE GPU to clear…";
        renderPipeline();
        await sleep(500);
      }
      if (!createResp || !createResp.ok) {
        const errText = createResp ? await createResp.text() : "no response";
        throw new Error(`POST /api/sessions failed (${createResp ? createResp.status : 0}): ${errText}`);
      }
      const created = await createResp.json();
      const sessionId = created.id || (created.session && created.session.id);
      if (!sessionId) throw new Error("ACE Music did not return a session id");
      if (isStale()) {
        recordGeneratedSession(sessionId);
        sendStopSession(sessionId);
        cleanupOldGeneratedSessions();
        return;
      }

      recordGeneratedSession(sessionId);
      g.sessionId = sessionId;
      g.stage = `Queued on ACE · Waiting for GPU…`;
      renderPipeline();

      let resolvedBpm = plan.bpm;
      let resolvedKey = plan.keyscale;
      let resolvedCamelot = plan.camelot;
      let since = 0;
      let done = false;
      const expectedMusicTokens = Math.max(1, plan.duration * 25);
      const expectedSamples = Math.max(1, plan.duration * 48000);

      while (!done) {
        if (isStale()) return;
        const evResp = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/events?since=${since}`);
        if (!evResp.ok) throw new Error(`Polling events failed (${evResp.status})`);
        const data = await evResp.json();
        if (isStale()) return;
        const events = Array.isArray(data.events) ? data.events : [];

        for (const ev of events) {
          if (typeof ev.seq === "number" && ev.seq > since) since = ev.seq;
          if (ev.event === "lm_progress") {
            if (ev.stage === "plan") {
              g.stage = `Deck ${targetDeckId} · Planning arrangement…`;
              g.progress = Math.max(g.progress, Math.min(15, 6 + (ev.tokens || 0) * 0.05));
            } else if (ev.stage === "music") {
              const ratio = Math.min(1, (ev.tokens || 0) / expectedMusicTokens);
              g.stage = `Deck ${targetDeckId} · Composing (${Math.round(ratio * 100)}%)`;
              g.progress = Math.max(g.progress, 15 + ratio * 35);
            }
          } else if (ev.event === "metadata" || ev.event === "metadata_preview") {
            const md = ev.metadata || {};
            if (typeof md.bpm === "number" && md.bpm > 0) resolvedBpm = md.bpm;
            if (typeof md.keyscale === "string" && md.keyscale.trim()) {
              resolvedKey = md.keyscale.trim();
              const resolved = await resolveCamelot(resolvedKey);
              if (isStale()) return;
              if (resolved) {
                resolvedKey = resolved.keyscale;
                resolvedCamelot = resolved.camelot;
              }
            }
          } else if (ev.event === "dit") {
            g.stage = `Deck ${targetDeckId} · Synthesizing audio…`;
            g.progress = Math.max(g.progress, 55);
          } else if (ev.event === "audio") {
            const ratio = Math.min(1, (ev.end || 0) / expectedSamples);
            g.stage = `Deck ${targetDeckId} · Rendering (${Math.round(ratio * 100)}%)`;
            g.progress = Math.max(g.progress, 52 + ratio * 42);
          } else if (ev.event === "status") {
            if (ev.status === "complete") {
              done = true;
            } else if (ev.status === "error" || ev.status === "failed" || ev.status === "cancelled") {
              throw new Error(ev.error || `Session ended with status: ${ev.status}`);
            }
          }
        }

        if (data.status === "complete") {
          done = true;
        } else if (data.status === "error" || data.status === "failed" || data.status === "cancelled") {
          throw new Error(`ACE session status: ${data.status}`);
        }

        renderPipeline();
        updateGuide();
        if (!done) await sleep(600);
      }

      if (isStale()) return;
      g.stage = `Deck ${targetDeckId} · Decoding audio…`;
      g.progress = 96;
      renderPipeline();

      let audioResp = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/mp3`);
      if (!audioResp.ok) {
        audioResp = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/wav`);
      }
      if (!audioResp.ok) throw new Error(`Audio download failed (${audioResp.status})`);

      const arrayBuf = await audioResp.arrayBuffer();
      if (isStale()) return;

      await finishAndLoadDeck(
        targetDeckId,
        {
          caption: request.label,
          prompt: plan.lyrics ? `${plan.caption}\n\n${plan.lyrics}` : plan.caption,
          hasVocals: Boolean(plan.lyrics && plan.lyrics.replace(/\[[^\]]*\]/g, "").trim()),
          bpm: resolvedBpm,
          keyscale: resolvedKey,
          camelot: resolvedCamelot,
          transitionLabel: plan.transition_label,
          sessionId,
        },
        arrayBuf,
        runToken,
        genToken
      );
    } catch (err) {
      if (isStale()) return;
      g.active = false;
      g.sessionId = null;
      g.error = err.message || String(err);
      g.stage = `Error: ${g.error}`;
      renderPipeline();
      dom.mixStatusLabel.textContent = "GEN ERROR";
      updateGuide();
    }
  }

  async function finishAndLoadDeck(deckId, meta, arrayBuf, runToken, genToken) {
    const ctx = ensureAudioContext();
    const decoded = await ctx.decodeAudioData(arrayBuf);
    if (runToken !== state.runToken || genToken !== state.generation.token || !state.running) return;

    const resolvedDeckId = state.activeDeck === deckId ? otherDeckId(deckId) : deckId;
    const deck = state.decks[resolvedDeckId];
    const grid = BeatSync.analyzeTrackGrid(decoded, meta.bpm || 0);
    const analyzedBpm = grid.confidence >= 0.2 ? grid.bpm : null;
    const resolvedDeckBpm = meta.bpm || (analyzedBpm ? Math.round(analyzedBpm) : null);
    const structure = TrackAnalysis
      ? TrackAnalysis.analyzeTrackStructure(decoded, grid)
      : { mixInSec: 0, mixOutSec: null, sections: [], barVocalScores: [] };
    const loudness = TrackAnalysis
      ? TrackAnalysis.analyzeTrackLoudness(decoded)
      : { trimDb: 0, trimGain: 1.0 };
    const detectedKey = !meta.keyscale && TrackAnalysis ? TrackAnalysis.analyzeTrackKey(decoded) : null;
    const resolvedKey = meta.keyscale || (detectedKey ? detectedKey.keyscale : null);
    const resolvedCamelot = meta.camelot || (detectedKey ? detectedKey.camelot : null);
    stopDeckNodes(deck);
    Object.assign(deck, createEmptyDeck(resolvedDeckId), {
      sessionId: meta.sessionId,
      buffer: decoded,
      duration: decoded.duration,
      peaks: computePeaks(decoded, 240),
      bpm: resolvedDeckBpm,
      analyzedBpm,
      beatOffset: grid.beatOffset,
      barOffset: grid.barOffset,
      beatConfidence: grid.confidence,
      mixInSec: structure.mixInSec || 0,
      mixOutSec: structure.mixOutSec ?? null,
      sections: structure.sections || [],
      barVocalScores: structure.barVocalScores || [],
      trimDb: loudness.trimDb || 0,
      trimGain: loudness.trimGain || 1.0,
      keyscale: resolvedKey,
      camelot: resolvedCamelot,
      caption: meta.caption,
      prompt: meta.prompt,
      hasVocals: Boolean(meta.hasVocals),
      transitionLabel: meta.transitionLabel,
      playheadOffset: 0,
      vinylAngle: 0,
      waveDirty: true,
    });

    const g = state.generation;
    const elapsedGenSec = g.startedAt ? Math.max(1, Math.round((Date.now() - g.startedAt) / 1000)) : 0;
    g.active = false;
    g.sessionId = null;
    g.progress = 100;
    g.stage = elapsedGenSec ? `Deck ${resolvedDeckId} ready (${elapsedGenSec}s)` : `Deck ${resolvedDeckId} ready`;
    renderPipeline();

    setDeckStatus(deck, "CUED");
    renderDeckMetadata(deck);
    renderDeckMetadata(state.decks[otherDeckId(resolvedDeckId)]);
    updateHarmonicBadge();
    updateCrossfadeLabel();
    cleanupOldGeneratedSessions();
    scheduleFrame();

    if (!state.activeDeck) {
      startDeckPlayback(resolvedDeckId, runToken);
    }
  }

  function stopDeckNodes(deck, fadeSeconds = 0) {
    const src = deck.source;
    const trim = deck.trimGainNode;
    const flt = deck.filter;
    const vocalFlt = deck.vocalDuckFilter;
    const fxFlt = deck.fxFilter;
    const gain = deck.gainNode;
    const dSend = deck.delaySend;
    deck.source = null;
    deck.trimGainNode = null;
    deck.filter = null;
    deck.vocalDuckFilter = null;
    deck.fxFilter = null;
    deck.gainNode = null;
    deck.delaySend = null;
    deck.currentGain = 0;
    deck.bassCut = false;
    deck.vocalDucked = false;

    const cleanup = () => {
      try { if (src) { src.onended = null; src.disconnect(); } } catch {}
      try { if (trim) trim.disconnect(); } catch {}
      try { if (flt) flt.disconnect(); } catch {}
      try { if (vocalFlt) vocalFlt.disconnect(); } catch {}
      try { if (fxFlt) fxFlt.disconnect(); } catch {}
      try { if (gain) gain.disconnect(); } catch {}
      try { if (dSend) dSend.disconnect(); } catch {}
    };

    if (src) {
      try {
        if (fadeSeconds > 0 && state.audioCtx && gain) {
          const now = state.audioCtx.currentTime;
          gain.gain.cancelScheduledValues(now);
          gain.gain.setValueAtTime(gain.gain.value ?? 1, now);
          gain.gain.linearRampToValueAtTime(0, now + fadeSeconds);
          src.onended = cleanup;
          src.stop(now + fadeSeconds + 0.02);
          return;
        }
        src.stop();
      } catch {
      }
    }
    cleanup();
  }

  function applyDeckFilterNode(deck) {
    if (!deck.fxFilter || !state.audioCtx) return;
    const now = state.audioCtx.currentTime;
    const amt = deck.filterAmount;
    if (Math.abs(amt) <= 3) {
      deck.fxFilter.type = "allpass";
      deck.fxFilter.Q.value = 0.707;
      deck.fxFilter.frequency.setValueAtTime(1000, now);
      return;
    }
    if (amt < 0) {
      const t = Math.min(1, Math.abs(amt) / 100);
      const hz = 18000 * Math.pow(160 / 18000, t);
      deck.fxFilter.type = "lowpass";
      deck.fxFilter.Q.value = 2.2;
      if (typeof deck.fxFilter.frequency.setTargetAtTime === "function") {
        deck.fxFilter.frequency.setTargetAtTime(hz, now, 0.015);
      } else {
        deck.fxFilter.frequency.setValueAtTime(hz, now);
      }
      return;
    }
    const t = Math.min(1, amt / 100);
    const hz = 80 * Math.pow(7500 / 80, t);
    deck.fxFilter.type = "highpass";
    deck.fxFilter.Q.value = 2.2;
    if (typeof deck.fxFilter.frequency.setTargetAtTime === "function") {
      deck.fxFilter.frequency.setTargetAtTime(hz, now, 0.015);
    } else {
      deck.fxFilter.frequency.setValueAtTime(hz, now);
    }
  }

  function createPlaybackNodes(deck, initialGain, initialHpHz) {
    const ctx = ensureAudioContext();
    const source = ctx.createBufferSource();
    source.buffer = deck.buffer;
    if (source.playbackRate) {
      source.playbackRate.value = deck.pitchRate;
    }
    if (deck.loopBeats > 0 && deck.loopEnd > deck.loopStart) {
      source.loop = true;
      source.loopStart = deck.loopStart;
      source.loopEnd = deck.loopEnd;
    }

    const trimGainNode = ctx.createGain();
    trimGainNode.gain.setValueAtTime(deck.trimGain || 1.0, ctx.currentTime);

    const filter = ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.Q.value = 0.707;
    const effectiveHp = state.lowKill[deck.id] ? BASS_CUT_HZ : initialHpHz;
    filter.frequency.setValueAtTime(effectiveHp, ctx.currentTime);

    const vocalDuckFilter = ctx.createBiquadFilter();
    vocalDuckFilter.type = "peaking";
    vocalDuckFilter.frequency.setValueAtTime(1200, ctx.currentTime);
    vocalDuckFilter.Q.value = 0.9;
    if (vocalDuckFilter.gain) vocalDuckFilter.gain.setValueAtTime(0, ctx.currentTime);

    const fxFilter = ctx.createBiquadFilter();
    const gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(initialGain, ctx.currentTime);

    source.connect(trimGainNode);
    trimGainNode.connect(filter);
    filter.connect(vocalDuckFilter);
    vocalDuckFilter.connect(fxFilter);
    fxFilter.connect(gainNode);
    gainNode.connect(state.masterGain);

    let delaySend = null;
    if (state.delayInput) {
      delaySend = ctx.createGain();
      delaySend.gain.setValueAtTime(0, ctx.currentTime);
      gainNode.connect(delaySend);
      delaySend.connect(state.delayInput);
    }

    deck.source = source;
    deck.trimGainNode = trimGainNode;
    deck.filter = filter;
    deck.vocalDuckFilter = vocalDuckFilter;
    deck.fxFilter = fxFilter;
    deck.gainNode = gainNode;
    deck.delaySend = delaySend;
    deck.currentGain = initialGain;
    deck.bassCut = effectiveHp > 80;
    applyDeckFilterNode(deck);
    return source;
  }

  function setCrossfaderUi(xf) {
    state.crossfader = Math.max(0, Math.min(1, xf));
    dom.crossfader.value = String(Math.round(state.crossfader * 100));
  }

  function startDeckPlayback(deckId, runToken, fromOffset = null) {
    const deck = state.decks[deckId];
    if (!deck.buffer) return;
    const ctx = ensureAudioContext();
    const offset = fromOffset !== null ? fromOffset : deck.playheadOffset;
    const source = createPlaybackNodes(deck, 1.0, LOW_PASS_OPEN_HZ);
    deck.playheadOffset = Math.max(0, Math.min(deck.duration - 0.05, offset));
    deck.startCtxTime = ctx.currentTime;
    source.start(deck.startCtxTime, deck.playheadOffset);

    state.activeDeck = deckId;
    setCrossfaderUi(deckId === "A" ? 0 : 1);
    scheduleFrame();
    state.trackCounter += 1;
    setDeckStatus(deck, "PLAYING");
    renderDeckMetadata(deck);
    addHistoryEntry(deck);
    updateNextPreview();
    dom.mixStatusLabel.textContent = `ON AIR: DECK ${deckId}`;

    const nextId = otherDeckId(deckId);
    if (["EMPTY", "PREV"].includes(state.decks[nextId].status)) {
      scheduleNextGeneration(nextId, deck, runToken);
    }
  }

  function startCrossfade(fromId, toId, options = {}) {
    if (state.mixing || state.manualBlend) return;
    const outDeck = state.decks[fromId];
    const inDeck = state.decks[toId];
    if (!inDeck.buffer || inDeck.status !== "CUED") return;

    const ctx = ensureAudioContext();
    const now = ctx.currentTime;
    const startAt = Math.max(now, options.scheduledAt ?? now);
    const preDelay = startAt - now;
    if (outDeck.autoHoldLoop) {
      releaseDeckLoop(outDeck);
    }
    const elapsedOutNow = getDeckElapsed(outDeck);
    const elapsedOutAtStart = Math.min(outDeck.duration, elapsedOutNow + preDelay * outDeck.pitchRate);
    const remainingOut = Math.max(
      0.5,
      BeatSync.computeRealRemaining(outDeck.duration, elapsedOutAtStart, outDeck.pitchRate)
    );

    const outEffBpm = getDeckEffectiveBpm(outDeck) * outDeck.pitchRate;
    const inBpm = getDeckEffectiveBpm(inDeck);
    const requestedFade = getRequestedCrossfadeSec(outDeck);
    const transition =
      outDeck.bpm && inDeck.bpm && !inDeck.synced && Math.abs(inDeck.pitchRate - 1.0) < 0.001
        ? BeatSync.computeAdaptiveBpmTransition(outEffBpm, inBpm, outDeck.pitchRate, requestedFade)
        : {
            mode: "SYNC",
            outStartRate: outDeck.pitchRate,
            outEndRate: outDeck.pitchRate,
            inStartRate: inDeck.pitchRate,
            inEndRate: inDeck.pitchRate,
            fadeSec: requestedFade,
            phaseAlign: true,
            filterSweep: false,
          };

    inDeck.pitchRate = transition.inStartRate;
    inDeck.synced = transition.mode === "SYNC" && Boolean(outDeck.bpm && inDeck.bpm);

    if (inDeck.playheadOffset > inDeck.duration * 0.55) {
      inDeck.playheadOffset = 0;
    }
    if (inDeck.playheadOffset === 0 && inDeck.mixInSec > 0 && inDeck.mixInSec < inDeck.duration * 0.25) {
      inDeck.playheadOffset = inDeck.mixInSec;
    }
    if (transition.phaseAlign && (outDeck.beatConfidence >= 0.15 || inDeck.beatConfidence >= 0.15)) {
      const aligned = BeatSync.computePhaseAlignedStart(outDeck, inDeck, elapsedOutAtStart);
      inDeck.playheadOffset = aligned.startOffset;
    }

    const inAvgRate = 0.5 * (transition.inStartRate + transition.inEndRate);
    const inRemainingReal = BeatSync.computeRealRemaining(inDeck.duration, inDeck.playheadOffset, inAvgRate);
    const fadeSec = Math.max(1.0, Math.min(transition.fadeSec, remainingOut - 0.1, inRemainingReal * 0.45));
    const useBassSwap = dom.bassSwapToggle.checked;

    const initialInHp = useBassSwap ? BASS_CUT_HZ : LOW_PASS_OPEN_HZ;
    const inSource = createPlaybackNodes(inDeck, 0.0, initialInHp);
    inDeck.startCtxTime = startAt;

    const outHasRamp = Math.abs(transition.outEndRate - transition.outStartRate) > 0.001;
    const inHasRamp = Math.abs(transition.inEndRate - transition.inStartRate) > 0.001;

    if (outHasRamp) {
      outDeck.playheadOffset = elapsedOutNow;
      outDeck.startCtxTime = now;
      outDeck.pitchRamp = {
        startTime: startAt,
        endTime: startAt + fadeSec,
        startRate: transition.outStartRate,
        endRate: transition.outEndRate,
      };
    } else {
      outDeck.pitchRamp = null;
    }

    if (inHasRamp) {
      inDeck.pitchRamp = {
        startTime: startAt,
        endTime: startAt + fadeSec,
        startRate: transition.inStartRate,
        endRate: transition.inEndRate,
      };
    } else {
      inDeck.pitchRamp = null;
    }

    if (inSource.playbackRate && inHasRamp) {
      if (typeof inSource.playbackRate.setValueAtTime === "function") {
        inSource.playbackRate.setValueAtTime(transition.inStartRate, startAt);
      }
      if (typeof inSource.playbackRate.linearRampToValueAtTime === "function") {
        inSource.playbackRate.linearRampToValueAtTime(transition.inEndRate, startAt + fadeSec);
      }
    }
    if (outDeck.source && outDeck.source.playbackRate && outHasRamp) {
      if (typeof outDeck.source.playbackRate.setValueAtTime === "function") {
        outDeck.source.playbackRate.setValueAtTime(transition.outStartRate, startAt);
      }
      if (typeof outDeck.source.playbackRate.linearRampToValueAtTime === "function") {
        outDeck.source.playbackRate.linearRampToValueAtTime(transition.outEndRate, startAt + fadeSec);
      }
    }
    outDeck.autoFilterSweep = Boolean(transition.filterSweep);
    outDeck.autoFilterSweepPct = 0;
    inDeck.autoFilterSweep = false;
    inDeck.autoFilterSweepPct = 0;
    if (transition.filterSweep && outDeck.fxFilter) {
      outDeck.fxFilter.type = "highpass";
      outDeck.fxFilter.Q.value = 2.2;
      outDeck.fxFilter.frequency.cancelScheduledValues(startAt);
      outDeck.fxFilter.frequency.setValueAtTime(120, startAt);
      if (typeof outDeck.fxFilter.frequency.linearRampToValueAtTime === "function") {
        outDeck.fxFilter.frequency.linearRampToValueAtTime(4200, startAt + fadeSec);
      }
    }

    // Vocal clash mid-ducking on outgoing deck when both tracks carry vocals
    const vocalCheck = TrackAnalysis
      ? TrackAnalysis.detectVocalClash(outDeck, inDeck, elapsedOutAtStart, inDeck.playheadOffset, fadeSec)
      : { clash: false, duckDb: 0 };
    outDeck.vocalDucked = Boolean(vocalCheck.clash);
    inDeck.vocalDucked = false;
    if (vocalCheck.clash && outDeck.vocalDuckFilter && outDeck.vocalDuckFilter.gain) {
      outDeck.vocalDuckFilter.gain.cancelScheduledValues(startAt);
      outDeck.vocalDuckFilter.gain.setValueAtTime(0, startAt);
      if (typeof outDeck.vocalDuckFilter.gain.linearRampToValueAtTime === "function") {
        outDeck.vocalDuckFilter.gain.linearRampToValueAtTime(vocalCheck.duckDb, startAt + fadeSec * 0.25);
      } else {
        outDeck.vocalDuckFilter.gain.setValueAtTime(vocalCheck.duckDb, startAt);
      }
    }

    // Beat-synced Dub Delay echo-out tail on outgoing deck
    if (state.delayNode && state.delayNode.delayTime && outDeck.delaySend) {
      const dottedEighth = Math.min(1.2, (60 / Math.max(60, outEffBpm)) * 0.75);
      state.delayNode.delayTime.setValueAtTime(dottedEighth, startAt);
      const peakSend = transition.filterSweep ? 0.55 : 0.28;
      const sendStart = transition.filterSweep ? startAt : startAt + fadeSec * 0.5;
      const sendPeakAt = transition.filterSweep ? startAt + fadeSec * 0.65 : startAt + fadeSec * 0.85;
      outDeck.delaySend.gain.cancelScheduledValues(startAt);
      outDeck.delaySend.gain.setValueAtTime(0, sendStart);
      if (typeof outDeck.delaySend.gain.linearRampToValueAtTime === "function") {
        outDeck.delaySend.gain.linearRampToValueAtTime(peakSend, sendPeakAt);
        outDeck.delaySend.gain.linearRampToValueAtTime(0, startAt + fadeSec);
      }
    }
    inSource.start(startAt, inDeck.playheadOffset);

    const { outCurve, inCurve } = buildEqualPowerCurves(CURVE_SAMPLES);
    if (outDeck.gainNode) {
      outDeck.gainNode.gain.cancelScheduledValues(startAt);
      outDeck.gainNode.gain.setValueCurveAtTime(outCurve, startAt, fadeSec);
    }
    inDeck.gainNode.gain.cancelScheduledValues(startAt);
    inDeck.gainNode.gain.setValueCurveAtTime(inCurve, startAt, fadeSec);

    if (useBassSwap) {
      const { outHz, inHz } = buildBassSwapCurves(CURVE_SAMPLES);
      if (outDeck.filter && !state.lowKill[outDeck.id]) {
        outDeck.filter.frequency.cancelScheduledValues(startAt);
        outDeck.filter.frequency.setValueCurveAtTime(outHz, startAt, fadeSec);
      }
      if (inDeck.filter && !state.lowKill[inDeck.id]) {
        inDeck.filter.frequency.cancelScheduledValues(startAt);
        inDeck.filter.frequency.setValueCurveAtTime(inHz, startAt, fadeSec);
      }
    }

    state.mixing = true;
    state.mixStartCtxTime = startAt;
    state.mixDuration = fadeSec;
    state.mixFrom = fromId;
    state.mixTo = toId;
    state.mixMode = transition.mode;
    state.mixFilterSweep = Boolean(transition.filterSweep);
    state.mixVocalDuck = Boolean(vocalCheck.clash);
    state.mixOutStartRate = transition.outStartRate;
    state.mixOutEndRate = transition.outEndRate;
    state.mixInStartRate = transition.inStartRate;
    state.mixInEndRate = transition.inEndRate;
    state.trackCounter += 1;

    setDeckStatus(outDeck, "MIXING_OUT");
    setDeckStatus(inDeck, "MIXING_IN");
    addHistoryEntry(inDeck);
    const modeTag =
      transition.mode === "RAMP"
        ? " · TEMPO RAMP"
        : transition.mode === "FILTER_SWEEP"
          ? " · FILTER SWEEP"
          : options.phraseBars && options.phraseBars >= 8
            ? ` · ${options.phraseBars}-bar`
            : "";
    dom.mixStatusLabel.textContent = `MIXING ${fromId} → ${toId} (${Math.round(fadeSec)}s${modeTag})`;
    scheduleFrame();
  }

  function finishCrossfade(explicitFrom = null, explicitTo = null, options = {}) {
    const fromId = explicitFrom || state.mixFrom;
    const toId = explicitTo || state.mixTo;
    const token = state.runToken;
    const cancelledCue = Boolean(options.cancelledCue);
    const rampEnd = state.mixInEndRate;
    state.mixing = false;
    state.manualBlend = false;
    state.mixFrom = null;
    state.mixTo = null;
    state.mixToWasCued = false;
    state.mixMode = "SYNC";
    state.mixFilterSweep = false;
    state.mixVocalDuck = false;
    state.mixOutStartRate = 1.0;
    state.mixOutEndRate = 1.0;
    state.mixInStartRate = 1.0;
    state.mixInEndRate = 1.0;

    const outDeck = state.decks[fromId];
    const inDeck = state.decks[toId];
    outDeck.pitchRamp = null;
    outDeck.autoFilterSweep = false;
    outDeck.autoFilterSweepPct = 0;
    inDeck.autoFilterSweep = false;
    inDeck.autoFilterSweepPct = 0;
    if (state.audioCtx && isDeckAudible(inDeck) && !cancelledCue) {
      const now = state.audioCtx.currentTime;
      inDeck.playheadOffset = getDeckElapsed(inDeck);
      inDeck.startCtxTime = now;
      inDeck.pitchRate = inDeck.pitchRamp ? rampEnd : inDeck.pitchRate;
      inDeck.pitchRamp = null;
      inDeck.synced = false;
      if (inDeck.source && inDeck.source.playbackRate) {
        if (typeof inDeck.source.playbackRate.cancelScheduledValues === "function") {
          inDeck.source.playbackRate.cancelScheduledValues(now);
        }
        if (typeof inDeck.source.playbackRate.setValueAtTime === "function") {
          inDeck.source.playbackRate.setValueAtTime(inDeck.pitchRate, now);
        } else {
          inDeck.source.playbackRate.value = inDeck.pitchRate;
        }
      }
    } else {
      inDeck.pitchRamp = null;
    }
    stopDeckNodes(outDeck);
    outDeck.playheadOffset = 0;
    outDeck.vinylAngle = 0;
    outDeck.waveDirty = true;
    const outStatus = !outDeck.buffer ? "EMPTY" : cancelledCue ? "CUED" : "PREV";
    setDeckStatus(outDeck, outStatus);
    renderDeckMetadata(outDeck);

    inDeck.currentGain = 1.0;
    inDeck.bassCut = state.lowKill[toId];
    if (state.audioCtx && inDeck.gainNode) {
      const now = state.audioCtx.currentTime;
      inDeck.gainNode.gain.cancelScheduledValues(now);
      inDeck.gainNode.gain.setValueAtTime(1.0, now);
    }
    if (state.audioCtx && inDeck.filter) {
      const now = state.audioCtx.currentTime;
      inDeck.filter.frequency.cancelScheduledValues(now);
      inDeck.filter.frequency.setValueAtTime(state.lowKill[toId] ? BASS_CUT_HZ : LOW_PASS_OPEN_HZ, now);
    }

    state.activeDeck = toId;
    setCrossfaderUi(toId === "A" ? 0 : 1);
    setDeckStatus(inDeck, "PLAYING");
    renderDeckMetadata(inDeck);
    updateCrossfadeLabel();
    updateNextPreview();
    dom.mixStatusLabel.textContent = `ON AIR: DECK ${toId}`;
    dom.bassSwapIndicator.classList.remove("active");
    dom.bassSwapIndicator.textContent = "BASS-SWAP EQ";

    if (
      state.running &&
      token === state.runToken &&
      !cancelledCue &&
      ["EMPTY", "PREV"].includes(state.decks[fromId].status) &&
      !state.generation.active &&
      !state.generation.graceTimer
    ) {
      scheduleNextGeneration(fromId, inDeck, token);
    }
    scheduleFrame();
  }

  function applyManualCrossfader(rawValue) {
    const xf = Math.max(0, Math.min(1, Number(rawValue) / 100));
    state.crossfader = xf;
    if (!state.running || !state.audioCtx) return;

    const deckA = state.decks.A;
    const deckB = state.decks.B;
    const now = state.audioCtx.currentTime;

    if (state.mixing) {
      state.mixing = false;
      state.manualBlend = true;
      state.mixToWasCued = true;
      state.mixFilterSweep = false;
      state.mixVocalDuck = false;
      state.mixMode = "SYNC";
      for (const deck of [deckA, deckB]) {
        freezeDeckPitchRamp(deck, now);
        deck.autoFilterSweep = false;
        deck.autoFilterSweepPct = 0;
        deck.vocalDucked = false;
        if (deck.gainNode) deck.gainNode.gain.cancelScheduledValues(now);
        if (deck.filter) deck.filter.frequency.cancelScheduledValues(now);
        if (deck.vocalDuckFilter && deck.vocalDuckFilter.gain) {
          deck.vocalDuckFilter.gain.cancelScheduledValues(now);
          deck.vocalDuckFilter.gain.setValueAtTime(0, now);
        }
        if (deck.delaySend) {
          deck.delaySend.gain.cancelScheduledValues(now);
          deck.delaySend.gain.setValueAtTime(0, now);
        }
        if (deck.fxFilter) {
          deck.fxFilter.frequency.cancelScheduledValues(now);
          applyDeckFilterNode(deck);
        }
      }
      updateCrossfadeLabel();
    }

    if (state.activeDeck === "A" && ["CUED", "PREV"].includes(deckB.status) && deckB.buffer && xf > 0.02) {
      const wasCued = deckB.status === "CUED";
      const inSource = createPlaybackNodes(deckB, 0, dom.bassSwapToggle.checked ? BASS_CUT_HZ : LOW_PASS_OPEN_HZ);
      deckB.startCtxTime = now;
      inSource.start(now, deckB.playheadOffset);
      state.manualBlend = true;
      state.mixFrom = "A";
      state.mixTo = "B";
      state.mixToWasCued = wasCued;
      if (wasCued) {
        state.trackCounter += 1;
        addHistoryEntry(deckB);
      }
      setDeckStatus(deckA, "MIXING_OUT");
      setDeckStatus(deckB, "MIXING_IN");
      scheduleFrame();
    } else if (state.activeDeck === "B" && ["CUED", "PREV"].includes(deckA.status) && deckA.buffer && xf < 0.98) {
      const wasCued = deckA.status === "CUED";
      const inSource = createPlaybackNodes(deckA, 0, dom.bassSwapToggle.checked ? BASS_CUT_HZ : LOW_PASS_OPEN_HZ);
      deckA.startCtxTime = now;
      inSource.start(now, deckA.playheadOffset);
      state.manualBlend = true;
      state.mixFrom = "B";
      state.mixTo = "A";
      state.mixToWasCued = wasCued;
      if (wasCued) {
        state.trackCounter += 1;
        addHistoryEntry(deckA);
      }
      setDeckStatus(deckB, "MIXING_OUT");
      setDeckStatus(deckA, "MIXING_IN");
      scheduleFrame();
    }

    const angle = xf * (Math.PI / 2);
    const bothLoaded = Boolean(deckA.buffer && deckB.buffer);
    const gainA = bothLoaded ? Math.cos(angle) : deckA.buffer ? 1.0 : 0.0;
    const gainB = bothLoaded ? Math.sin(angle) : deckB.buffer ? 1.0 : 0.0;
    const useSwap = dom.bassSwapToggle.checked && bothLoaded;
    const [hzA, hzB] = useSwap ? computeBassSwapPair(xf) : [LOW_PASS_OPEN_HZ, LOW_PASS_OPEN_HZ];

    for (const [deck, gain, hz] of [
      [deckA, gainA, hzA],
      [deckB, gainB, hzB],
    ]) {
      if (!deck.gainNode) continue;
      deck.currentGain = gain;
      const finalHz = state.lowKill[deck.id] ? BASS_CUT_HZ : hz;
      deck.bassCut = finalHz > 80;
      if (typeof deck.gainNode.gain.setTargetAtTime === "function") {
        deck.gainNode.gain.setTargetAtTime(gain, now, 0.015);
      } else {
        deck.gainNode.gain.setValueAtTime(gain, now);
      }
      if (deck.filter) {
        if (typeof deck.filter.frequency.setTargetAtTime === "function") {
          deck.filter.frequency.setTargetAtTime(finalHz, now, 0.015);
        } else {
          deck.filter.frequency.setValueAtTime(finalHz, now);
        }
      }
      renderDeckMetadata(deck);
    }

    const inSwapZone = useSwap && xf >= 0.42 && xf <= 0.58;
    dom.bassSwapIndicator.classList.toggle("active", inSwapZone);
    dom.bassSwapIndicator.textContent = inSwapZone ? "SWAPPING BASS" : "BASS-SWAP EQ";
    if (state.manualBlend) {
      dom.mixStatusLabel.textContent = `MANUAL BLEND ${Math.round(gainA * 100)}/${Math.round(gainB * 100)}`;
    }
    updateGuide();
  }

  function commitManualCrossfaderIfAtEdge() {
    if (!state.manualBlend) return;
    if (state.crossfader >= 0.98 && state.decks.B.buffer) {
      const returnedToOriginal = state.mixFrom === "B" && state.mixToWasCued;
      finishCrossfade("A", "B", { cancelledCue: returnedToOriginal });
    } else if (state.crossfader <= 0.02 && state.decks.A.buffer) {
      const returnedToOriginal = state.mixFrom === "A" && state.mixToWasCued;
      finishCrossfade("B", "A", { cancelledCue: returnedToOriginal });
    }
  }

  function applyLowKill(deckId) {
    const deck = state.decks[deckId];
    const killed = state.lowKill[deckId];
    const btn = deckId === "A" ? dom.btnKillA : dom.btnKillB;
    btn.setAttribute("aria-pressed", String(killed));
    if (state.audioCtx && deck.filter) {
      const now = state.audioCtx.currentTime;
      const targetHz = killed ? BASS_CUT_HZ : LOW_PASS_OPEN_HZ;
      deck.filter.frequency.cancelScheduledValues(now);
      if (typeof deck.filter.frequency.setTargetAtTime === "function") {
        deck.filter.frequency.setTargetAtTime(targetHz, now, 0.015);
      } else {
        deck.filter.frequency.setValueAtTime(targetHz, now);
      }
    }
    deck.bassCut = killed;
    renderDeckMetadata(deck);
  }

  function rescheduleActiveMixCurves(deck) {
    if (!state.mixing || !state.audioCtx || !deck.gainNode) return;
    if (deck.id !== state.mixFrom && deck.id !== state.mixTo) return;
    const now = state.audioCtx.currentTime;
    const endAt = state.mixStartCtxTime + state.mixDuration;
    const remSec = Math.max(0.1, endAt - now);
    const p = Math.min(1, Math.max(0, (now - state.mixStartCtxTime) / state.mixDuration));
    const isOut = deck.id === state.mixFrom;
    const curGain = isOut ? Math.cos(p * (Math.PI / 2)) : Math.sin(p * (Math.PI / 2));
    const targetGain = isOut ? 0 : 1;
    deck.currentGain = curGain;
    deck.gainNode.gain.cancelScheduledValues(now);
    deck.gainNode.gain.setValueAtTime(curGain, now);
    deck.gainNode.gain.linearRampToValueAtTime(targetGain, now + remSec);

    if (deck.filter) {
      deck.filter.frequency.cancelScheduledValues(now);
      if (state.lowKill[deck.id]) {
        deck.filter.frequency.setValueAtTime(BASS_CUT_HZ, now);
        deck.bassCut = true;
      } else if (dom.bassSwapToggle.checked) {
        const [outHz, inHz] = computeBassSwapPair(p);
        const curHz = isOut ? outHz : inHz;
        const targetHz = isOut ? BASS_CUT_HZ : LOW_PASS_OPEN_HZ;
        deck.filter.frequency.setValueAtTime(curHz, now);
        deck.filter.frequency.linearRampToValueAtTime(targetHz, now + remSec);
        deck.bassCut = curHz > 80;
      } else {
        deck.filter.frequency.setValueAtTime(LOW_PASS_OPEN_HZ, now);
        deck.bassCut = false;
      }
    }

    if (deck.pitchRamp && deck.source && deck.source.playbackRate) {
      const curRate = getDeckCurrentPitchRate(deck);
      deck.pitchRate = curRate;
      deck.pitchRamp = {
        startTime: now,
        endTime: now + remSec,
        startRate: curRate,
        endRate: deck.pitchRamp.endRate,
      };
      if (typeof deck.source.playbackRate.cancelScheduledValues === "function") {
        deck.source.playbackRate.cancelScheduledValues(now);
      }
      if (typeof deck.source.playbackRate.setValueAtTime === "function") {
        deck.source.playbackRate.setValueAtTime(curRate, now);
      }
      if (typeof deck.source.playbackRate.linearRampToValueAtTime === "function") {
        deck.source.playbackRate.linearRampToValueAtTime(deck.pitchRamp.endRate, now + remSec);
      }
    }

    if (state.mixFilterSweep && isOut && deck.fxFilter) {
      const curHz = Timeline ? Timeline.computeAutoFilterSweepHz(p) : 120 + (4200 - 120) * p;
      deck.autoFilterSweep = true;
      deck.autoFilterSweepPct = p * 100;
      deck.fxFilter.type = "highpass";
      deck.fxFilter.Q.value = 2.2;
      deck.fxFilter.frequency.cancelScheduledValues(now);
      deck.fxFilter.frequency.setValueAtTime(curHz, now);
      if (typeof deck.fxFilter.frequency.linearRampToValueAtTime === "function") {
        deck.fxFilter.frequency.linearRampToValueAtTime(4200, now + remSec);
      }
    }

    if (state.mixVocalDuck && isOut && deck.vocalDuckFilter && deck.vocalDuckFilter.gain) {
      const duckDb = TrackAnalysis ? TrackAnalysis.VOCAL_CLASH_DUCK_DB : -7.5;
      deck.vocalDucked = true;
      deck.vocalDuckFilter.gain.cancelScheduledValues(now);
      deck.vocalDuckFilter.gain.setValueAtTime(duckDb, now);
    }

    if (isOut && deck.delaySend && state.delayNode) {
      const peakSend = state.mixFilterSweep ? 0.55 : 0.28;
      deck.delaySend.gain.cancelScheduledValues(now);
      deck.delaySend.gain.setValueAtTime(p >= 0.5 ? peakSend * (1 - p) : 0, now);
      if (typeof deck.delaySend.gain.linearRampToValueAtTime === "function") {
        deck.delaySend.gain.linearRampToValueAtTime(0, now + remSec);
      }
    }
  }

  function abortActiveMixForStoppedDeck(stoppedDeckId) {
    if (!state.mixing && !state.manualBlend) return;
    const now = state.audioCtx ? state.audioCtx.currentTime : 0;
    const survivorId = otherDeckId(stoppedDeckId);
    const stoppedDeck = state.decks[stoppedDeckId];
    const survivor = state.decks[survivorId];

    state.mixing = false;
    state.manualBlend = false;
    state.mixFrom = null;
    state.mixTo = null;
    state.mixToWasCued = false;
    state.mixMode = "SYNC";
    state.mixFilterSweep = false;
    state.mixVocalDuck = false;
    state.mixOutStartRate = 1.0;
    state.mixOutEndRate = 1.0;
    state.mixInStartRate = 1.0;
    state.mixInEndRate = 1.0;

    stoppedDeck.pitchRamp = null;
    stoppedDeck.autoFilterSweep = false;
    stoppedDeck.autoFilterSweepPct = 0;

    if (isDeckAudible(survivor) && survivor.buffer) {
      freezeDeckPitchRamp(survivor, now);
      survivor.autoFilterSweep = false;
      survivor.autoFilterSweepPct = 0;
      survivor.currentGain = 1.0;
      survivor.bassCut = state.lowKill[survivorId];
      if (state.audioCtx && survivor.gainNode) {
        survivor.gainNode.gain.cancelScheduledValues(now);
        survivor.gainNode.gain.setValueAtTime(1.0, now);
      }
      if (state.audioCtx && survivor.filter) {
        survivor.filter.frequency.cancelScheduledValues(now);
        survivor.filter.frequency.setValueAtTime(
          state.lowKill[survivorId] ? BASS_CUT_HZ : LOW_PASS_OPEN_HZ,
          now
        );
      }
      if (state.audioCtx && survivor.fxFilter) {
        survivor.fxFilter.frequency.cancelScheduledValues(now);
        applyDeckFilterNode(survivor);
      }
      survivor.vocalDucked = false;
      if (state.audioCtx && survivor.vocalDuckFilter && survivor.vocalDuckFilter.gain) {
        survivor.vocalDuckFilter.gain.cancelScheduledValues(now);
        survivor.vocalDuckFilter.gain.setValueAtTime(0, now);
      }
      if (state.audioCtx && survivor.delaySend) {
        survivor.delaySend.gain.cancelScheduledValues(now);
        survivor.delaySend.gain.setValueAtTime(0, now);
      }
      state.activeDeck = survivorId;
      setCrossfaderUi(survivorId === "A" ? 0 : 1);
      setDeckStatus(survivor, "PLAYING");
      renderDeckMetadata(survivor);
      dom.mixStatusLabel.textContent = `ON AIR: DECK ${survivorId}`;
    } else {
      state.activeDeck = null;
      dom.mixStatusLabel.textContent = "PAUSED";
    }
    dom.bassSwapIndicator.classList.remove("active");
    dom.bassSwapIndicator.textContent = "BASS-SWAP EQ";
    updateCrossfadeLabel();
  }

  function seekDeckTo(deck, targetSec) {
    if (!deck.buffer || !deck.duration) return;
    const clamped = Math.max(0, Math.min(deck.duration - 0.1, targetSec));
    if (deck.autoHoldLoop || (deck.loopBeats > 0 && (clamped < deck.loopStart || clamped >= deck.loopEnd))) {
      deck.loopBeats = 0;
      deck.loopStart = 0;
      deck.loopEnd = 0;
      deck.autoHoldLoop = false;
      deck.autoHoldSince = 0;
    }
    deck.playheadOffset = clamped;
    deck.vinylAngle = (clamped / VINYL_SEC_PER_TURN) * Math.PI * 2;
    deck.waveDirty = true;

    if (isDeckAudible(deck) && state.audioCtx) {
      const prevGain = deck.currentGain;
      const prevHp = deck.bassCut ? BASS_CUT_HZ : LOW_PASS_OPEN_HZ;
      stopDeckNodes(deck);
      const src = createPlaybackNodes(deck, prevGain, prevHp);
      deck.startCtxTime = state.audioCtx.currentTime;
      src.start(deck.startCtxTime, deck.playheadOffset);
      rescheduleActiveMixCurves(deck);
    }
    renderDeckMetadata(deck);
    scheduleFrame();
  }

  function playScratchGrain(deck, deltaAngle, dtSec) {
    if (!deck.buffer || !state.audioCtx) return;
    const ctx = state.audioCtx;
    const grainSec = 0.085;
    const sampleRate = deck.buffer.sampleRate;
    const frameCount = Math.max(64, Math.floor(grainSec * sampleRate));
    const channels = Math.min(2, deck.buffer.numberOfChannels);
    const grainBuf = ctx.createBuffer(channels, frameCount, sampleRate);
    const reverse = deltaAngle < 0;
    const centerSample = Math.floor(deck.playheadOffset * sampleRate);
    const maxSample = deck.buffer.length - 1;

    for (let ch = 0; ch < channels; ch++) {
      const src = deck.buffer.getChannelData(ch);
      const dst = grainBuf.getChannelData(ch);
      for (let i = 0; i < frameCount; i++) {
        const idx = reverse ? centerSample - i : centerSample + i;
        const sample = idx >= 0 && idx <= maxSample ? src[idx] : 0;
        const env = Math.sin((i / (frameCount - 1)) * Math.PI);
        dst[i] = sample * env;
      }
    }

    const srcNode = ctx.createBufferSource();
    srcNode.buffer = grainBuf;
    const deltaSec = Math.abs((deltaAngle / (Math.PI * 2)) * VINYL_SEC_PER_TURN);
    const speed = dtSec > 0 ? deltaSec / dtSec : 1;
    srcNode.playbackRate.value = Math.max(0.35, Math.min(3.0, speed));

    const filter = ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.value = state.lowKill[deck.id] || deck.bassCut ? BASS_CUT_HZ : LOW_PASS_OPEN_HZ;

    const gain = ctx.createGain();
    const audibleGain = Math.max(0.35, deck.currentGain || 0.75);
    gain.gain.value = audibleGain;

    srcNode.connect(filter);
    filter.connect(gain);
    gain.connect(state.masterGain);
    srcNode.onended = () => {
      try { srcNode.disconnect(); } catch {}
      try { filter.disconnect(); } catch {}
      try { gain.disconnect(); } catch {}
    };
    srcNode.start();
  }

  function setupVinylScratch(deckId) {
    const vinyl = dom.decks[deckId].vinyl;
    if (!vinyl || typeof vinyl.addEventListener !== "function") return;

    function pointerAngle(event) {
      const rect = vinyl.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      return Math.atan2(event.clientY - cy, event.clientX - cx);
    }

    vinyl.addEventListener("pointerdown", (event) => {
      const deck = state.decks[deckId];
      if (!deck.buffer) return;
      ensureAudioContext();
      event.preventDefault();
      if (typeof vinyl.setPointerCapture === "function") {
        vinyl.setPointerCapture(event.pointerId);
      }
      const wasPlaying = isDeckAudible(deck);
      const prevStatus = deck.status;
      const prevGain = deck.currentGain || (deckId === state.activeDeck ? 1.0 : 0.75);
      const prevHp = deck.bassCut ? BASS_CUT_HZ : LOW_PASS_OPEN_HZ;
      deck.playheadOffset = getDeckElapsed(deck);
      if (deck.autoHoldLoop) {
        deck.loopBeats = 0;
        deck.loopStart = 0;
        deck.loopEnd = 0;
        deck.autoHoldLoop = false;
        deck.autoHoldSince = 0;
      }
      if (wasPlaying) stopDeckNodes(deck);
      deck.currentGain = prevGain;
      deck.bassCut = prevHp > 80;
      const scratchSession = ScratchEngine
        ? ScratchEngine.startSession(state.audioCtx, deck, state.masterGain, {
            hpHz: state.lowKill[deck.id] || deck.bassCut ? BASS_CUT_HZ : LOW_PASS_OPEN_HZ,
            gain: Math.max(0.55, prevGain),
          })
        : null;
      const eventTs = typeof event.timeStamp === "number" && event.timeStamp > 0 ? event.timeStamp : performance.now();
      deck.scratch = {
        pointerId: event.pointerId,
        lastAngle: pointerAngle(event),
        lastTime: eventTs,
        lastGrainTime: 0,
        wasPlaying,
        prevStatus,
        prevGain,
        prevHp,
        session: scratchSession,
      };
      setDeckStatus(deck, "SCRATCHING");
      scheduleFrame();
    });

    vinyl.addEventListener("pointermove", (event) => {
      const deck = state.decks[deckId];
      if (!deck.scratch || deck.scratch.pointerId !== event.pointerId) return;
      const angle = pointerAngle(event);
      let delta = angle - deck.scratch.lastAngle;
      if (delta > Math.PI) delta -= Math.PI * 2;
      if (delta < -Math.PI) delta += Math.PI * 2;
      const now = typeof event.timeStamp === "number" && event.timeStamp > 0 ? event.timeStamp : performance.now();
      const dtSec = Math.max(0.002, (now - deck.scratch.lastTime) / 1000);
      deck.scratch.lastAngle = angle;
      deck.scratch.lastTime = now;

      deck.vinylAngle += delta;
      vinyl.style.transform = `rotate(${deck.vinylAngle}rad)`;

      const deltaSec = (delta / (Math.PI * 2)) * VINYL_SEC_PER_TURN;
      deck.playheadOffset = Math.max(0, Math.min(deck.duration - 0.05, deck.playheadOffset + deltaSec));
      deck.waveDirty = true;

      if (deck.scratch.session) {
        deck.scratch.session.updateMotion(deck.playheadOffset, delta, dtSec, VINYL_SEC_PER_TURN);
      } else if (Math.abs(delta) > 0.025 && now - deck.scratch.lastGrainTime >= 42) {
        deck.scratch.lastGrainTime = now;
        playScratchGrain(deck, delta, dtSec);
      }
      scheduleFrame();
    });

    const endScratch = (event) => {
      const deck = state.decks[deckId];
      if (!deck.scratch || deck.scratch.pointerId !== event.pointerId) return;
      const info = deck.scratch;
      deck.scratch = null;
      if (info.session) info.session.stop();
      if (info.wasPlaying && deck.buffer) {
        const ctx = ensureAudioContext();
        if (deck.loopBeats > 0 && (deck.playheadOffset < deck.loopStart || deck.playheadOffset >= deck.loopEnd)) {
          deck.loopBeats = 0;
          deck.loopStart = 0;
          deck.loopEnd = 0;
        }
        if (deck.synced && !state.mixing) {
          const other = state.decks[otherDeckId(deck.id)];
          if (other.buffer && isDeckAudible(other) && deck.bpm && other.bpm) {
            const targetBpm = getDeckEffectiveBpm(other) * other.pitchRate;
            const sync = BeatSync.computeSyncPitch(getDeckEffectiveBpm(deck), targetBpm);
            deck.pitchRate = sync.rate;
            const nudge = BeatSync.computeLivePhaseNudge(
              other,
              deck,
              getDeckElapsed(other),
              deck.playheadOffset
            );
            if (Math.abs(nudge.deltaSec) > 0.015) {
              deck.playheadOffset = Math.max(
                0,
                Math.min(deck.duration - 0.05, deck.playheadOffset + nudge.deltaSec)
              );
              deck.vinylAngle = (deck.playheadOffset / VINYL_SEC_PER_TURN) * Math.PI * 2;
              deck.waveDirty = true;
            }
          }
        }
        const src = createPlaybackNodes(deck, info.prevGain, info.prevHp);
        deck.startCtxTime = ctx.currentTime;
        if (ScratchEngine) {
          ScratchEngine.applyMotorSpinUp(src, deck.pitchRate, ctx, 0.065);
        }
        src.start(deck.startCtxTime, deck.playheadOffset);
        setDeckStatus(deck, info.prevStatus);
        rescheduleActiveMixCurves(deck);
      } else if (deck.buffer) {
        setDeckStatus(deck, info.prevStatus === "PREV" ? "PREV" : "CUED");
      } else {
        setDeckStatus(deck, "EMPTY");
      }
      renderDeckMetadata(deck);
      scheduleFrame();
    };

    vinyl.addEventListener("pointerup", endScratch);
    vinyl.addEventListener("pointercancel", endScratch);
  }

  function setupWaveformSeek(deckId) {
    const canvas = dom.decks[deckId].wave;
    if (!canvas || typeof canvas.addEventListener !== "function") return;
    canvas.addEventListener("click", (event) => {
      const deck = state.decks[deckId];
      if (!deck.buffer || !deck.duration) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(0.995, (event.clientX - rect.left) / rect.width));
      seekDeckTo(deck, ratio * deck.duration);
    });
  }

  function drawWaveform(deck) {
    const canvas = dom.decks[deck.id].wave;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width <= 0 || height <= 0) return;
    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      deck.waveDirty = true;
    }

    const activeMotion = isDeckAudible(deck) || Boolean(deck.scratch);
    if (!activeMotion && !deck.waveDirty) return;
    deck.waveDirty = false;

    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const midY = height / 2;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.15)";
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(width, midY);
    ctx.stroke();

    if (!deck.peaks || !deck.duration) {
      dom.decks[deck.id].time.textContent = "00:00 / 00:00";
      return;
    }

    const fadeSec = getRequestedCrossfadeSec(deck);
    const outroStartSec =
      deck.mixOutSec && deck.mixOutSec > 0 && deck.mixOutSec < deck.duration
        ? deck.mixOutSec
        : deck.duration * (1 - Math.min(0.45, fadeSec / deck.duration));
    const fadeStartX = width * Math.max(0.5, Math.min(0.98, outroStartSec / deck.duration));
    ctx.fillStyle = "rgba(255, 129, 75, 0.12)";
    ctx.fillRect(fadeStartX, 0, width - fadeStartX, height);

    if (deck.mixInSec > 0.5 && deck.mixInSec < deck.duration) {
      const inX = (deck.mixInSec / deck.duration) * width;
      ctx.fillStyle = "rgba(151, 221, 164, 0.75)";
      ctx.fillRect(inX - 1, 0, 2, height);
    }
    if (deck.mixOutSec && deck.mixOutSec > 0 && deck.mixOutSec < deck.duration) {
      const outX = (deck.mixOutSec / deck.duration) * width;
      ctx.fillStyle = "rgba(255, 129, 75, 0.75)";
      ctx.fillRect(outX - 1, 0, 2, height);
    }

    if (deck.loopBeats > 0 && deck.loopEnd > deck.loopStart) {
      const lx = (deck.loopStart / deck.duration) * width;
      const lw = Math.max(2, ((deck.loopEnd - deck.loopStart) / deck.duration) * width);
      ctx.fillStyle = "rgba(239, 210, 137, 0.24)";
      ctx.fillRect(lx, 0, lw, height);
    }

    if (deck.cuePoint > 0) {
      const cx = (deck.cuePoint / deck.duration) * width;
      ctx.fillStyle = "#efd289";
      ctx.fillRect(cx - 1, 0, 2, 10);
    }

    const elapsed = getDeckElapsed(deck);
    const playRatio = deck.duration > 0 ? elapsed / deck.duration : 0;
    const playX = playRatio * width;

    const peaks = deck.peaks;
    const barW = width / peaks.length;
    const activeColor = deck.id === "A" ? "#ff814b" : "#b6d7c4";
    const dimColor = deck.id === "A" ? "#75452d" : "#50695a";

    for (let i = 0; i < peaks.length; i++) {
      const x = i * barW;
      const amp = Math.max(2, peaks[i] * (height * 0.42));
      ctx.fillStyle = x <= playX ? activeColor : dimColor;
      ctx.fillRect(x, midY - amp, Math.max(1, barW - 0.8), amp * 2);
    }

    if (playRatio > 0 && playRatio < 1) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(playX, 0);
      ctx.lineTo(playX, height);
      ctx.stroke();
    }

    const remaining = Math.max(0, deck.duration - elapsed);
    dom.decks[deck.id].time.textContent = `${formatTime(elapsed)} / -${formatTime(remaining)}`;

    if (isDeckAudible(deck) && dom.decks[deck.id].vinyl) {
      deck.vinylAngle = (elapsed / VINYL_SEC_PER_TURN) * Math.PI * 2;
      dom.decks[deck.id].vinyl.style.transform = `rotate(${deck.vinylAngle}rad)`;
    }
  }

  function drawSpectrum() {
    const canvas = dom.spectrumCanvas;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width <= 0 || height <= 0) return;
    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      state.spectrumGrad = null;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    ctx.strokeStyle = "rgba(169, 173, 166, 0.12)";
    ctx.lineWidth = 1;
    for (const frac of [0.25, 0.5, 0.75]) {
      const y = Math.round(height * frac) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    const bars = 48;
    const gap = 2;
    const barW = (width - gap * (bars + 1)) / bars;
    const anyPlaying = isDeckAudible(state.decks.A) || isDeckAudible(state.decks.B);

    if (anyPlaying && state.analyser && state.freqBins) {
      state.analyser.getByteFrequencyData(state.freqBins);
      if (state.timeBins && typeof state.analyser.getByteTimeDomainData === "function") {
        state.analyser.getByteTimeDomainData(state.timeBins);
      }
    }

    if (!state.spectrumGrad || state.spectrumGradHeight !== height) {
      const grad = ctx.createLinearGradient(0, height, 0, 0);
      grad.addColorStop(0, "#678c72");
      grad.addColorStop(0.55, "#e1d897");
      grad.addColorStop(1, "#ff814b");
      state.spectrumGrad = grad;
      state.spectrumGradHeight = height;
    }

    let lowEnergy = 0;
    let highEnergy = 0;
    let peakVal = 0;

    for (let i = 0; i < bars; i++) {
      const binIndex = Math.floor((i / bars) * (state.freqBins ? state.freqBins.length * 0.72 : 1));
      const val = anyPlaying && state.freqBins ? state.freqBins[binIndex] / 255 : 0;
      if (val > peakVal) peakVal = val;
      if (i < bars / 2) lowEnergy += val;
      else highEnergy += val;

      const h = Math.max(2, val * (height - 10));
      state.peakCaps[i] = Math.max(h, state.peakCaps[i] - 0.9);
      const x = gap + i * (barW + gap);

      ctx.fillStyle = state.spectrumGrad;
      ctx.fillRect(x, height - h, barW, h);

      ctx.fillStyle = "rgba(255, 255, 255, 0.78)";
      ctx.fillRect(x, height - state.peakCaps[i] - 2, barW, 2);
    }

    const vuL = anyPlaying ? Math.min(100, Math.round((lowEnergy / (bars / 2)) * 135)) : 0;
    const vuR = anyPlaying ? Math.min(100, Math.round((highEnergy / (bars / 2)) * 155)) : 0;
    if (dom.vuLeft) dom.vuLeft.style.width = `${vuL}%`;
    if (dom.vuRight) dom.vuRight.style.width = `${vuR}%`;
    if (dom.masterDb) {
      if (!anyPlaying || peakVal < 0.005) {
        dom.masterDb.textContent = "−∞ dB";
      } else {
        const db = Math.max(-48, Math.round(20 * Math.log10(peakVal)));
        dom.masterDb.textContent = `${db > 0 ? "+" : ""}${db} dB`;
      }
    }
  }

  function schedulerTick() {
    if (state.generation.graceTimer && !state.generation.active) {
      renderPipeline();
    }
    if (!state.running || !state.audioCtx) {
      if (dom.mixCountdown) dom.mixCountdown.textContent = "--:--";
      return;
    }

    const now = state.audioCtx.currentTime;
    updateDeckSyncUi(state.decks.A);
    updateDeckSyncUi(state.decks.B);
    const shouldAnimate =
      isDeckAudible(state.decks.A) ||
      isDeckAudible(state.decks.B) ||
      Boolean(state.decks.A.scratch) ||
      Boolean(state.decks.B.scratch);
    if (shouldAnimate) {
      const staleFrame = state.frame !== null && performance.now() - state.lastTickAt > 600;
      if (staleFrame) {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(state.frame);
        state.frame = null;
      }
      if (state.frame === null) {
        drawWaveform(state.decks.A);
        drawWaveform(state.decks.B);
        scheduleFrame();
      }
    }

    if (state.mixing) {
      const p = Math.min(1, Math.max(0, (now - state.mixStartCtxTime) / state.mixDuration));
      const outDeck = state.decks[state.mixFrom];
      const inDeck = state.decks[state.mixTo];
      const angle = p * (Math.PI / 2);
      outDeck.currentGain = Math.cos(angle);
      inDeck.currentGain = Math.sin(angle);
      outDeck.pitchRate = getDeckCurrentPitchRate(outDeck);
      inDeck.pitchRate = getDeckCurrentPitchRate(inDeck);
      if (state.mixFilterSweep) {
        outDeck.autoFilterSweep = true;
        outDeck.autoFilterSweepPct = p * 100;
      }
      if (dom.bassSwapToggle.checked) {
        outDeck.bassCut = p >= 0.5;
        inDeck.bassCut = p < 0.5;
      } else {
        outDeck.bassCut = state.lowKill[outDeck.id];
        inDeck.bassCut = state.lowKill[inDeck.id];
      }
      renderDeckMetadata(outDeck);
      renderDeckMetadata(inDeck);
      updateCrossfadeLabel();

      const faderPos = state.mixFrom === "A" ? p : 1 - p;
      setCrossfaderUi(faderPos);
      const inSwap = dom.bassSwapToggle.checked && p >= 0.42 && p <= 0.58;
      dom.bassSwapIndicator.classList.toggle("active", inSwap);
      dom.bassSwapIndicator.textContent = inSwap ? "SWAPPING BASS" : "BASS-SWAP EQ";
      if (dom.mixCountdown) {
        dom.mixCountdown.textContent = `MIX ${Math.max(0, Math.ceil(state.mixDuration * (1 - p)))}s`;
      }

      if (p >= 1) {
        finishCrossfade();
      }
      return;
    }

    if (state.manualBlend) {
      if (dom.mixCountdown) dom.mixCountdown.textContent = "MANUAL";
      for (const id of ["A", "B"]) {
        const deck = state.decks[id];
        if (isDeckAudible(deck) && !deck.scratch && getDeckRealRemaining(deck) <= 0.08) {
          const otherId = otherDeckId(id);
          if (state.decks[otherId].buffer) {
            finishCrossfade(id, otherId);
            return;
          }
        }
      }
      return;
    }

    if (state.activeDeck) {
      const active = state.decks[state.activeDeck];
      const standby = state.decks[otherDeckId(state.activeDeck)];
      if (active.scratch || !isDeckAudible(active) || (active.loopBeats > 0 && !active.autoHoldLoop)) return;
      const elapsed = getDeckElapsed(active);
      const realRemaining = getDeckRealRemaining(active);
      const crossfadeSec = getRequestedCrossfadeSec(active);
      const barRealSec = (4 * 60) / (getDeckEffectiveBpm(active) * active.pitchRate);

      if (active.autoHoldLoop) {
        if (dom.mixCountdown) dom.mixCountdown.textContent = "HOLD LOOP";
        if (standby.status === "CUED") {
          const heldSec = Math.max(0, now - active.autoHoldSince);
          const nextBar = BeatSync.computeNextPhraseBoundary(active, elapsed, 1);
          if (nextBar.delayRealSec <= 0.35 || BeatSync.isNearPhraseBoundary(active, elapsed, 0.45) || heldSec >= barRealSec) {
            const delay = nextBar.delayRealSec <= 0.35 ? nextBar.delayRealSec : 0;
            startCrossfade(active.id, standby.id, { scheduledAt: now + delay, phraseBars: 1 });
          }
        } else {
          dom.mixStatusLabel.textContent = "HOLDING LOOP · WAITING FOR NEXT TRACK…";
          if (!state.generation.active && !state.generation.graceTimer) {
            scheduleNextGeneration(standby.id, active, state.runToken, { immediate: true });
          }
        }
        return;
      }

      const outDelayCandidate =
        active.mixOutSec && active.mixOutSec > elapsed
          ? (active.mixOutSec - elapsed) / Math.max(0.5, getDeckCurrentPitchRate(active))
          : null;
      const fallbackUntilMix = Math.max(0, realRemaining - crossfadeSec);
      const untilMix =
        outDelayCandidate !== null && realRemaining - outDelayCandidate >= Math.min(crossfadeSec, 4)
          ? Math.min(outDelayCandidate, fallbackUntilMix)
          : fallbackUntilMix;
      if (dom.mixCountdown) {
        dom.mixCountdown.textContent =
          standby.status === "CUED" ? `NEXT ${formatTime(untilMix)}` : `-${formatTime(Math.max(0, realRemaining))}`;
      }

      if (standby.status === "CUED") {
        const outDelay =
          active.mixOutSec && active.mixOutSec > elapsed
            ? (active.mixOutSec - elapsed) / Math.max(0.5, active.pitchRate)
            : null;
        if (outDelay !== null && outDelay <= 0.35 && realRemaining - outDelay >= Math.min(crossfadeSec, 4)) {
          startCrossfade(active.id, standby.id, {
            scheduledAt: now + outDelay,
            phraseBars: 16,
          });
        } else {
          const plan = BeatSync.computeScheduledCrossfade(active, elapsed, crossfadeSec, 0.35);
          if (plan.shouldTrigger) {
            startCrossfade(active.id, standby.id, {
              scheduledAt: now + plan.delayRealSec,
              phraseBars: plan.phraseBars,
            });
          }
        }
      } else if (realRemaining <= Math.max(crossfadeSec, 8) && active.duration >= 12) {
        if (engageAutoHoldLoop(active, elapsed)) {
          if (dom.mixCountdown) dom.mixCountdown.textContent = "HOLD LOOP";
          dom.mixStatusLabel.textContent = "HOLDING LOOP · WAITING FOR NEXT TRACK…";
          if (!state.generation.active && !state.generation.graceTimer) {
            scheduleNextGeneration(standby.id, active, state.runToken, { immediate: true });
          }
          return;
        }
      } else if (realRemaining <= 0.05) {
        stopDeckNodes(active);
        active.playheadOffset = 0;
        active.vinylAngle = 0;
        active.waveDirty = true;
        setDeckStatus(active, active.buffer ? "PREV" : "EMPTY");
        renderDeckMetadata(active);
        state.activeDeck = null;
        state.waitSince = Date.now();
        updateGuide();
        if (standby.status === "CUED") {
          startDeckPlayback(standby.id, state.runToken);
        } else {
          dom.mixStatusLabel.textContent = "WAITING FOR NEXT TRACK…";
          if (!state.generation.active && !state.generation.graceTimer) {
            scheduleNextGeneration(standby.id, active, state.runToken, { immediate: true });
          }
        }
      }
    }
  }

  function tick() {
    state.frame = null;
    state.lastTickAt = performance.now();
    try {
      schedulerTick();
      drawWaveform(state.decks.A);
      drawWaveform(state.decks.B);
      drawSpectrum();
    } catch (err) {
      if (typeof console !== "undefined" && typeof console.error === "function") {
        console.error("DJEndlACE render tick error:", err);
      }
    } finally {
      const keepAnimating =
        isDeckAudible(state.decks.A) ||
        isDeckAudible(state.decks.B) ||
        Boolean(state.decks.A.scratch) ||
        Boolean(state.decks.B.scratch);
      if (keepAnimating) scheduleFrame();
    }
  }

  function scheduleFrame() {
    if (state.frame === null) state.frame = requestAnimationFrame(tick);
  }

  function startAutoDj() {
    const ctx = ensureAudioContext();
    startAudioKeepAlive(ctx);
    state.localOnly = !state.available;
    state.available = false;
    state.automatic = readRequest();
    markVibeDirty(false);
    state.running = true;
    state.waitSince = Date.now();
    state.runToken += 1;
    state.activeDeck = null;
    state.mixing = false;
    state.manualBlend = false;
    dom.btnStartStop.classList.add("running");
    dom.btnStartStopLabel.textContent = "STOP";
    dom.mixStatusLabel.textContent = "PREPARING OPENING…";
    scheduleNextGeneration("A", null, state.runToken, { immediate: true });
  }

  function stopAutoDj() {
    stopAudioKeepAlive();
    state.available = false;
    state.running = false;
    state.runToken += 1;
    state.trackCounter = 0;
    state.recentVocals = [];
    state.mixing = false;
    state.manualBlend = false;
    state.activeDeck = null;
    markVibeDirty(false);
    cancelActiveGeneration("Stopped · Ready to start");

    stopDeckNodes(state.decks.A, 0.25);
    stopDeckNodes(state.decks.B, 0.25);

    for (const id of ["A", "B"]) {
      const deck = state.decks[id];
      Object.assign(deck, createEmptyDeck(id));
      setDeckStatus(deck, "EMPTY");
      renderDeckMetadata(deck);
    }

    state.peakCaps.fill(0);
    if (state.freqBins) state.freqBins.fill(0);
    setCrossfaderUi(0);
    dom.bassSwapIndicator.classList.remove("active");
    dom.bassSwapIndicator.textContent = "BASS-SWAP EQ";
    if (dom.mixCountdown) dom.mixCountdown.textContent = "--:--";
    if (state.audioCtx && typeof state.audioCtx.suspend === "function") {
      setTimeout(() => {
        if (!state.running && state.audioCtx && state.audioCtx.state === "running") {
          state.audioCtx.suspend();
        }
      }, 300);
    }
    scheduleFrame();
    pollAceStatus();
    dom.btnStartStop.classList.remove("running");
    dom.btnStartStopLabel.textContent = "START AUTO-DJ";
    dom.mixStatusLabel.textContent = "STOPPED";
    updateMixNowButton();
    updateGuide();
  }

  function updateElapsed() {
    const waiting = state.running
      ? !state.activeDeck && state.generation.active
      : ["checking", "loading", "busy"].includes(state.connection);
    const label = waiting ? `Elapsed ${formatTime((Date.now() - state.waitSince) / 1000)}` : "";
    dom.elapsed.textContent = label;
    if (dom.overlayElapsed) dom.overlayElapsed.textContent = label;
  }

  async function pollAceStatus() {
    if (state.checking) return;
    state.checking = true;
    dom.recheck.disabled = true;
    const previous = state.connection;
    try {
      const resp = await fetch("/api/info", { signal: AbortSignal.timeout(5000) });
      const info = await resp.json();
      if (!resp.ok) {
        if (!info.local_launch) throw new Error(`HTTP ${resp.status}`);
        state.connection = info.local_launch === "loading" ? "loading" : "error";
        return;
      }
      if (["error", "failed"].includes(info.readiness)) state.connection = "error";
      else if (info.busy) state.connection = "busy";
      else state.connection = info.readiness === "ready" ? "ready" : "loading";
    } catch (err) {
      state.connection = err.name === "TimeoutError" ? "timeout" : "offline";
    } finally {
      state.checking = false;
      state.available = state.connection === "ready";
      if (!state.running && previous !== state.connection && previous !== "checking") state.waitSince = Date.now();
      const labels = {
        busy: "Busy",
        ready: "Ready",
        loading: "Warming up",
        offline: "Offline",
        timeout: "Timeout",
        error: "Launch failed",
      };
      const kind = ["busy", "loading"].includes(state.connection) ? "busy" : state.available ? "ready" : "offline";
      dom.aceStatusPill.className = `status-pill status-${kind}`;
      dom.aceStatusText.textContent = `ACE · ${labels[state.connection]}`;
      resumeLocalQueue();
      updateGuide();
    }
  }

  function selectPreset(preset, fromMenu = false) {
    state.preset = preset;
    if (!fromMenu) dom.moreGenres.value = "";
    state.preferredKeyscale = state.preset?.default_keyscale || "A minor";
    state.bpmTouched = false;
    dom.targetBpm.value = String(state.preset?.default_bpm ?? 122);
    dom.targetBpmVal.textContent = `${dom.targetBpm.value} BPM`;
    for (const btn of dom.presetGrid.querySelectorAll(".preset-btn")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.presetId === state.preset?.id));
      btn.classList.toggle("selected", btn.dataset.presetId === state.preset?.id);
    }
    markVibeDirty(true);
    updateNextPreview();
    updateGuide();
  }

  async function loadPresets() {
    try {
      const resp = await fetch("/dj/presets");
      const data = await resp.json();
      const genres = new Map([
        ["deep-house", "Deep House"],
        ["melodic-techno", "Melodic Techno"],
        ["lofi-chillhop", "Lo-Fi Chillhop"],
        ["nu-disco", "Nu-Disco"],
      ]);
      dom.presetGrid.replaceChildren();
      for (const [id, name] of genres) {
        const preset = data.presets.find(item => item.id === id);
        if (!preset) continue;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "preset-btn";
        btn.dataset.presetId = id;
        btn.textContent = name;
        btn.setAttribute("aria-pressed", "false");
        btn.addEventListener("click", () =>
          selectPreset(state.preset?.id === id ? null : { ...preset, label: name })
        );
        dom.presetGrid.appendChild(btn);
      }

      const sections = [
        ["Hip-Hop & R&B", { "boom-bap": "Boom Bap", "jp-rap": "90s Japanese Hip-Hop", trap: "Trap", rnb: "R&B", "neo-soul": "Neo Soul" }],
        ["Pop & Rock", { "j-pop": "J-Pop", "city-pop": "City Pop", "indie-rock": "Indie Rock" }],
        ["Dance & Electronic", { "afro-house": "Afro House", "dub-techno": "Dub Techno", "liquid-dnb": "Liquid DnB", synthwave: "Nightdrive Synthwave", ambient: "Ambient" }],
        ["Jazz, Funk & Reggae", { jazz: "Jazz", funk: "Funk", reggae: "Reggae" }],
      ];
      const remaining = new Map(data.presets.filter(p => !genres.has(p.id)).map(p => [p.id, p]));
      const options = new Map();
      function appendOption(parent, preset, label) {
        const option = document.createElement("option");
        option.value = preset.id;
        option.textContent = label;
        parent.appendChild(option);
        options.set(preset.id, { ...preset, label });
        remaining.delete(preset.id);
      }
      for (const [title, names] of sections) {
        const group = document.createElement("optgroup");
        group.label = title;
        for (const [id, label] of Object.entries(names)) {
          if (remaining.has(id)) appendOption(group, remaining.get(id), label);
        }
        if (group.children.length) dom.moreGenres.appendChild(group);
      }
      for (const preset of remaining.values()) appendOption(dom.moreGenres, preset, preset.name);
      dom.moreGenres.hidden = options.size === 0;
      dom.moreGenres.addEventListener("change", () => selectPreset(options.get(dom.moreGenres.value) || null, true));
    } catch {
      dom.notice.textContent = "Could not load presets. You can still type a custom vibe note.";
    }
  }

  dom.btnStartStop.addEventListener("click", () => {
    if (state.running) stopAutoDj();
    else startAutoDj();
  });

  dom.btnMixNow.addEventListener("click", () => {
    if (!state.running || state.mixing || !state.activeDeck) return;
    if (state.manualBlend && state.mixFrom && state.mixTo) {
      finishCrossfade(state.mixFrom, state.mixTo);
      return;
    }
    const nextId = otherDeckId(state.activeDeck);
    if (state.decks[nextId].status === "CUED") {
      startCrossfade(state.activeDeck, nextId);
    }
  });

  dom.masterVolume.addEventListener("input", () => {
    const val = Number(dom.masterVolume.value);
    dom.masterVolumeVal.textContent = `${val}%`;
    if (state.masterGain && state.audioCtx) {
      state.masterGain.gain.setTargetAtTime(val / 100, state.audioCtx.currentTime, 0.03);
    }
  });

  dom.crossfader.addEventListener("input", () => applyManualCrossfader(dom.crossfader.value));
  dom.crossfader.addEventListener("change", commitManualCrossfaderIfAtEdge);

  dom.btnKillA.addEventListener("click", () => {
    state.lowKill.A = !state.lowKill.A;
    applyLowKill("A");
  });
  dom.btnKillB.addEventListener("click", () => {
    state.lowKill.B = !state.lowKill.B;
    applyLowKill("B");
  });

  dom.bassSwapToggle.addEventListener("change", () => {
    if (state.manualBlend) applyManualCrossfader(dom.crossfader.value);
  });

  dom.btnPrepNow.addEventListener("click", () => {
    const args = state.generation.pendingArgs;
    if (!args) return;
    clearTimeout(state.generation.graceTimer);
    state.generation.graceTimer = null;
    state.generation.graceUntil = 0;
    state.generation.pendingArgs = null;
    runGeneration(args.targetDeckId, args.previousDeck, args.runToken, null);
  });

  dom.btnCancelGen.addEventListener("click", () => {
    cancelActiveGeneration("Generation cancelled · GPU freed");
    dom.notice.textContent = "Cancelled background generation to free VRAM.";
  });

  if (dom.autoCleanupToggle) {
    dom.autoCleanupToggle.addEventListener("change", () => {
      if (dom.autoCleanupToggle.checked) cleanupOldGeneratedSessions();
    });
  }

  if (dom.bassSwapToggle) {
    dom.bassSwapToggle.addEventListener("change", () => {
      if (state.mixing) {
        if (state.mixFrom) {
          rescheduleActiveMixCurves(state.decks[state.mixFrom]);
          renderDeckMetadata(state.decks[state.mixFrom]);
        }
        if (state.mixTo) {
          rescheduleActiveMixCurves(state.decks[state.mixTo]);
          renderDeckMetadata(state.decks[state.mixTo]);
        }
        if (!dom.bassSwapToggle.checked) {
          dom.bassSwapIndicator.classList.remove("active");
          dom.bassSwapIndicator.textContent = "BASS-SWAP OFF";
        } else {
          dom.bassSwapIndicator.textContent = "BASS-SWAP EQ";
        }
      } else if (state.manualBlend) {
        applyManualCrossfader(dom.crossfader.value);
      }
    });
  }

  dom.crossfadeSec.addEventListener("input", () => {
    if (dom.mixBars) dom.mixBars.value = "0";
    updateCrossfadeLabel();
    state.decks.A.waveDirty = true;
    state.decks.B.waveDirty = true;
    scheduleFrame();
  });

  if (dom.mixBars) {
    dom.mixBars.addEventListener("change", () => {
      updateCrossfadeLabel();
      state.decks.A.waveDirty = true;
      state.decks.B.waveDirty = true;
      scheduleFrame();
    });
  }

  dom.targetBpm.addEventListener("input", () => {
    state.bpmTouched = true;
    dom.targetBpmVal.textContent = `${dom.targetBpm.value} BPM`;
    markVibeDirty(true);
    updateNextPreview();
    updateGuide();
  });

  dom.trackDuration.addEventListener("input", () => {
    dom.trackDurationVal.textContent = `${dom.trackDuration.value}s`;
    markVibeDirty(true);
    updateNextPreview();
    updateGuide();
  });

  dom.vibeCaption.addEventListener("input", () => {
    markVibeDirty(true);
    if (dom.vibeExampleBadge) {
      dom.vibeExampleBadge.textContent = dom.vibeCaption.value.trim()
        ? "Custom note"
        : "Optional mood & texture";
    }
    updateGuide();
  });

  if (dom.btnGenVibe) {
    dom.btnGenVibe.addEventListener("click", async () => {
      const req = readRequest();
      const snapshotBefore = dom.vibeCaption.value;
      const seedNote = snapshotBefore.trim();
      const provider = dom.vibeProvider?.value || "offline";
      dom.btnGenVibe.disabled = true;
      if (dom.vibeExampleBadge) dom.vibeExampleBadge.textContent = "Generating…";
      try {
        const resp = await fetch("/dj/vibe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            caption: state.preset?.caption || "Deep house",
            seed_note: seedNote,
            target_bpm: req.target_bpm,
            keyscale: req.preferred_keyscale,
            provider,
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
        if (!data.vibe || !String(data.vibe).trim()) throw new Error("Empty vibe returned");
        if (dom.vibeCaption.value !== snapshotBefore) {
          if (dom.vibeExampleBadge) dom.vibeExampleBadge.textContent = "Kept your newer edits";
          return;
        }
        dom.vibeCaption.value = data.vibe || "";
        if (dom.vibeExampleBadge) {
          const labels = { gemini: "Gemini", openai: "OpenAI", offline: "Offline" };
          const via = labels[data.source] || data.source || "Offline";
          dom.vibeExampleBadge.textContent = `${via} · ${data.style || "vibe"}`;
        }
        markVibeDirty(true);
        updateGuide();
      } catch (err) {
        const msg = err?.message || "Generation failed";
        if (dom.vibeExampleBadge) dom.vibeExampleBadge.textContent = "Failed (draft kept)";
        dom.notice.textContent = `Vibe generation failed: ${msg}. Your text was kept.`;
      } finally {
        dom.btnGenVibe.disabled = false;
      }
    });
  }

  if (dom.btnClearVibe) {
    dom.btnClearVibe.addEventListener("click", () => {
      dom.vibeCaption.value = "";
      if (dom.vibeExampleBadge) dom.vibeExampleBadge.textContent = "Optional mood & texture";
      markVibeDirty(true);
      updateGuide();
    });
  }
  dom.vibeLyrics.addEventListener("input", () => {
    markVibeDirty(true);
    if (dom.lyricsSourceBadge) {
      dom.lyricsSourceBadge.textContent = dom.vibeLyrics.value.trim() ? "Custom lyrics" : "Fresh per track";
    }
    updateGuide();
  });

  if (dom.btnGenLyrics) {
    dom.btnGenLyrics.addEventListener("click", async () => {
      const req = readRequest();
      const snapshotBefore = dom.vibeLyrics.value;
      const provider = dom.lyricProvider?.value || "offline";
      dom.btnGenLyrics.disabled = true;
      if (dom.lyricsSourceBadge) dom.lyricsSourceBadge.textContent = "Generating…";
      try {
        const resp = await fetch("/dj/lyrics", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            caption: req.caption,
            seed_lyrics: snapshotBefore.trim(),
            target_bpm: req.target_bpm,
            duration: req.duration,
            keyscale: req.preferred_keyscale,
            provider,
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
        if (!data.lyrics || !String(data.lyrics).trim()) throw new Error("Empty lyrics returned");
        if (dom.vibeLyrics.value !== snapshotBefore) {
          if (dom.lyricsSourceBadge) dom.lyricsSourceBadge.textContent = "Kept your newer edits";
          return;
        }
        dom.vibeLyrics.value = data.lyrics || "";
        if (dom.lyricsSourceBadge) {
          const labels = { gemini: "Gemini", openai: "OpenAI", offline: "Offline" };
          const via = labels[data.source] || data.source || "Offline";
          dom.lyricsSourceBadge.textContent = `${via} · ${data.style || "lyrics"}`;
        }
        markVibeDirty(true);
        updateGuide();
      } catch (err) {
        const msg = err?.message || "Generation failed";
        if (dom.lyricsSourceBadge) dom.lyricsSourceBadge.textContent = "Failed (draft kept)";
        dom.notice.textContent = `Lyric generation failed: ${msg}. Your lyrics were kept.`;
      } finally {
        dom.btnGenLyrics.disabled = false;
      }
    });
  }

  if (dom.btnClearLyrics) {
    dom.btnClearLyrics.addEventListener("click", () => {
      dom.vibeLyrics.value = "";
      if (dom.lyricsSourceBadge) dom.lyricsSourceBadge.textContent = "Fresh per track";
      markVibeDirty(true);
      updateGuide();
    });
  }

  for (const radio of document.querySelectorAll('input[name="voice"]')) {
    radio.addEventListener("change", () => {
      document.getElementById("lyrics-details").hidden = radio.value !== "yes";
      markVibeDirty(true);
      updateGuide();
    });
  }

  document.getElementById("enqueue").addEventListener("click", () => {
    if (getTextBudget().overLimit) return;
    state.queue.push(readRequest());
    renderQueue();
    if (state.running) {
      dom.notice.textContent = "Queued for playback.";
    } else if (!dom.btnStartStop.disabled) {
      dom.notice.textContent = "Queued. Press START AUTO-DJ to begin.";
    } else if (state.connection === "busy") {
      dom.notice.textContent = "Queued. Waiting for ACE Music to finish its current job.";
    } else if (state.connection === "loading" || state.connection === "checking") {
      dom.notice.textContent = "Queued. Waiting for ACE Music to finish warming up.";
    } else {
      dom.notice.textContent = "Queued. Connect ACE Music or drop a local audio file to start.";
    }
  });

  function pickVariedVibeBpm(baseBpm, currentBpm) {
    const center = Number.isFinite(baseBpm) && baseBpm >= 60 ? baseBpm : 122;
    const minBpm = Math.max(60, Math.round(center - 6));
    const maxBpm = Math.min(200, Math.round(center + 6));
    const candidates = [];
    for (let bpm = minBpm; bpm <= maxBpm; bpm++) {
      if (Math.abs(bpm - currentBpm) >= 2) candidates.push(bpm);
    }
    if (!candidates.length) return Math.max(60, Math.min(200, Math.round(center)));
    return candidates[Math.floor(Math.random() * candidates.length)];
  }

  dom.steer.addEventListener("click", () => {
    if (!state.bpmTouched) {
      const baseBpm = state.preset?.default_bpm ?? Number(dom.targetBpm.value) ?? 122;
      const currentBpm = Number(dom.targetBpm.value) || baseBpm;
      const varied = pickVariedVibeBpm(baseBpm, currentBpm);
      dom.targetBpm.value = String(varied);
      dom.targetBpmVal.textContent = `${varied} BPM`;
    }
    state.automatic = readRequest({ includePromptAndLyrics: false });
    state.bpmTouched = false;
    markVibeDirty(false);
    updateNextPreview();
    dom.notice.textContent = `Vibe updated · ${state.automatic.target_bpm} BPM for upcoming auto-mix tracks (Prompt & Lyrics ignored).`;
  });

  dom.replace.addEventListener("click", () => {
    if (dom.replace.disabled) return;
    replaceNextTrack(readRequest());
    dom.notice.textContent = "Replacing next track with your current settings.";
  });

  function addFiles(files) {
    const audio = Array.from(files).filter(file => file.type.startsWith("audio/") || /\.(mp3|wav)$/i.test(file.name));
    for (const file of audio) state.queue.push({ file });
    renderQueue();
    dom.notice.textContent = audio.length
      ? `Queued ${audio.length} local audio file${audio.length === 1 ? "" : "s"}.`
      : "Please select an .mp3 or .wav audio file.";
  }

  document.getElementById("audio-files").addEventListener("change", event => {
    addFiles(event.target.files);
    event.target.value = "";
  });
  const drop = document.getElementById("drop");
  drop.addEventListener("dragover", event => event.preventDefault());
  drop.addEventListener("drop", event => {
    event.preventDefault();
    addFiles(event.dataTransfer.files);
  });

  function setDeckPitch(deck, rate, synced = false, propagate = true) {
    const clamped = Math.max(BeatSync.SYNC_MIN_RATE, Math.min(BeatSync.SYNC_MAX_RATE, rate));
    if (isDeckAudible(deck) && state.audioCtx) {
      deck.playheadOffset = getDeckElapsed(deck);
      deck.startCtxTime = state.audioCtx.currentTime;
    }
    deck.pitchRate = clamped;
    deck.pitchRamp = null;
    deck.synced = Boolean(synced && Math.abs(clamped - rate) <= 0.0025);
    if (deck.source && deck.source.playbackRate && state.audioCtx) {
      if (typeof deck.source.playbackRate.cancelScheduledValues === "function") {
        deck.source.playbackRate.cancelScheduledValues(state.audioCtx.currentTime);
      }
      if (typeof deck.source.playbackRate.setTargetAtTime === "function") {
        deck.source.playbackRate.setTargetAtTime(clamped, state.audioCtx.currentTime, 0.02);
      } else {
        deck.source.playbackRate.value = clamped;
      }
    }
    renderDeckMetadata(deck);
    updateCrossfadeLabel();
    const other = state.decks[otherDeckId(deck.id)];
    if (propagate && other && other.synced && other.buffer && deck.bpm && other.bpm && !state.mixing) {
      const targetBpm = getDeckEffectiveBpm(deck) * deck.pitchRate;
      const follow = BeatSync.computeSyncPitch(getDeckEffectiveBpm(other), targetBpm);
      if (follow.inRange) {
        setDeckPitch(other, follow.rate, true, false);
      } else {
        setDeckPitch(other, follow.rate, true, false);
        other.synced = true;
        updateDeckSyncUi(other);
      }
      return;
    }
    updateDeckSyncUi(other);
  }

  function toggleDeckPlayPause(deckId) {
    const deck = state.decks[deckId];
    if (!deck.buffer) return;
    const ctx = ensureAudioContext();
    if (isDeckAudible(deck)) {
      deck.playheadOffset = getDeckElapsed(deck);
      deck.pitchRamp = null;
      stopDeckNodes(deck);
      setDeckStatus(deck, "PAUSED");
      abortActiveMixForStoppedDeck(deckId);
      renderDeckMetadata(deck);
      scheduleFrame();
      return;
    }
    const other = state.decks[otherDeckId(deckId)];
    const otherPlaying = isDeckAudible(other);
    if (deck.synced && otherPlaying && deck.bpm && other.bpm) {
      const targetBpm = getDeckEffectiveBpm(other) * getDeckCurrentPitchRate(other);
      const sync = BeatSync.computeSyncPitch(getDeckEffectiveBpm(deck), targetBpm);
      if (sync.inRange) {
        deck.pitchRate = sync.rate;
      }
      const aligned = BeatSync.computePhaseAlignedStart(other, deck, getDeckElapsed(other));
      deck.playheadOffset = aligned.startOffset;
      deck.vinylAngle = (deck.playheadOffset / VINYL_SEC_PER_TURN) * Math.PI * 2;
      deck.waveDirty = true;
    }
    const faderGains = Timeline
      ? Timeline.computeCrossfaderGains(state.crossfader)
      : { gainA: Math.cos(state.crossfader * (Math.PI / 2)), gainB: Math.sin(state.crossfader * (Math.PI / 2)) };
    const gain = otherPlaying ? (deckId === "A" ? faderGains.gainA : faderGains.gainB) : 1.0;
    const src = createPlaybackNodes(deck, gain, LOW_PASS_OPEN_HZ);
    deck.startCtxTime = ctx.currentTime;
    src.start(deck.startCtxTime, deck.playheadOffset);
    if (!otherPlaying) {
      state.activeDeck = deckId;
      setCrossfaderUi(deckId === "A" ? 0 : 1);
      setDeckStatus(deck, "PLAYING");
      dom.mixStatusLabel.textContent = `ON AIR: DECK ${deckId}`;
    } else {
      state.manualBlend = true;
      setDeckStatus(deck, "MIXING_IN");
    }
    renderDeckMetadata(deck);
    scheduleFrame();
  }

  function triggerDeckCue(deckId) {
    const deck = state.decks[deckId];
    if (!deck.buffer) return;
    if (isDeckAudible(deck)) {
      deck.pitchRamp = null;
      stopDeckNodes(deck);
      deck.playheadOffset = deck.cuePoint;
      deck.vinylAngle = (deck.cuePoint / VINYL_SEC_PER_TURN) * Math.PI * 2;
      deck.waveDirty = true;
      setDeckStatus(deck, "PAUSED");
      abortActiveMixForStoppedDeck(deckId);
      renderDeckMetadata(deck);
      scheduleFrame();
      return;
    }
    if (Math.abs(deck.playheadOffset - deck.cuePoint) > 0.2) {
      deck.cuePoint = deck.playheadOffset;
      deck.waveDirty = true;
      dom.notice.textContent = `Deck ${deckId} CUE set at ${formatTime(deck.cuePoint)}.`;
    } else {
      deck.playheadOffset = deck.cuePoint;
      deck.vinylAngle = (deck.cuePoint / VINYL_SEC_PER_TURN) * Math.PI * 2;
      deck.waveDirty = true;
    }
    renderDeckMetadata(deck);
    scheduleFrame();
  }

  function releaseDeckLoop(deck) {
    if (isDeckAudible(deck) && state.audioCtx && deck.loopBeats > 0) {
      deck.playheadOffset = getDeckElapsed(deck);
      deck.startCtxTime = state.audioCtx.currentTime;
    }
    deck.loopBeats = 0;
    deck.loopStart = 0;
    deck.loopEnd = 0;
    deck.autoHoldLoop = false;
    deck.autoHoldSince = 0;
    if (deck.source) deck.source.loop = false;
    deck.waveDirty = true;
  }

  function engageAutoHoldLoop(deck, elapsed) {
    const win = BeatSync.computeHoldLoopWindow(deck, elapsed, deck.buffer);
    if (!win) return false;
    if (isDeckAudible(deck) && state.audioCtx) {
      deck.playheadOffset = elapsed;
      deck.startCtxTime = state.audioCtx.currentTime;
    }
    deck.loopBeats = win.beats;
    deck.loopStart = win.start;
    deck.loopEnd = win.end;
    deck.autoHoldLoop = true;
    deck.autoHoldSince = state.audioCtx ? state.audioCtx.currentTime : 0;
    if (deck.source) {
      deck.source.loop = true;
      deck.source.loopStart = win.start;
      deck.source.loopEnd = win.end;
    }
    deck.waveDirty = true;
    renderDeckMetadata(deck);
    return true;
  }

  function alignDeckPhaseTo(deck, other) {
    if (!deck.buffer || !other.buffer) return;
    const elapsedOther = getDeckElapsed(other);
    if (isDeckAudible(deck) && state.audioCtx) {
      const elapsedDeck = getDeckElapsed(deck);
      const nudge = BeatSync.computeLivePhaseNudge(other, deck, elapsedOther, elapsedDeck);
      if (Math.abs(nudge.deltaSec) > 0.015) {
        const targetOffset = Math.max(0, Math.min(deck.duration - 0.05, elapsedDeck + nudge.deltaSec));
        const prevGain = deck.currentGain || 1.0;
        const prevHp = deck.bassCut ? BASS_CUT_HZ : LOW_PASS_OPEN_HZ;
        stopDeckNodes(deck);
        deck.playheadOffset = targetOffset;
        deck.vinylAngle = (targetOffset / VINYL_SEC_PER_TURN) * Math.PI * 2;
        const src = createPlaybackNodes(deck, prevGain, prevHp);
        deck.startCtxTime = state.audioCtx.currentTime;
        src.start(deck.startCtxTime, targetOffset);
        deck.waveDirty = true;
      }
      return;
    }
    const aligned = BeatSync.computePhaseAlignedStart(other, deck, elapsedOther);
    deck.playheadOffset = aligned.startOffset;
    deck.vinylAngle = (deck.playheadOffset / VINYL_SEC_PER_TURN) * Math.PI * 2;
    deck.waveDirty = true;
  }

  function toggleDeckSync(deckId) {
    const deck = state.decks[deckId];
    const other = state.decks[otherDeckId(deckId)];
    if (!deck.buffer || !deck.bpm || !other.bpm) return;
    const currentSyncState = BeatSync.evaluateSyncState(
      deck,
      other,
      getDeckElapsed(deck),
      getDeckElapsed(other),
      {
        bothAudible: isDeckAudible(deck) && isDeckAudible(other),
        mixing: state.mixing,
      }
    );
    if (deck.synced && currentSyncState === "LOCKED") {
      deck.synced = false;
      renderDeckMetadata(deck);
      scheduleFrame();
      return;
    }
    const targetBpm = getDeckEffectiveBpm(other) * other.pitchRate;
    const sync = BeatSync.computeSyncPitch(getDeckEffectiveBpm(deck), targetBpm);
    setDeckPitch(deck, sync.requestedRate, sync.inRange);
    if (sync.inRange) {
      alignDeckPhaseTo(deck, other);
      renderDeckMetadata(deck);
      scheduleFrame();
    } else if (dom.notice) {
      const pct = Math.round((sync.rate - 1) * 100);
      dom.notice.textContent = `Deck ${deckId} BPM is outside ±8% SYNC range (clamped to ${pct > 0 ? "+" : ""}${pct}%).`;
    }
  }

  function toggleDeckLoop(deckId, beats) {
    const deck = state.decks[deckId];
    if (!deck.buffer || !deck.duration) return;
    if (deck.loopBeats === beats && !deck.autoHoldLoop) {
      releaseDeckLoop(deck);
      renderDeckMetadata(deck);
      scheduleFrame();
      return;
    }
    const start = getDeckElapsed(deck);
    if (isDeckAudible(deck) && state.audioCtx) {
      deck.playheadOffset = start;
      deck.startCtxTime = state.audioCtx.currentTime;
    }
    const bpm = getDeckEffectiveBpm(deck);
    const loopDur = (60 / bpm) * beats;
    const end = Math.min(deck.duration - 0.05, start + loopDur);
    if (end - start < 0.2) return;
    deck.loopBeats = beats;
    deck.loopStart = start;
    deck.loopEnd = end;
    deck.autoHoldLoop = false;
    deck.autoHoldSince = 0;
    if (deck.source) {
      deck.source.loop = true;
      deck.source.loopStart = start;
      deck.source.loopEnd = end;
    }
    deck.waveDirty = true;
    renderDeckMetadata(deck);
    scheduleFrame();
  }

  function setupDeckControls(deckId) {
    const d = dom.decks[deckId];
    if (d.play) d.play.addEventListener("click", () => toggleDeckPlayPause(deckId));
    if (d.cue) d.cue.addEventListener("click", () => triggerDeckCue(deckId));
    if (d.sync) d.sync.addEventListener("click", () => toggleDeckSync(deckId));
    if (d.filter) {
      d.filter.addEventListener("input", () => {
        const deck = state.decks[deckId];
        deck.filterAmount = Number(d.filter.value);
        applyDeckFilterNode(deck);
        renderDeckMetadata(deck);
      });
      d.filter.addEventListener("dblclick", () => {
        const deck = state.decks[deckId];
        deck.filterAmount = 0;
        applyDeckFilterNode(deck);
        renderDeckMetadata(deck);
      });
    }
    if (d.pitch) {
      d.pitch.addEventListener("input", () => {
        const deck = state.decks[deckId];
        setDeckPitch(deck, 1 + Number(d.pitch.value) / 100, false);
      });
      d.pitch.addEventListener("dblclick", () => {
        setDeckPitch(state.decks[deckId], 1.0, false);
      });
    }
    for (const btn of document.querySelectorAll(`.loop-btn[data-deck="${deckId}"]`)) {
      btn.addEventListener("click", () => toggleDeckLoop(deckId, Number(btn.dataset.loop)));
    }
  }

  setupVinylScratch("A");
  setupVinylScratch("B");
  setupWaveformSeek("A");
  setupWaveformSeek("B");
  setupDeckControls("A");
  setupDeckControls("B");

  async function loadLyricProviders() {
    const selects = [dom.lyricProvider, dom.vibeProvider].filter(
      el => el && typeof el.querySelectorAll === "function"
    );
    if (!selects.length) return;
    try {
      const resp = await fetch("/dj/lyric-providers");
      if (!resp.ok) return;
      const data = await resp.json();
      const p = data.providers || {};
      const labels = {
        offline: "Offline",
        gemini: p.gemini ? "Gemini ✓" : "Gemini (no key)",
        openai: p.openai ? "OpenAI ✓" : "OpenAI (no key)",
      };
      for (const select of selects) {
        for (const opt of select.querySelectorAll("option")) {
          if (labels[opt.value]) opt.textContent = labels[opt.value];
          if (opt.value === "gemini") opt.disabled = !p.gemini;
          if (opt.value === "openai") opt.disabled = !p.openai;
        }
        if ((select.value === "gemini" && !p.gemini) || (select.value === "openai" && !p.openai)) {
          select.value = "offline";
        }
      }
      if (dom.apiSetupHint) {
        dom.apiSetupHint.hidden = Boolean(p.gemini && p.openai);
      }
    } catch {
    }
  }

  loadPresets();
  loadLyricProviders();
  pollAceStatus();
  if (dom.btnDismissOverlay) {
    dom.btnDismissOverlay.addEventListener("click", () => {
      state.overlayDismissed = true;
      updateGuide();
    });
  }

  dom.recheck.addEventListener("click", pollAceStatus);
  setInterval(pollAceStatus, 4000);
  setInterval(updateElapsed, 1000);
  setInterval(schedulerTick, 250);
  const resumeAudioOnGesture = () => {
    if (state.audioCtx && state.audioCtx.state !== "running") {
      unlockAudioContext(state.audioCtx);
    }
  };
  window.addEventListener("touchstart", resumeAudioOnGesture, { capture: true, passive: true });
  const wakeVisualLoop = () => {
    state.decks.A.waveDirty = true;
    state.decks.B.waveDirty = true;
    scheduleFrame();
  };
  window.addEventListener("focus", wakeVisualLoop);
  if (typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) wakeVisualLoop();
    });
  }
  window.addEventListener("pointerdown", resumeAudioOnGesture, { capture: true, passive: true });
  window.addEventListener("click", resumeAudioOnGesture, { capture: true, passive: true });
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") resumeAudioOnGesture();
    });
  }
  window.addEventListener("resize", () => {
    state.decks.A.waveDirty = true;
    state.decks.B.waveDirty = true;
    scheduleFrame();
  });
  window.addEventListener("pagehide", () => {
    if (state.generation.sessionId) sendStopSession(state.generation.sessionId, { keepalive: true });
  });
  scheduleFrame();
})();
