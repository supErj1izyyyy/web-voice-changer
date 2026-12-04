/**
 * Audio Worklet Processor
 * CATATAN: runtime memakai salinan inline di index.html (<script id="audio-worker">).
 * File ini hanya disalin manual; jaga agar isinya sama.
 */
class VoiceProcessor extends AudioWorkletProcessor {
  constructor() {
    super();

    // Store global state
    this.pitchFactor = 1.0;
    this.enabled = false;
    this.hfeEnabled = false;
    this.bodyGain = 0;
    this.scoopGain = 0;
    this.formantGain = 0;
    this.sparkleGain = 0;
    this.airGain = 0;

    // Ring buffer + grain state
    this.L = 32768;
    this.W = 2048;
    this.buffer = new Float32Array(this.L);
    this.writeIndex = 0;
    this.writeAbs = 0;
    this.outAbs = 0;
    this.grains = [];

    // Parameter pesan dari main thread
    this.port.onmessage = (e) => {
      const d = e.data || {};
      if (d.pitchFactor !== undefined) this.pitchFactor = d.pitchFactor;
      if (d.hfeEnabled !== undefined) this.hfeEnabled = d.hfeEnabled;
      if (d.bodyGain !== undefined) this.bodyGain = d.bodyGain;
      if (d.scoopGain !== undefined) this.scoopGain = d.scoopGain;
      if (d.formantGain !== undefined) this.formantGain = d.formantGain;
      if (d.sparkleGain !== undefined) this.sparkleGain = d.sparkleGain;
      if (d.airGain !== undefined) this.airGain = d.airGain;
    };
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];

    if (!input || !input[0]) return true;

    const inputData = input[0];
    const outputData = output[0];
    const L = this.L;
    const W = this.W;
    const buf = this.buffer;

    // Bila tanpa perubahan pitch/gain, salin langsung (bypass)
    if (this.pitchFactor === 1.0 && this.bodyGain === 0 && this.scoopGain === 0 &&
        this.formantGain === 0 && this.sparkleGain === 0 && this.airGain === 0) {
      for (let n = 0; n < inputData.length; n++) {
        buf[this.writeIndex] = inputData[n];
        this.writeIndex = (this.writeIndex + 1) % L;
        this.writeAbs++;
        this.outAbs++;
        outputData[n] = inputData[n];
      }
      return true;
    }

    const pitchFactor = this.pitchFactor;
    const dB = (g) => Math.pow(10, g / 20);
    const H = W / 2;

    for (let n = 0; n < inputData.length; n++) {
      // Tulis sampel terbaru ke buffer cincin
      buf[this.writeIndex] = inputData[n];

      // Mulai grain baru tiap H sampel output
      if (this.outAbs % H === 0) {
        this.grains.push({ start: this.writeAbs - W * pitchFactor, phase: 0 });
      }

      // Jumlahkan grain aktif (Hann OLA) — baca dari masa lalu, resample sesuai pitch
      let outputSample = 0;
      for (let gi = this.grains.length - 1; gi >= 0; gi--) {
        const gr = this.grains[gi];
        const win = 0.5 * (1 - Math.cos((2 * Math.PI * gr.phase) / W));
        const inAbs = gr.start + gr.phase * pitchFactor;
        const i0 = ((Math.floor(inAbs) % L) + L) % L;
        const i1 = (i0 + 1) % L;
        const frac = inAbs - Math.floor(inAbs);
        outputSample += win * (buf[i0] + (buf[i1] - buf[i0]) * frac);
        gr.phase++;
        if (gr.phase >= W) this.grains.splice(gi, 1);
      }

      if (this.bodyGain !== 0) outputSample *= dB(this.bodyGain);
      if (this.scoopGain !== 0) outputSample *= dB(this.scoopGain);
      if (this.formantGain !== 0) outputSample *= dB(this.formantGain);
      if (this.sparkleGain !== 0) outputSample *= dB(this.sparkleGain);
      if (this.airGain !== 0) outputSample *= dB(this.airGain);

      outputData[n] = outputSample;

      this.writeIndex = (this.writeIndex + 1) % L;
      this.writeAbs++;
      this.outAbs++;
    }

    return true;
  }
}

registerProcessor('audio-processor', VoiceProcessor);
