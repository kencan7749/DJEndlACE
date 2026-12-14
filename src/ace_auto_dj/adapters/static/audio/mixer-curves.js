(() => {
  "use strict";

  const LOW_PASS_OPEN_HZ = 20;
  const BASS_CUT_HZ = 280;

  function buildEqualPowerCurves(samples) {
    const outCurve = new Float32Array(samples);
    const inCurve = new Float32Array(samples);
    for (let i = 0; i < samples; i++) {
      const t = i / (samples - 1);
      const angle = t * (Math.PI / 2);
      outCurve[i] = Math.cos(angle);
      inCurve[i] = Math.sin(angle);
    }
    return { outCurve, inCurve };
  }

  function computeBassSwapPair(p) {
    const clamped = Math.max(0, Math.min(1, p));
    const swapStart = 0.42;
    const swapEnd = 0.58;
    if (clamped <= swapStart) return [LOW_PASS_OPEN_HZ, BASS_CUT_HZ];
    if (clamped >= swapEnd) return [BASS_CUT_HZ, LOW_PASS_OPEN_HZ];
    const t = (clamped - swapStart) / (swapEnd - swapStart);
    const smooth = t * t * (3 - 2 * t);
    return [
      LOW_PASS_OPEN_HZ * Math.pow(BASS_CUT_HZ / LOW_PASS_OPEN_HZ, smooth),
      BASS_CUT_HZ * Math.pow(LOW_PASS_OPEN_HZ / BASS_CUT_HZ, smooth),
    ];
  }

  function buildBassSwapCurves(samples) {
    const outHz = new Float32Array(samples);
    const inHz = new Float32Array(samples);
    for (let i = 0; i < samples; i++) {
      const [o, n] = computeBassSwapPair(i / (samples - 1));
      outHz[i] = o;
      inHz[i] = n;
    }
    return { outHz, inHz };
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  const api = {
    LOW_PASS_OPEN_HZ,
    BASS_CUT_HZ,
    buildEqualPowerCurves,
    computeBassSwapPair,
    buildBassSwapCurves,
    formatTime,
  };

  globalThis.DJMixerCurves = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();
