(() => {
  "use strict";

  const WORKLET_URL = "/static/audio/scratch-worklet.js";
  const DEFAULT_HALF_WINDOW_SEC = 5.0;
  const MAX_SCRATCH_RATE = 4.5;
  const loadedContexts = new WeakMap();

  function preloadWorklet(ctx) {
    if (!ctx || !ctx.audioWorklet || typeof ctx.audioWorklet.addModule !== "function") {
      return null;
    }
    if (loadedContexts.has(ctx)) return loadedContexts.get(ctx);
    const entry = { ready: false, promise: null };
    entry.promise = ctx.audioWorklet
      .addModule(WORKLET_URL)
      .then(() => {
        entry.ready = true;
        return true;
      })
      .catch(() => {
        entry.ready = false;
        return false;
      });
    loadedContexts.set(ctx, entry);
    return entry;
  }

  function isWorkletReady(ctx) {
    const entry = ctx ? loadedContexts.get(ctx) : null;
    return Boolean(entry && entry.ready && typeof AudioWorkletNode === "function");
  }

  function estimateAngularVelocity(deltaAngle, dtSec, secPerTurn = 1.8) {
    if (!Number.isFinite(deltaAngle) || !Number.isFinite(dtSec) || dtSec <= 0) return 0;
    const safeDt = Math.max(0.002, Math.min(0.12, dtSec));
    const deltaTrackSec = (deltaAngle / (Math.PI * 2)) * secPerTurn;
    const rawRate = deltaTrackSec / safeDt;
    return Math.max(-MAX_SCRATCH_RATE, Math.min(MAX_SCRATCH_RATE, rawRate));
  }

  function extractScratchWindow(audioBuffer, centerSec, halfWindowSec = DEFAULT_HALF_WINDOW_SEC) {
    const sampleRate = audioBuffer.sampleRate || 48000;
    const totalLen = audioBuffer.length || 0;
    const centerSample = Math.max(0, Math.min(totalLen - 1, Math.floor(centerSec * sampleRate)));
    const halfSamples = Math.floor(halfWindowSec * sampleRate);
    const startSample = Math.max(0, centerSample - halfSamples);
    const endSample = Math.min(totalLen, centerSample + halfSamples);
    const length = Math.max(4, endSample - startSample);

    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0;
    const left = new Float32Array(length);
    const right = new Float32Array(length);
    left.set(ch0.subarray(startSample, startSample + length));
    right.set(ch1.subarray(startSample, startSample + length));

    return {
      left,
      right,
      sampleRate,
      windowStartSample: startSample,
      windowEndSample: startSample + length,
      centerLocalSample: centerSample - startSample,
      length,
    };
  }

  function startSession(ctx, deck, destination, options = {}) {
    if (!ctx || !deck || !deck.buffer || !destination || !isWorkletReady(ctx)) {
      return null;
    }
    const halfWindowSec = options.halfWindowSec ?? DEFAULT_HALF_WINDOW_SEC;
    const hpHz = options.hpHz ?? 20;
    const gainLevel = Math.max(0.45, options.gain ?? 0.9);

    let win = extractScratchWindow(deck.buffer, deck.playheadOffset, halfWindowSec);
    let node;
    try {
      node = new AudioWorkletNode(ctx, "scratch-platter", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
    } catch {
      return null;
    }

    const hpFilter = ctx.createBiquadFilter();
    hpFilter.type = "highpass";
    hpFilter.Q.value = 0.707;
    hpFilter.frequency.value = hpHz;

    const gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(gainLevel, ctx.currentTime);

    node.connect(hpFilter);
    hpFilter.connect(gainNode);
    gainNode.connect(destination);

    node.port.postMessage(
      {
        type: "load",
        left: win.left,
        right: win.right,
        startSample: win.centerLocalSample,
        keepVelocity: false,
      },
      [win.left.buffer, win.right.buffer]
    );

    let stopped = false;

    return {
      updateMotion(playheadSec, deltaAngle, dtSec, secPerTurn = 1.8) {
        if (stopped || !deck.buffer) return;
        const absSample = Math.max(
          0,
          Math.min(deck.buffer.length - 1, Math.floor(playheadSec * win.sampleRate))
        );
        const velocity = estimateAngularVelocity(deltaAngle, dtSec, secPerTurn);
        const margin = Math.floor(win.sampleRate * 0.75);
        const nearStart = absSample < win.windowStartSample + margin && win.windowStartSample > 0;
        const nearEnd =
          absSample > win.windowEndSample - margin && win.windowEndSample < deck.buffer.length;

        if (nearStart || nearEnd) {
          win = extractScratchWindow(deck.buffer, playheadSec, halfWindowSec);
          node.port.postMessage(
            {
              type: "load",
              left: win.left,
              right: win.right,
              startSample: win.centerLocalSample,
              keepVelocity: true,
            },
            [win.left.buffer, win.right.buffer]
          );
        }
        node.port.postMessage({
          type: "input",
          velocity,
          targetSample: absSample - win.windowStartSample,
          dtSec,
        });
      },
      stop() {
        if (stopped) return;
        stopped = true;
        try {
          node.port.postMessage({ type: "stop" });
        } catch {}
        try {
          node.disconnect();
        } catch {}
        try {
          hpFilter.disconnect();
        } catch {}
        try {
          gainNode.disconnect();
        } catch {}
      },
    };
  }

  function applyMotorSpinUp(source, targetRate, ctx, spinUpSec = 0.07) {
    if (!source || !source.playbackRate || !ctx) return;
    const rate = Math.max(0.5, targetRate || 1.0);
    const startRate = Math.max(0.2, rate * 0.25);
    const now = ctx.currentTime;
    if (
      typeof source.playbackRate.setValueAtTime === "function" &&
      typeof source.playbackRate.linearRampToValueAtTime === "function"
    ) {
      source.playbackRate.setValueAtTime(startRate, now);
      source.playbackRate.linearRampToValueAtTime(rate, now + spinUpSec);
    } else {
      source.playbackRate.value = rate;
    }
  }

  const api = {
    WORKLET_URL,
    MAX_SCRATCH_RATE,
    preloadWorklet,
    isWorkletReady,
    estimateAngularVelocity,
    extractScratchWindow,
    startSession,
    applyMotorSpinUp,
  };

  globalThis.DJScratchEngine = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();
