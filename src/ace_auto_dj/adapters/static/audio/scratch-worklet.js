class ScratchPlatterProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.left = null;
    this.right = null;
    this.pos = 0;
    this.vel = 0;
    this.targetVel = 0;
    this.targetPos = 0;
    this.hasTargetPos = false;
    this.samplesSinceInput = 0;
    this.inputIntervalSamples = Math.round((typeof sampleRate === "number" ? sampleRate : 48000) / 60);
    this.active = true;

    const sr = typeof sampleRate === "number" && sampleRate > 0 ? sampleRate : 48000;
    this.sr = sr;
    this.velSmoothAlpha = 1 - Math.exp(-1 / (0.010 * sr));
    this.stopDecayAlpha = 1 - Math.exp(-1 / (0.022 * sr));
    this.minHoldSamples = Math.round(0.036 * sr);
    this.maxHoldSamples = Math.round(0.075 * sr);

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "load") {
        this.left = msg.left;
        this.right = msg.right || msg.left;
        const maxPos = Math.max(0, this.left.length - 2);
        this.pos = Math.max(0, Math.min(maxPos, msg.startSample || 0));
        this.targetPos = this.pos;
        this.hasTargetPos = true;
        if (!msg.keepVelocity) {
          this.vel = 0;
          this.targetVel = 0;
          this.samplesSinceInput = this.minHoldSamples;
        }
      } else if (msg.type === "input") {
        if (!this.left) return;
        const maxPos = Math.max(0, this.left.length - 2);
        const clampedVel = Math.max(-4.5, Math.min(4.5, Number(msg.velocity) || 0));
        this.targetVel = clampedVel;
        if (typeof msg.targetSample === "number" && Number.isFinite(msg.targetSample)) {
          this.targetPos = Math.max(0, Math.min(maxPos, msg.targetSample));
          this.hasTargetPos = true;
        }
        if (typeof msg.dtSec === "number" && msg.dtSec >= 0.002 && msg.dtSec <= 0.1) {
          const measuredSamples = msg.dtSec * this.sr;
          this.inputIntervalSamples += (measuredSamples - this.inputIntervalSamples) * 0.25;
        }
        this.samplesSinceInput = 0;
      } else if (msg.type === "stop") {
        this.active = false;
      }
    };
  }

  static sampleCubic(buf, pos) {
    const len = buf.length;
    const i1 = Math.floor(pos);
    const t = pos - i1;
    const i0 = i1 > 0 ? i1 - 1 : 0;
    const i2 = i1 + 1 < len ? i1 + 1 : len - 1;
    const i3 = i1 + 2 < len ? i1 + 2 : len - 1;
    const y0 = buf[i0];
    const y1 = buf[i1];
    const y2 = buf[i2];
    const y3 = buf[i3];
    const a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
    const a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    const a2 = -0.5 * y0 + 0.5 * y2;
    const a3 = y1;
    return ((a0 * t + a1) * t + a2) * t + a3;
  }

  process(_inputs, outputs) {
    if (!this.active) return false;
    const output = outputs[0];
    if (!output || !output.length) return true;
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;

    if (!this.left || this.left.length < 4) {
      outL.fill(0);
      if (outR) outR.fill(0);
      return true;
    }

    const maxPos = this.left.length - 2;
    const leftBuf = this.left;
    const rightBuf = this.right || leftBuf;
    const holdSamples = Math.max(
      this.minHoldSamples,
      Math.min(this.maxHoldSamples, Math.round(this.inputIntervalSamples * 2.2))
    );
    const velAlpha = this.velSmoothAlpha;
    const stopAlpha = this.stopDecayAlpha;

    for (let i = 0; i < outL.length; i++) {
      this.samplesSinceInput++;
      const handStopped = this.samplesSinceInput > holdSamples;

      if (handStopped) {
        this.targetVel += (0 - this.targetVel) * stopAlpha;
        this.vel += (0 - this.vel) * stopAlpha;
      } else {
        this.vel += (this.targetVel - this.vel) * velAlpha;
      }

      // Decoupled, ultra-gentle position drift correction with deadband so steady-speed pitch stays exact
      let driftVel = 0;
      const deadbandSamples = this.sr * 0.05;
      if (!handStopped && this.hasTargetPos && Math.abs(this.vel) > 0.05) {
        const posErr = this.targetPos - this.pos;
        if (Math.abs(posErr) > deadbandSamples) {
          const excess = posErr > 0 ? posErr - deadbandSamples : posErr + deadbandSamples;
          driftVel = Math.max(-0.03, Math.min(0.03, excess * 0.00002));
        }
      }

      const effectiveVel = this.vel + driftVel;
      this.pos += effectiveVel;
      if (this.pos < 0) {
        this.pos = 0;
        this.vel = 0;
      } else if (this.pos > maxPos) {
        this.pos = maxPos;
        this.vel = 0;
      }

      const absVel = Math.abs(effectiveVel);
      if (absVel < 0.0015) {
        outL[i] = 0;
        if (outR) outR[i] = 0;
        continue;
      }

      // Smooth fade only near complete standstill so slow scratches remain rich and continuous
      const amp = absVel < 0.04 ? absVel / 0.04 : 1.0;
      outL[i] = ScratchPlatterProcessor.sampleCubic(leftBuf, this.pos) * amp;
      if (outR) {
        outR[i] = ScratchPlatterProcessor.sampleCubic(rightBuf, this.pos) * amp;
      }
    }

    return true;
  }
}

registerProcessor("scratch-platter", ScratchPlatterProcessor);
