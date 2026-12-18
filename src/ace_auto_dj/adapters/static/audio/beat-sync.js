(() => {
  "use strict";

  const MIN_BPM = 70;
  const MAX_BPM = 175;
  const SYNC_MIN_RATE = 0.92;
  const SYNC_MAX_RATE = 1.08;
  const SYNC_EPSILON = 0.0025;

  function positiveMod(value, mod) {
    if (!mod) return 0;
    return ((value % mod) + mod) % mod;
  }

  function computeRealRemaining(duration, elapsed, pitchRate = 1.0) {
    const rate = Math.max(0.5, Number(pitchRate) || 1.0);
    return Math.max(0, (Math.max(0, duration) - Math.max(0, elapsed)) / rate);
  }

  function computeSyncPitch(sourceBpm, targetEffectiveBpm, minRate = SYNC_MIN_RATE, maxRate = SYNC_MAX_RATE) {
    if (!sourceBpm || !targetEffectiveBpm || sourceBpm <= 0 || targetEffectiveBpm <= 0) {
      return { rate: 1.0, requestedRate: 1.0, inRange: false };
    }
    let ratio = targetEffectiveBpm / sourceBpm;
    if (ratio > 1.5) ratio /= 2;
    if (ratio < 0.67) ratio *= 2;
    const clamped = Math.max(minRate, Math.min(maxRate, ratio));
    const inRange = Math.abs(clamped - ratio) <= SYNC_EPSILON;
    return { rate: clamped, requestedRate: ratio, inRange };
  }

  function extractLowBandFlux(audioBuffer) {
    if (!audioBuffer || typeof audioBuffer.getChannelData !== "function") {
      return null;
    }
    const sampleRate = audioBuffer.sampleRate || 48000;
    const length = audioBuffer.length || 0;
    if (length < sampleRate * 2) return null;

    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : null;
    const hop = 512;
    const numFrames = Math.floor(length / hop);
    if (numFrames < 64) return null;

    const flux = new Float32Array(numFrames);
    const midEnergy = new Float32Array(numFrames);

    // 1-pole low-pass around ~160 Hz to isolate kick/bass transients
    const rc = 1 / (2 * Math.PI * 160);
    const dt = 1 / sampleRate;
    const alpha = dt / (rc + dt);

    let lp = 0;
    let prevEnergy = 0;
    let totalFlux = 0;
    let maxEnergy = 0;

    for (let f = 0; f < numFrames; f++) {
      const start = f * hop;
      let lowSum = 0;
      let hiSum = 0;
      for (let i = 0; i < hop; i++) {
        const s = ch1 ? 0.5 * (ch0[start + i] + ch1[start + i]) : ch0[start + i];
        lp += alpha * (s - lp);
        const hi = s - lp;
        lowSum += lp * lp;
        hiSum += hi * hi;
      }
      const lowRms = Math.sqrt(lowSum / hop);
      const hiRms = Math.sqrt(hiSum / hop);
      midEnergy[f] = hiRms;
      if (lowRms > maxEnergy) maxEnergy = lowRms;
      const diff = lowRms - prevEnergy;
      prevEnergy = lowRms;
      if (diff > 0) {
        flux[f] = diff;
        totalFlux += diff;
      }
    }

    if (maxEnergy < 1e-4 || totalFlux < 1e-4) {
      return null;
    }

    return {
      flux,
      midEnergy,
      frameRate: sampleRate / hop,
      numFrames,
    };
  }

  function scoreTempoAtLag(flux, lagFrames) {
    const n = flux.length;
    const lag = Math.round(lagFrames);
    if (lag <= 2 || lag * 2 >= n) return 0;
    let score = 0;
    let count = 0;
    const limit = n - lag;
    for (let i = 0; i < limit; i++) {
      score += flux[i] * flux[i + lag];
      count++;
    }
    const base = count > 0 ? score / count : 0;
    const lag2 = Math.round(lagFrames * 2);
    if (lag2 < n) {
      let s2 = 0;
      const lim2 = n - lag2;
      for (let i = 0; i < lim2; i++) {
        s2 += flux[i] * flux[i + lag2];
      }
      return base + 0.5 * (s2 / Math.max(1, lim2));
    }
    return base;
  }

  function analyzeTrackGrid(audioBuffer, hintBpm = 0) {
    const fallbackBpm = hintBpm >= MIN_BPM && hintBpm <= MAX_BPM ? Math.round(hintBpm) : 120;
    const features = extractLowBandFlux(audioBuffer);
    if (!features) {
      return { bpm: fallbackBpm, beatOffset: 0, barOffset: 0, confidence: 0 };
    }

    const { flux, frameRate, numFrames } = features;
    const hasHint = hintBpm >= MIN_BPM && hintBpm <= MAX_BPM;
    const searchMin = hasHint ? Math.max(MIN_BPM, hintBpm * 0.88) : 78;
    const searchMax = hasHint ? Math.min(MAX_BPM, hintBpm * 1.12) : 162;

    let bestBpm = fallbackBpm;
    let bestScore = -1;
    let meanScore = 0;
    let steps = 0;

    for (let bpm = searchMin; bpm <= searchMax; bpm += 0.5) {
      const lagFrames = (60 / bpm) * frameRate;
      const raw = scoreTempoAtLag(flux, lagFrames);
      const hintPrior = hasHint ? 1 - 0.08 * Math.abs(bpm - hintBpm) / Math.max(1, hintBpm * 0.12) : 1;
      const weighted = raw * hintPrior;
      meanScore += weighted;
      steps++;
      if (weighted > bestScore) {
        bestScore = weighted;
        bestBpm = bpm;
      }
    }

    const avg = steps > 0 ? meanScore / steps : 0;
    const ratio = avg > 0 ? bestScore / avg : 0;
    const confidence = Math.max(0, Math.min(1, (ratio - 1.05) / 1.5));

    // Fine-tune around bestBpm at 0.1 BPM resolution
    if (confidence > 0.15) {
      let fineBpm = bestBpm;
      let fineScore = bestScore;
      for (let bpm = bestBpm - 0.6; bpm <= bestBpm + 0.6; bpm += 0.1) {
        if (bpm < MIN_BPM || bpm > MAX_BPM) continue;
        const raw = scoreTempoAtLag(flux, (60 / bpm) * frameRate);
        if (raw > fineScore) {
          fineScore = raw;
          fineBpm = bpm;
        }
      }
      bestBpm = Math.round(fineBpm * 10) / 10;
    } else if (hasHint) {
      bestBpm = hintBpm;
    }

    const beatSec = 60 / bestBpm;
    const beatFrames = beatSec * frameRate;
    const phaseBins = 32;
    let bestPhase = 0;
    let bestPhaseScore = -1;

    for (let b = 0; b < phaseBins; b++) {
      const phaseFrames = (b / phaseBins) * beatFrames;
      let phaseSum = 0;
      let hits = 0;
      for (let pos = phaseFrames; pos < numFrames; pos += beatFrames) {
        const idx = Math.round(pos);
        if (idx >= 0 && idx < numFrames) {
          const left = idx > 0 ? flux[idx - 1] * 0.5 : 0;
          const right = idx + 1 < numFrames ? flux[idx + 1] * 0.5 : 0;
          phaseSum += flux[idx] + left + right;
          hits++;
        }
      }
      const norm = hits > 0 ? phaseSum / hits : 0;
      if (norm > bestPhaseScore) {
        bestPhaseScore = norm;
        bestPhase = (b / phaseBins) * beatSec;
      }
    }

    // Pick which of the 4 beats in a bar carries the strongest downbeat energy
    let bestBarIdx = 0;
    let bestBarScore = -1;
    const barFrames = beatFrames * 4;
    for (let beatInBar = 0; beatInBar < 4; beatInBar++) {
      const startFrame = (bestPhase + beatInBar * beatSec) * frameRate;
      let sum = 0;
      let hits = 0;
      for (let pos = startFrame; pos < numFrames; pos += barFrames) {
        const idx = Math.round(pos);
        if (idx >= 0 && idx < numFrames) {
          sum += flux[idx];
          hits++;
        }
      }
      const avgHit = hits > 0 ? sum / hits : 0;
      if (avgHit > bestBarScore) {
        bestBarScore = avgHit;
        bestBarIdx = beatInBar;
      }
    }

    const barOffset = positiveMod(bestPhase + bestBarIdx * beatSec, beatSec * 4);
    return {
      bpm: Math.round(bestBpm * 10) / 10,
      beatOffset: bestPhase,
      barOffset,
      confidence: Math.round(confidence * 100) / 100,
    };
  }

  function computePhaseAlignedStart(outDeck, inDeck, elapsedOut) {
    const outBpm = outDeck.analyzedBpm || outDeck.bpm || 120;
    const inBpm = inDeck.analyzedBpm || inDeck.bpm || 120;
    const outBeatSec = 60 / outBpm;
    const inBeatSec = 60 / inBpm;
    const outBarOffset = outDeck.barOffset ?? outDeck.beatOffset ?? 0;
    const inBarOffset = inDeck.barOffset ?? inDeck.beatOffset ?? 0;
    const baseOffset = Math.max(0, inDeck.playheadOffset || 0);

    const outBeatPos = (elapsedOut - outBarOffset) / outBeatSec;
    const outPhaseInBar = positiveMod(outBeatPos, 4);

    let aligned = inBarOffset + outPhaseInBar * inBeatSec;
    const inBarSec = inBeatSec * 4;
    while (aligned < baseOffset - 0.001) {
      aligned += inBarSec;
    }
    const maxAllowed = Math.max(0, (inDeck.duration || 0) * 0.45);
    if (maxAllowed > 0 && aligned > maxAllowed) {
      aligned = baseOffset;
    }
    return {
      startOffset: Math.max(0, aligned),
      outPhaseInBar,
    };
  }

  function computeAdaptiveBpmTransition(outEffectiveBpm, inBpm, outCurrentRate = 1.0, requestedFadeSec = 10) {
    const safeOutRate = Math.max(SYNC_MIN_RATE, Math.min(SYNC_MAX_RATE, outCurrentRate || 1.0));
    if (!outEffectiveBpm || !inBpm || outEffectiveBpm <= 0 || inBpm <= 0) {
      return {
        mode: "SYNC",
        outStartRate: safeOutRate,
        outEndRate: safeOutRate,
        inStartRate: 1.0,
        inEndRate: 1.0,
        fadeSec: requestedFadeSec,
        phaseAlign: true,
        filterSweep: false,
      };
    }

    let ratio = outEffectiveBpm / inBpm;
    if (ratio > 1.5) ratio /= 2;
    if (ratio < 0.67) ratio *= 2;
    const gap = Math.abs(ratio - 1.0);

    if (gap <= 0.08 + SYNC_EPSILON) {
      const inStartRate = Math.max(SYNC_MIN_RATE, Math.min(SYNC_MAX_RATE, ratio));
      const outEndRate = Math.max(SYNC_MIN_RATE, Math.min(SYNC_MAX_RATE, safeOutRate / ratio));
      return {
        mode: "SYNC",
        outStartRate: safeOutRate,
        outEndRate,
        inStartRate,
        inEndRate: 1.0,
        fadeSec: requestedFadeSec,
        phaseAlign: true,
        filterSweep: false,
      };
    }

    if (gap <= 0.16 + SYNC_EPSILON) {
      const inStartRate = Math.max(SYNC_MIN_RATE, Math.min(SYNC_MAX_RATE, ratio));
      const outEndRate = Math.max(SYNC_MIN_RATE, Math.min(SYNC_MAX_RATE, safeOutRate / ratio));
      return {
        mode: "RAMP",
        outStartRate: safeOutRate,
        outEndRate,
        inStartRate,
        inEndRate: 1.0,
        fadeSec: Math.min(requestedFadeSec, 12),
        phaseAlign: true,
        filterSweep: false,
      };
    }

    return {
      mode: "FILTER_SWEEP",
      outStartRate: safeOutRate,
      outEndRate: safeOutRate,
      inStartRate: 1.0,
      inEndRate: 1.0,
      fadeSec: Math.min(requestedFadeSec, 6.0),
      phaseAlign: false,
      filterSweep: true,
    };
  }

  function computeLivePhaseNudge(outDeck, inDeck, elapsedOut, elapsedIn) {
    const outBpm = outDeck.analyzedBpm || outDeck.bpm || 120;
    const inBpm = inDeck.analyzedBpm || inDeck.bpm || 120;
    const outBeatSec = 60 / outBpm;
    const inBeatSec = 60 / inBpm;
    const outBeatOffset = outDeck.barOffset ?? outDeck.beatOffset ?? 0;
    const inBeatOffset = inDeck.barOffset ?? inDeck.beatOffset ?? 0;

    const outPhase = positiveMod((elapsedOut - outBeatOffset) / outBeatSec, 1);
    const inPhase = positiveMod((elapsedIn - inBeatOffset) / inBeatSec, 1);
    let diffBeats = outPhase - inPhase;
    if (diffBeats > 0.5) diffBeats -= 1;
    if (diffBeats < -0.5) diffBeats += 1;
    return {
      diffBeats,
      deltaSec: diffBeats * inBeatSec,
    };
  }

  function evaluateSyncState(deck, other, elapsedDeck, elapsedOther, options = {}) {
    if (!deck || !deck.synced || !deck.buffer || !other || !other.buffer || !deck.bpm || !other.bpm) {
      return "OFF";
    }
    const deckEffBpm = (deck.analyzedBpm || deck.bpm) * (deck.pitchRate || 1.0);
    const otherEffBpm = (other.analyzedBpm || other.bpm) * (other.pitchRate || 1.0);
    if (Math.abs(deckEffBpm - otherEffBpm) > 0.35) {
      return "DRIFT";
    }
    if (options.bothAudible === false || options.mixing === true) {
      return "LOCKED";
    }
    const { diffBeats } = computeLivePhaseNudge(other, deck, elapsedOther, elapsedDeck);
    const threshold = deck.syncState === "LOCKED" ? 0.14 : 0.08;
    return Math.abs(diffBeats) <= threshold ? "LOCKED" : "TEMPO";
  }

  function choosePhraseBars(crossfadeSec, bpm, duration) {
    const barSec = (4 * 60) / (bpm || 120);
    if (duration >= 150 && crossfadeSec >= 16 && duration >= barSec * 36) return 32;
    if (duration >= 80 && duration >= barSec * 20) return 16;
    if (duration >= 40 && duration >= barSec * 10) return 8;
    return 1;
  }

  function computeNextPhraseBoundary(deck, elapsed, phraseBars = 16) {
    const bpm = deck.analyzedBpm || deck.bpm || 120;
    const rate = Math.max(0.5, deck.pitchRate || 1.0);
    const beatSec = 60 / bpm;
    const phraseSec = beatSec * 4 * Math.max(1, phraseBars);
    const barOffset = deck.barOffset ?? deck.beatOffset ?? 0;
    const idx = Math.ceil((elapsed - barOffset - 1e-6) / phraseSec);
    const boundarySec = barOffset + Math.max(0, idx) * phraseSec;
    const delayRealSec = Math.max(0, (boundarySec - elapsed) / rate);
    return {
      boundarySec,
      delayRealSec,
      phraseBars,
    };
  }

  function computeScheduledCrossfade(deck, elapsed, crossfadeSec, lookaheadSec = 0.35) {
    const bpm = deck.analyzedBpm || deck.bpm || 120;
    const rate = Math.max(0.5, deck.pitchRate || 1.0);
    const realRemaining = computeRealRemaining(deck.duration, elapsed, rate);
    const preferredBars = choosePhraseBars(crossfadeSec, bpm, deck.duration);
    const candidates = [preferredBars, 16, 8, 4, 1].filter((v, i, arr) => v <= preferredBars && arr.indexOf(v) === i);
    const barRealSec = (4 * 60) / (bpm * rate);

    for (const bars of candidates) {
      const next = computeNextPhraseBoundary(deck, elapsed, bars);
      const remainingAtBoundary = realRemaining - next.delayRealSec;
      const inMixWindow =
        remainingAtBoundary >= Math.max(2.0, crossfadeSec - barRealSec * 1.5) &&
        remainingAtBoundary <= crossfadeSec + barRealSec * (bars >= 8 ? 2.0 : 1.0);
      if (inMixWindow && next.delayRealSec <= lookaheadSec) {
        return {
          shouldTrigger: true,
          delayRealSec: next.delayRealSec,
          phraseBars: bars,
        };
      }
    }

    if (realRemaining <= crossfadeSec) {
      const nextBar = computeNextPhraseBoundary(deck, elapsed, 1);
      const delay = nextBar.delayRealSec <= lookaheadSec && realRemaining - nextBar.delayRealSec >= 1.5
        ? nextBar.delayRealSec
        : 0;
      return {
        shouldTrigger: true,
        delayRealSec: delay,
        phraseBars: 1,
      };
    }

    return { shouldTrigger: false, delayRealSec: 0, phraseBars: preferredBars };
  }

  function isNearPhraseBoundary(deck, elapsed, toleranceBeats = 0.35, barBeats = 4) {
    const bpm = deck.analyzedBpm || deck.bpm || 120;
    const beatSec = 60 / bpm;
    const barOffset = deck.barOffset ?? deck.beatOffset ?? 0;
    const posInBar = positiveMod((elapsed - barOffset) / beatSec, barBeats);
    return posInBar <= toleranceBeats || (barBeats - posInBar) <= toleranceBeats;
  }

  function computeHoldLoopWindow(deck, elapsed, audioBuffer = null) {
    const duration = deck.duration || 0;
    if (duration < 8) return null;
    const bpm = deck.analyzedBpm || deck.bpm || 120;
    const beatSec = 60 / bpm;
    const barSec = beatSec * 4;
    const barOffset = deck.barOffset ?? deck.beatOffset ?? 0;

    let loopBeats = 32;
    if (duration < loopBeats * beatSec + 4) loopBeats = 16;
    if (duration < loopBeats * beatSec + 2) loopBeats = 8;
    const loopDur = loopBeats * beatSec;
    if (loopDur >= duration - 0.5) return null;

    // Anchor loop end at a bar boundary after elapsed (so playback stays seamless)
    const minEnd = Math.min(duration - 0.25, Math.max(elapsed + beatSec * 2, loopDur + 0.1));
    const maxEnd = duration - 0.25;
    let barIdx = Math.ceil((minEnd - barOffset) / barSec);
    let end = barOffset + barIdx * barSec;
    if (end > maxEnd) {
      barIdx = Math.floor((maxEnd - barOffset) / barSec);
      end = barOffset + barIdx * barSec;
    }
    let start = end - loopDur;

    // If elapsed is already inside a valid earlier bar window, keep elapsed inside [start, end)
    if (start > elapsed) {
      const startBar = Math.floor((elapsed - barOffset) / barSec);
      start = Math.max(0, barOffset + startBar * barSec);
      end = Math.min(maxEnd, start + loopDur);
    }
    if (start < 0) {
      start = 0;
      end = Math.min(maxEnd, loopDur);
    }

    // If we have audioBuffer and room to shift back 1 bar without leaving elapsed outside,
    // prefer the quieter mid-band (less vocal) window.
    if (audioBuffer && start - barSec >= 0 && elapsed < end - barSec) {
      const features = extractLowBandFlux(audioBuffer);
      if (features) {
        const windowMidEnergy = (s, e) => {
          const i0 = Math.max(0, Math.floor(s * features.frameRate));
          const i1 = Math.min(features.numFrames, Math.ceil(e * features.frameRate));
          if (i1 <= i0) return Infinity;
          let sum = 0;
          for (let i = i0; i < i1; i++) sum += features.midEnergy[i];
          return sum / (i1 - i0);
        };
        const curMid = windowMidEnergy(start, end);
        const prevMid = windowMidEnergy(start - barSec, end - barSec);
        if (prevMid < curMid * 0.92 && elapsed >= start - barSec) {
          start -= barSec;
          end -= barSec;
        }
      }
    }

    if (end - start < 1.0) return null;
    return { start, end, beats: loopBeats };
  }

  const api = {
    SYNC_MIN_RATE,
    SYNC_MAX_RATE,
    positiveMod,
    computeRealRemaining,
    computeSyncPitch,
    analyzeTrackGrid,
    computePhaseAlignedStart,
    computeAdaptiveBpmTransition,
    computeLivePhaseNudge,
    evaluateSyncState,
    choosePhraseBars,
    computeNextPhraseBoundary,
    computeScheduledCrossfade,
    isNearPhraseBoundary,
    computeHoldLoopWindow,
  };

  globalThis.DJBeatSync = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();
