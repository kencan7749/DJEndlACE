(() => {
  "use strict";

  function evalLinearRamp(ramp, now) {
    if (!ramp) return 1.0;
    if (now <= ramp.startTime) return ramp.startRate;
    if (now >= ramp.endTime || ramp.endTime <= ramp.startTime) return ramp.endRate;
    const p = (now - ramp.startTime) / (ramp.endTime - ramp.startTime);
    return ramp.startRate + (ramp.endRate - ramp.startRate) * p;
  }

  function integrateLinearRamp(ramp, fromTime, toTime) {
    if (toTime <= fromTime) return 0;
    if (!ramp) return toTime - fromTime;
    let total = 0;

    // Segment 1: before ramp starts (constant startRate)
    if (fromTime < ramp.startTime) {
      const segEnd = Math.min(toTime, ramp.startTime);
      total += (segEnd - fromTime) * ramp.startRate;
    }

    // Segment 2: inside ramp (linear from startRate to endRate)
    const rampA = Math.max(fromTime, ramp.startTime);
    const rampB = Math.min(toTime, ramp.endTime);
    if (rampB > rampA && ramp.endTime > ramp.startTime) {
      const rA = evalLinearRamp(ramp, rampA);
      const rB = evalLinearRamp(ramp, rampB);
      total += 0.5 * (rA + rB) * (rampB - rampA);
    }

    // Segment 3: after ramp ends (constant endRate)
    if (toTime > ramp.endTime) {
      const segStart = Math.max(fromTime, ramp.endTime);
      total += (toTime - segStart) * ramp.endRate;
    }

    return total;
  }

  function computeDeckPosition(deck, now, isAudible) {
    if (!deck || !deck.duration) return 0;
    if (deck.scratch) return Math.max(0, Math.min(deck.duration, deck.playheadOffset));
    if (isAudible && Number.isFinite(now)) {
      const delta = deck.pitchRamp
        ? integrateLinearRamp(deck.pitchRamp, deck.startCtxTime, now)
        : (now - deck.startCtxTime) * (deck.pitchRate || 1.0);
      let elapsed = deck.playheadOffset + delta;
      if (deck.loopBeats > 0 && deck.loopEnd > deck.loopStart && elapsed >= deck.loopStart) {
        const len = deck.loopEnd - deck.loopStart;
        elapsed = deck.loopStart + ((elapsed - deck.loopStart) % len);
      }
      return Math.max(0, Math.min(deck.duration, elapsed));
    }
    return Math.max(0, Math.min(deck.duration, deck.playheadOffset));
  }

  function computeCrossfaderGains(xf) {
    const clamped = Math.max(0, Math.min(1, Number(xf) || 0));
    const angle = clamped * (Math.PI / 2);
    return {
      gainA: Math.cos(angle),
      gainB: Math.sin(angle),
    };
  }

  function computeAutoFilterSweepHz(p, startHz = 120, endHz = 4200) {
    const clamped = Math.max(0, Math.min(1, Number(p) || 0));
    return startHz + (endHz - startHz) * clamped;
  }

  const api = {
    evalLinearRamp,
    integrateLinearRamp,
    computeDeckPosition,
    computeCrossfaderGains,
    computeAutoFilterSweepHz,
  };

  globalThis.DJTimeline = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();
