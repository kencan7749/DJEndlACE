(() => {
  "use strict";

  const NOTE_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

  // Krumhansl-Schmuckler key profiles (major & minor)
  const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  const CAMELOT_MAJOR = ["8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B"];
  const CAMELOT_MINOR = ["5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A"];

  const TARGET_LUFS = -14.0;
  const MIN_TRIM_DB = -9.0;
  const MAX_TRIM_DB = 6.0;
  const VOCAL_CLASH_DUCK_DB = -7.5;

  function dbToGain(db) {
    return Math.pow(10, db / 20);
  }

  function analyzeTrackLoudness(audioBuffer, targetLufs = TARGET_LUFS) {
    if (!audioBuffer || typeof audioBuffer.getChannelData !== "function") {
      return { lufsApprox: targetLufs, peakDbfs: -1.0, trimDb: 0.0, trimGain: 1.0 };
    }
    const sampleRate = audioBuffer.sampleRate || 48000;
    const length = audioBuffer.length || 0;
    if (length < sampleRate) {
      return { lufsApprox: targetLufs, peakDbfs: -1.0, trimDb: 0.0, trimGain: 1.0 };
    }
    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : null;
    const start = Math.floor(length * 0.15);
    const end = Math.floor(length * 0.85);
    const stride = Math.max(1, Math.floor(sampleRate / 12000));

    // Simple 60Hz high-pass (K-weight approximation)
    const rc = 1 / (2 * Math.PI * 60);
    const dt = stride / sampleRate;
    const alpha = rc / (rc + dt);
    let prevX = 0;
    let prevY = 0;
    let sumSq = 0;
    let peak = 0;
    let count = 0;

    for (let i = start; i < end; i += stride) {
      const s = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
      const absS = Math.abs(s);
      if (absS > peak) peak = absS;
      const y = alpha * (prevY + s - prevX);
      prevX = s;
      prevY = y;
      sumSq += y * y;
      count++;
    }

    if (count === 0 || peak < 1e-4 || sumSq < 1e-9) {
      return { lufsApprox: targetLufs, peakDbfs: -60.0, trimDb: 0.0, trimGain: 1.0 };
    }

    const meanSq = sumSq / count;
    const lufsApprox = -0.691 + 10 * Math.log10(Math.max(meanSq, 1e-12));
    const peakDbfs = 20 * Math.log10(Math.max(peak, 1e-6));
    let trimDb = Math.max(MIN_TRIM_DB, Math.min(MAX_TRIM_DB, targetLufs - lufsApprox));
    const maxSafeDb = 20 * Math.log10(0.96 / Math.max(peak, 1e-6));
    if (trimDb > maxSafeDb) trimDb = Math.max(MIN_TRIM_DB, maxSafeDb);
    const trimGain = dbToGain(trimDb);
    return {
      lufsApprox: Math.round(lufsApprox * 10) / 10,
      peakDbfs: Math.round(peakDbfs * 10) / 10,
      trimDb: Math.round(trimDb * 10) / 10,
      trimGain: Math.round(trimGain * 1000) / 1000,
    };
  }

  function detectVocalClash(outDeck, inDeck, elapsedOut = 0, inStartOffset = 0, fadeSec = 10) {
    const scoreWindow = (deck, startSec) => {
      if (!deck) return 0;
      if (deck.hasVocals) return 0.75;
      if (!Array.isArray(deck.barVocalScores) || !deck.barVocalScores.length) return 0;
      const bpm = deck.analyzedBpm || deck.bpm || 120;
      const barSec = (4 * 60) / bpm;
      const b0 = Math.max(0, Math.floor(startSec / barSec));
      const b1 = Math.min(deck.barVocalScores.length, Math.ceil((startSec + fadeSec) / barSec));
      if (b1 <= b0) return 0;
      let sum = 0;
      for (let i = b0; i < b1; i++) sum += deck.barVocalScores[i];
      return sum / (b1 - b0);
    };
    const outScore = scoreWindow(outDeck, elapsedOut);
    const inScore = scoreWindow(inDeck, inStartOffset);
    const clash = outScore >= 0.45 && inScore >= 0.45;
    return {
      clash,
      outVocalScore: Math.round(outScore * 100) / 100,
      inVocalScore: Math.round(inScore * 100) / 100,
      duckDb: clash ? VOCAL_CLASH_DUCK_DB : 0.0,
    };
  }

  function parseCamelot(code) {
    if (typeof code !== "string") return null;
    const m = code.trim().toUpperCase().match(/^(\d{1,2})([AB])$/);
    if (!m) return null;
    const num = Number(m[1]);
    if (num < 1 || num > 12) return null;
    return { num, mode: m[2] };
  }

  function evaluateHarmonicMatch(camelotA, camelotB) {
    const a = parseCamelot(camelotA);
    const b = parseCamelot(camelotB);
    if (!a || !b) {
      return { status: "NONE", label: "", detail: "" };
    }
    const diffForward = (b.num - a.num + 12) % 12;
    const dist = Math.min(diffForward, 12 - diffForward);
    if (a.mode === b.mode && dist === 0) {
      return { status: "HARMONIC", label: "HARMONIC · SAME", detail: `${camelotA} = ${camelotB}` };
    }
    if (a.mode === b.mode && dist === 1) {
      return { status: "HARMONIC", label: "HARMONIC · ±1", detail: `${camelotA} → ${camelotB}` };
    }
    if (a.mode !== b.mode && dist === 0) {
      return { status: "HARMONIC", label: "HARMONIC · REL", detail: `${camelotA} ↔ ${camelotB}` };
    }
    if (a.mode === b.mode && (diffForward === 2 || diffForward === 7)) {
      return { status: "BOOST", label: "ENERGY BOOST", detail: `${camelotA} → ${camelotB}` };
    }
    return { status: "CLASH", label: "KEY CLASH", detail: `${camelotA} / ${camelotB}` };
  }

  function pearsonCorrelation(a, b) {
    let meanA = 0;
    let meanB = 0;
    for (let i = 0; i < 12; i++) {
      meanA += a[i];
      meanB += b[i];
    }
    meanA /= 12;
    meanB /= 12;
    let num = 0;
    let denA = 0;
    let denB = 0;
    for (let i = 0; i < 12; i++) {
      const da = a[i] - meanA;
      const db = b[i] - meanB;
      num += da * db;
      denA += da * da;
      denB += db * db;
    }
    const denom = Math.sqrt(denA * denB);
    return denom > 1e-9 ? num / denom : 0;
  }

  function goertzelPower(samples, offset, count, targetHz, sampleRate) {
    const omega = (2 * Math.PI * targetHz) / sampleRate;
    const coeff = 2 * Math.cos(omega);
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < count; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / count);
      const s0 = samples[offset + i] * w + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    return Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
  }

  function analyzeTrackKey(audioBuffer) {
    if (!audioBuffer || typeof audioBuffer.getChannelData !== "function") {
      return null;
    }
    const sampleRate = audioBuffer.sampleRate || 48000;
    const length = audioBuffer.length || 0;
    if (length < sampleRate * 2) return null;

    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : null;

    // Downsample by stride to ~8kHz effective rate for fast Goertzel chroma across C2..B5
    const stride = Math.max(1, Math.floor(sampleRate / 8000));
    const effRate = sampleRate / stride;
    const winSamples = 1024;
    const numWindows = 14;
    const startSample = Math.floor(length * 0.15);
    const endSample = Math.floor(length * 0.85) - winSamples * stride;
    if (endSample <= startSample) return null;

    const chroma = new Float64Array(12);
    const buf = new Float32Array(winSamples);
    let totalEnergy = 0;

    for (let w = 0; w < numWindows; w++) {
      const base = startSample + Math.floor(((endSample - startSample) * w) / Math.max(1, numWindows - 1));
      let winSum = 0;
      for (let i = 0; i < winSamples; i++) {
        const idx = base + i * stride;
        const s = ch1 ? 0.5 * (ch0[idx] + ch1[idx]) : ch0[idx];
        buf[i] = s;
        winSum += s * s;
      }
      if (winSum / winSamples < 1e-7) continue;
      totalEnergy += winSum;

      for (let pc = 0; pc < 12; pc++) {
        for (let oct = 2; oct <= 5; oct++) {
          const midi = (oct + 1) * 12 + pc;
          const hz = 440 * Math.pow(2, (midi - 69) / 12);
          if (hz >= effRate * 0.45) continue;
          chroma[pc] += Math.sqrt(goertzelPower(buf, 0, winSamples, hz, effRate));
        }
      }
    }

    if (totalEnergy < 1e-5) return null;

    let chromaSum = 0;
    for (let i = 0; i < 12; i++) chromaSum += chroma[i];
    if (chromaSum < 1e-6) return null;

    let bestScore = -2;
    let secondScore = -2;
    let bestKey = "A minor";
    let bestCamelot = "8A";

    for (let root = 0; root < 12; root++) {
      const rotated = new Float64Array(12);
      for (let i = 0; i < 12; i++) {
        rotated[i] = chroma[(root + i) % 12];
      }
      const majScore = pearsonCorrelation(rotated, MAJOR_PROFILE);
      if (majScore > bestScore) {
        secondScore = bestScore;
        bestScore = majScore;
        bestKey = `${NOTE_NAMES[root]} major`;
        bestCamelot = CAMELOT_MAJOR[root];
      } else if (majScore > secondScore) {
        secondScore = majScore;
      }

      const minScore = pearsonCorrelation(rotated, MINOR_PROFILE);
      if (minScore > bestScore) {
        secondScore = bestScore;
        bestScore = minScore;
        bestKey = `${NOTE_NAMES[root]} minor`;
        bestCamelot = CAMELOT_MINOR[root];
      } else if (minScore > secondScore) {
        secondScore = minScore;
      }
    }

    const margin = Math.max(0, bestScore - secondScore);
    const confidence = Math.max(0, Math.min(1, bestScore * 0.7 + margin * 2.0));
    if (bestScore < 0.35) return null;

    return {
      keyscale: bestKey,
      camelot: bestCamelot,
      confidence: Math.round(confidence * 100) / 100,
    };
  }

  function analyzeTrackStructure(audioBuffer, grid = null) {
    if (!audioBuffer || typeof audioBuffer.getChannelData !== "function") {
      return { mixInSec: 0, mixOutSec: null, sections: [] };
    }
    const sampleRate = audioBuffer.sampleRate || 48000;
    const length = audioBuffer.length || 0;
    const duration = audioBuffer.duration || length / sampleRate;
    if (duration < 16) {
      return { mixInSec: 0, mixOutSec: null, sections: [] };
    }

    const bpm = (grid && grid.bpm) || 120;
    const barOffset = (grid && (grid.barOffset ?? grid.beatOffset)) || 0;
    const barSec = (4 * 60) / bpm;
    const numBars = Math.floor((duration - barOffset) / barSec);
    if (numBars < 8) {
      return { mixInSec: 0, mixOutSec: null, sections: [] };
    }

    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : null;

    // 1-pole low-pass at 180 Hz to separate low kick/bass from mid/vocal energy
    const rc = 1 / (2 * Math.PI * 180);
    const dt = 1 / sampleRate;
    const alpha = dt / (rc + dt);

    const barRms = new Float32Array(numBars);
    const barLow = new Float32Array(numBars);
    const barMid = new Float32Array(numBars);

    let maxRms = 0;
    const stride = Math.max(1, Math.floor(sampleRate / 12000));

    for (let b = 0; b < numBars; b++) {
      const s0 = Math.max(0, Math.floor((barOffset + b * barSec) * sampleRate));
      const s1 = Math.min(length, Math.floor((barOffset + (b + 1) * barSec) * sampleRate));
      if (s1 <= s0) continue;
      let lp = 0;
      let totalSq = 0;
      let lowSq = 0;
      let midSq = 0;
      let count = 0;
      for (let i = s0; i < s1; i += stride) {
        const s = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
        lp += alpha * stride * (s - lp);
        const hi = s - lp;
        totalSq += s * s;
        lowSq += lp * lp;
        midSq += hi * hi;
        count++;
      }
      if (count > 0) {
        barRms[b] = Math.sqrt(totalSq / count);
        barLow[b] = Math.sqrt(lowSq / count);
        barMid[b] = Math.sqrt(midSq / count);
        if (barRms[b] > maxRms) maxRms = barRms[b];
      }
    }

    if (maxRms < 1e-4) {
      return { mixInSec: 0, mixOutSec: null, sections: [] };
    }

    // Median energy as reference for main body
    const sorted = Array.from(barRms).sort((a, b) => a - b);
    const medianRms = sorted[Math.floor(sorted.length * 0.5)] || maxRms;
    const peakMid = Math.max(...barMid, 1e-6);

    // 1. Mix-In point: first bar with real rhythmic presence (skip leading silence/ambient pad)
    const maxIntroBars = Math.min(8, Math.floor(numBars * 0.2));
    let mixInBar = 0;
    for (let b = 0; b <= maxIntroBars; b++) {
      if (barRms[b] >= medianRms * 0.25) {
        mixInBar = b;
        break;
      }
    }
    const mixInSec = mixInBar > 0 ? Math.max(0, barOffset + mixInBar * barSec) : 0;

    // 2. Mix-Out point: scan final 45% of track for best 4/8/16-bar boundary where energy/vocals drop
    const minOutBar = Math.max(mixInBar + 4, Math.floor(numBars * 0.58));
    const maxOutBar = Math.max(minOutBar, numBars - 3);
    let bestOutBar = null;
    let bestOutScore = -Infinity;

    for (let b = minOutBar; b <= maxOutBar; b++) {
      // Strongly prefer 16-bar and 8-bar boundaries
      const phraseBonus = b % 16 === 0 ? 0.35 : b % 8 === 0 ? 0.22 : b % 4 === 0 ? 0.1 : 0;
      if (phraseBonus === 0) continue;

      // Average energy of the 4 bars AFTER boundary vs 4 bars BEFORE boundary
      const look = Math.min(4, numBars - b);
      let afterRms = 0;
      let afterMid = 0;
      for (let k = 0; k < look; k++) {
        afterRms += barRms[b + k];
        afterMid += barMid[b + k];
      }
      afterRms /= Math.max(1, look);
      afterMid /= Math.max(1, look);

      let beforeRms = 0;
      const prevLook = Math.min(4, b);
      for (let k = 1; k <= prevLook; k++) {
        beforeRms += barRms[b - k];
      }
      beforeRms /= Math.max(1, prevLook);

      const dropScore = Math.max(0, (beforeRms - afterRms) / maxRms);
      const lowVocalScore = 1 - afterMid / peakMid;
      // Favor boundaries in the 70-88% zone (natural outro area)
      const posFrac = b / numBars;
      const posScore = 1 - Math.abs(posFrac - 0.80) * 2.2;

      const score = phraseBonus + dropScore * 0.9 + lowVocalScore * 0.45 + posScore * 0.35;
      if (score > bestOutScore) {
        bestOutScore = score;
        bestOutBar = b;
      }
    }

    const mixOutSec =
      bestOutBar !== null ? Math.min(duration - barSec * 2, barOffset + bestOutBar * barSec) : null;

    // Coarse section labels for visualization
    const sections = [];
    if (mixInSec > 0.5) {
      sections.push({ type: "intro", start: 0, end: mixInSec });
    }
    if (mixOutSec && mixOutSec > mixInSec + barSec * 2) {
      sections.push({ type: "main", start: mixInSec, end: mixOutSec });
      sections.push({ type: "outro", start: mixOutSec, end: duration });
    } else {
      sections.push({ type: "main", start: mixInSec, end: duration });
    }

    const barVocalScores = Array.from({ length: numBars }, (_, b) => {
      const rms = barRms[b];
      if (rms < medianRms * 0.15) return 0;
      return Math.max(0, Math.min(1, barMid[b] / Math.max(rms, 1e-6)));
    });

    return {
      mixInSec,
      mixOutSec,
      sections,
      barCount: numBars,
      barVocalScores,
    };
  }

  const api = {
    TARGET_LUFS,
    VOCAL_CLASH_DUCK_DB,
    dbToGain,
    analyzeTrackLoudness,
    detectVocalClash,
    parseCamelot,
    evaluateHarmonicMatch,
    analyzeTrackKey,
    analyzeTrackStructure,
  };

  globalThis.DJTrackAnalysis = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();
