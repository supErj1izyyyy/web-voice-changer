/**
 * Effects Engine
 * Mengimplementasikan:
 * 1. 4-Phase Hann-Windowed Pitch Shifter (Bebas Efek Suara Robot / Penjual Bakso Boraks)
 * 2. Efek Audio Kausal: Delay & Echo dengan Damping Filter
 * 3. Voice Changer Presets: Normal, Robot, Laki-Laki, Wanita Remaja (Teen Girl), Pak Jokowi, Pak Prabowo
 *
 * FIX: Using AudioWorklet for low-latency processing (fixes live mic vs file playback inconsistency)
 */
class EffectsEngine {
  constructor(audioCtx) {
    this.audioCtx = audioCtx;

    // Node Input & Output Modul Efek
    this.inputNode = this.audioCtx.createGain();
    this.outputNode = this.audioCtx.createGain();

    // Intermediate Nodes untuk Efek dan Preset
    this.presetInputNode = this.audioCtx.createGain();
    this.presetOutputNode = this.audioCtx.createGain();

    this.effectsInputNode = this.audioCtx.createGain();
    this.effectsOutputNode = this.audioCtx.createGain();

    // Setup Rantai Suara:
    // this.inputNode -> Preset Processor -> Effects Processor -> this.outputNode
    this.inputNode.connect(this.presetInputNode);
    this.presetOutputNode.connect(this.effectsInputNode);
    this.effectsOutputNode.connect(this.outputNode);

    // Variabel internal Preset & Pitch Shifter
    this.currentPreset = 'normal';
    this.activePresetNodes = [];
    this.currentPitchNode = null;
    this.carrierOscillator = null;

    // AudioWorklet processor instance
    this.workletProcessor = null;
    this.workletNode = null;
    this.workletReady = false;

    // Setup Modul Delay & Echo
    this.initDelayAndEcho();

    // Set Default Preset
    this.setPreset('normal');
  }

  /* ==========================================================
     1. MODUL DELAY & ECHO (Sistem Kausal dengan Feedback Loop)
     ========================================================== */
  initDelayAndEcho() {
    // Jalur Kering (Dry)
    this.dryGain = this.audioCtx.createGain();
    this.dryGain.gain.setValueAtTime(1.0, this.audioCtx.currentTime);
    this.effectsInputNode.connect(this.dryGain);
    this.dryGain.connect(this.effectsOutputNode);

    // A. DELAY MODULE
    this.delayNode = this.audioCtx.createDelay(2.0);
    this.delayNode.delayTime.setValueAtTime(0.28, this.audioCtx.currentTime); // 280ms

    this.delayFeedbackGain = this.audioCtx.createGain();
    this.delayFeedbackGain.gain.setValueAtTime(0.0, this.audioCtx.currentTime);

    this.delayWetGain = this.audioCtx.createGain();
    this.delayWetGain.gain.setValueAtTime(0.0, this.audioCtx.currentTime);

    // Delay Routing
    this.effectsInputNode.connect(this.delayNode);
    this.delayNode.connect(this.delayFeedbackGain);
    this.delayFeedbackGain.connect(this.delayNode);
    this.delayNode.connect(this.delayWetGain);
    this.delayWetGain.connect(this.effectsOutputNode);

    // B. ECHO MODULE
    this.echoDelayNode = this.audioCtx.createDelay(2.0);
    this.echoDelayNode.delayTime.setValueAtTime(0.35, this.audioCtx.currentTime); // 350ms

    this.echoDampingFilter = this.audioCtx.createBiquadFilter();
    this.echoDampingFilter.type = 'lowpass';
    this.echoDampingFilter.frequency.setValueAtTime(2500, this.audioCtx.currentTime);

    this.echoFeedbackGain = this.audioCtx.createGain();
    this.echoFeedbackGain.gain.setValueAtTime(0.0, this.audioCtx.currentTime);

    this.echoWetGain = this.audioCtx.createGain();
    this.echoWetGain.gain.setValueAtTime(0.0, this.audioCtx.currentTime);

    // Echo Routing: input -> echoDelay -> echoDampingFilter -> feedback -> echoDelay
    this.effectsInputNode.connect(this.echoDelayNode);
    this.echoDelayNode.connect(this.echoDampingFilter);
    this.echoDampingFilter.connect(this.echoFeedbackGain);
    this.echoFeedbackGain.connect(this.echoDelayNode);
    this.echoDampingFilter.connect(this.echoWetGain);
    this.echoWetGain.connect(this.effectsOutputNode);

    // Status state
    this.isDelayActive = false;
    this.isEchoActive = false;
    this.delayFeedbackVal = 0.4;
    this.echoFeedbackVal = 0.35;
  }

  setDelayActive(active) {
    this.isDelayActive = active;
    const wetTarget = active ? 0.7 : 0.0;
    const fbTarget = active ? this.delayFeedbackVal : 0.0;
    this.delayWetGain.gain.setTargetAtTime(wetTarget, this.audioCtx.currentTime, 0.05);
    this.delayFeedbackGain.gain.setTargetAtTime(fbTarget, this.audioCtx.currentTime, 0.05);
  }

  setDelayTime(timeInSeconds) {
    this.delayNode.delayTime.setTargetAtTime(timeInSeconds, this.audioCtx.currentTime, 0.05);
  }

  setDelayFeedback(feedback) {
    this.delayFeedbackVal = feedback;
    if (this.isDelayActive) {
      this.delayFeedbackGain.gain.setTargetAtTime(feedback, this.audioCtx.currentTime, 0.05);
    }
  }

  setEchoActive(active) {
    this.isEchoActive = active;
    const wetTarget = active ? 0.6 : 0.0;
    const fbTarget = active ? this.echoFeedbackVal : 0.0;
    this.echoWetGain.gain.setTargetAtTime(wetTarget, this.audioCtx.currentTime, 0.05);
    this.echoFeedbackGain.gain.setTargetAtTime(fbTarget, this.audioCtx.currentTime, 0.05);
  }

  setEchoFeedback(feedback) {
    this.echoFeedbackVal = feedback;
    if (this.isEchoActive) {
      this.echoFeedbackGain.gain.setTargetAtTime(feedback, this.audioCtx.currentTime, 0.05);
    }
  }

  /* ==========================================================
       2. AudioWorklet-based Pitch Shifter (Low-Latency w/ Pre-fill)
       ========================================================== */

    /**
     * Helper untuk melihat apakah modul worklet sudah siap dipakai
     */
    isWorkletActive() {
      return this.workletReady === true;
    }

    async initAudioWorklet() {
      if (this.workletReady) return true;
      if (this._workletInitPromise) return this._workletInitPromise;
      this._workletInitPromise = (async () => {
        try {
          // Convert worker code to Blob URL
          const workerBlob = new Blob([document.querySelector('#audio-worker').textContent], {
            type: 'application/javascript'
          });
          const workerUrl = URL.createObjectURL(workerBlob);

          // Register the processor
          await this.audioCtx.audioWorklet.addModule(workerUrl);
          URL.revokeObjectURL(workerUrl);

          this.workletReady = true;
          console.log('[EffectsEngine] AudioWorklet loaded');
          return true;
        } catch (err) {
          console.error('[EffectsEngine] Failed to load AudioWorklet:', err);
          // Fallback ke bypass tanpa pitch shift
          console.warn('[EffectsEngine] Falling back to bypass');
          return false;
        } finally {
          this._workletInitPromise = null;
        }
      })();
      return this._workletInitPromise;
    }

  /* ==========================================================
     3. PRESET SUARA DENGAN KARAKTERISTIK AKUSTIK BARU
     ========================================================== */
  
  clearPresetNodes() {
    this.currentPitchNode = null;
    if (this.carrierOscillator) {
      try {
        this.carrierOscillator.stop();
        this.carrierOscillator.disconnect();
      } catch (e) {}
      this.carrierOscillator = null;
    }

    // Clean up AudioWorklet node jika ada
    if (this.workletNode) {
      try {
        this.workletNode.port.postMessage({
          pitchFactor: 1.0,
          hfeEnabled: 0,
          bodyGain: 0,
          scoopGain: 0,
          formantGain: 0,
          sparkleGain: 0,
          airGain: 0
        });
        this.workletNode.disconnect();
        this.workletNode = null;
        this.workletProcessor = null;
      } catch (e) {
        console.warn('[EffectsEngine] Error stopping AudioWorklet node:', e);
      }
    }

    this.activePresetNodes.forEach((node) => {
      try {
        if (node.onaudioprocess) node.onaudioprocess = null;
        node.disconnect();
      } catch (e) {}
    });
    this.activePresetNodes = [];
    try { this.presetInputNode.disconnect(); } catch (e) {}
  }

  setPreset(presetName) {
    this.clearPresetNodes();
    this.currentPreset = presetName;
    this._presetGen = (this._presetGen || 0) + 1;

    switch (presetName) {
      case 'robot':
        this.applyRobotPreset();
        break;
      case 'male':
        this.applyMalePreset();
        break;
      case 'female':
        this.applyTeenGirlPreset();
        break;
      case 'jokowi':
        this.applyJokowiPreset();
        break;
      case 'prabowo':
        this.applyPrabowoPreset();
        break;
      case 'normal':
      default:
        this.applyNormalPreset();
        break;
    }
  }

  applyNormalPreset() {
      this.presetInputNode.connect(this.presetOutputNode);
    }

    /**
     * Helper untuk mengirim parameter ke AudioWorklet
     * @param {object} params - { pitchFactor, hfeEnabled, bodyGain, scoopGain, formantGain, sparkleGain, airGain }
     */
    setWorkletParams(params) {
      if (this.workletNode) {
        this.workletNode.port.postMessage(params);
      }
    }

    /**
     * Buat + daftarkan AudioWorklet node baru dengan parameter preset.
     * Mengembalikan node, atau null bila worklet gagal dimuat.
     */
    async makeWorkletNode(params) {
      if (!this.isWorkletActive()) {
        await this.initAudioWorklet();
      }
      if (!this.isWorkletActive()) return null;

      const node = new AudioWorkletNode(this.audioCtx, 'audio-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1]
      });
      this.workletNode = node;
      node.port.postMessage(params);
      this.activePresetNodes.push(node);
      return node;
    }

    /**
     * PRESET WANITA REMAJA (TEEN GIRL VOICE - CERIA, MANIS, & RENYAH):
     * FIXED: Using AudioWorklet for low-latency processing
     * 1. AudioWorklet + 4-Grain Pitch Shifter x1.34 (+5 semitone):
     *    Menaikkan pitch pria (125-140Hz) ke 170-195Hz (vokal wanita muda).
     * 2. Highpass 150 Hz: potong dengung bass pria tanpa membuat vokal tipis
     * 3. Body Filter (240 Hz, +1.5 dB): menjaga kelembutan vokal manusiawi
     * 4. Anti-Hollow Scoop Filter (750 Hz, -3.5 dB):
     *    Menghilangkan bunyi "ember/kaleng/saksi kriminal"
     * 5. Teen Girl Formant Resonator (1850 Hz, +3.5 dB):
     *    Menonjolkan keceriaan dan kemanisan vokal remaja perempuan
     * 6. Vocal Sparkle & Clarity (3200 Hz, +2.5 dB)
     * 7. Air Shelf (7500 Hz, +2.0 dB): hembusan nafas ceria remaja
     * 8. Dynamics Compressor cepat untuk menjaga intonasi ceria yang stabil
     */
    async applyTeenGirlPreset() {
      const gen = this._presetGen;
      const node = await this.makeWorkletNode({
        pitchFactor: 1.34,
        hfeEnabled: 0,
        bodyGain: 1.5,
        scoopGain: -3.5,
        formantGain: 3.5,
        sparkleGain: 2.5,
        airGain: 2.0
      });
      if (gen !== this._presetGen) { if (node) node.disconnect(); return; }
      if (!node) {
        // Fallback - use bypass (no pitch shift)
        this.presetInputNode.connect(this.presetOutputNode);
        return;
      }
      this.presetInputNode.connect(node);
      node.connect(this.presetOutputNode);
    }

  /**
   * Preset Laki-Laki (Deep Male Voice - FIXED: Using AudioWorklet):
   * AudioWorklet Pitch Shifter x0.85 + resonansi rongga dada 130 Hz
   */
  async applyMalePreset() {
    const gen = this._presetGen;
    const node = await this.makeWorkletNode({
      pitchFactor: 0.85,
      hfeEnabled: 0,
      bodyGain: 1.5,
      scoopGain: -2.0,
      formantGain: 1.0,
      sparkleGain: 0,
      airGain: 0
    });
    if (gen !== this._presetGen) { if (node) node.disconnect(); return; }
    if (!node) {
      // Fallback - use bypass (no pitch shift)
      this.presetInputNode.connect(this.presetOutputNode);
      return;
    }
    this.presetInputNode.connect(node);
    node.connect(this.presetOutputNode);
  }

  /** Fine-tune pitch slider: kirim ulang factor ke worklet aktif */
  setPitchFactor(factor) {
    this.setWorkletParams({ pitchFactor: factor });
  }

  /**
   * Preset Robot (Ring Modulation 45Hz + Comb Filter)
   */
  applyRobotPreset() {
    const ringModGain = this.audioCtx.createGain();
    ringModGain.gain.value = 0.0;

    this.carrierOscillator = this.audioCtx.createOscillator();
    this.carrierOscillator.type = 'sine';
    this.carrierOscillator.frequency.setValueAtTime(45, this.audioCtx.currentTime);
    this.carrierOscillator.connect(ringModGain.gain);
    this.carrierOscillator.start();

    const combDelay = this.audioCtx.createDelay();
    combDelay.delayTime.setValueAtTime(0.015, this.audioCtx.currentTime);
    const combFeedback = this.audioCtx.createGain();
    combFeedback.gain.setValueAtTime(0.65, this.audioCtx.currentTime);

    combDelay.connect(combFeedback);
    combFeedback.connect(combDelay);

    const robotFilter = this.audioCtx.createBiquadFilter();
    robotFilter.type = 'bandpass';
    robotFilter.frequency.setValueAtTime(1200, this.audioCtx.currentTime);
    robotFilter.Q.setValueAtTime(1.5, this.audioCtx.currentTime);

    const makeupGain = this.audioCtx.createGain();
    makeupGain.gain.setValueAtTime(1.8, this.audioCtx.currentTime);

    this.presetInputNode.connect(ringModGain);
    ringModGain.connect(combDelay);
    combDelay.connect(robotFilter);
    robotFilter.connect(makeupGain);
    makeupGain.connect(this.presetOutputNode);

    this.activePresetNodes.push(ringModGain, combDelay, combFeedback, robotFilter, makeupGain);
  }

  /**
   * Preset Pak Jokowi (DSP Formant & Pitch Shaping)
   */
  async applyJokowiPreset() {
    const gen = this._presetGen;
    const pitchNode = await this.makeWorkletNode({
      pitchFactor: 1.03, hfeEnabled: 0, bodyGain: 0,
      scoopGain: 0, formantGain: 0, sparkleGain: 0, airGain: 0
    });
    if (gen !== this._presetGen) { if (pitchNode) pitchNode.disconnect(); return; }
    if (!pitchNode) { this.presetInputNode.connect(this.presetOutputNode); return; }

    const lowCut = this.audioCtx.createBiquadFilter();
    lowCut.type = 'highpass';
    lowCut.frequency.setValueAtTime(120, this.audioCtx.currentTime);

    const nasalFilter = this.audioCtx.createBiquadFilter();
    nasalFilter.type = 'peaking';
    nasalFilter.frequency.setValueAtTime(1850, this.audioCtx.currentTime);
    nasalFilter.Q.setValueAtTime(2.5, this.audioCtx.currentTime);
    nasalFilter.gain.setValueAtTime(5.5, this.audioCtx.currentTime);

    const scoopFilter = this.audioCtx.createBiquadFilter();
    scoopFilter.type = 'peaking';
    scoopFilter.frequency.setValueAtTime(650, this.audioCtx.currentTime);
    scoopFilter.Q.setValueAtTime(1.8, this.audioCtx.currentTime);
    scoopFilter.gain.setValueAtTime(-3.0, this.audioCtx.currentTime);

    const compressor = this.audioCtx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-24, this.audioCtx.currentTime);
    compressor.knee.setValueAtTime(30, this.audioCtx.currentTime);
    compressor.ratio.setValueAtTime(4, this.audioCtx.currentTime);
    compressor.attack.setValueAtTime(0.01, this.audioCtx.currentTime);
    compressor.release.setValueAtTime(0.25, this.audioCtx.currentTime);

    const makeupGain = this.audioCtx.createGain();
    makeupGain.gain.setValueAtTime(1.2, this.audioCtx.currentTime);

    this.presetInputNode.connect(pitchNode);
    pitchNode.connect(lowCut);
    lowCut.connect(nasalFilter);
    nasalFilter.connect(scoopFilter);
    scoopFilter.connect(compressor);
    compressor.connect(makeupGain);
    makeupGain.connect(this.presetOutputNode);

    this.activePresetNodes.push(lowCut, nasalFilter, scoopFilter, compressor, makeupGain);
  }

  /**
   * Preset Pak Prabowo (DSP Formant & Pitch Shaping)
   */
  async applyPrabowoPreset() {
    const gen = this._presetGen;
    const pitchNode = await this.makeWorkletNode({
      pitchFactor: 0.88, hfeEnabled: 0, bodyGain: 0,
      scoopGain: 0, formantGain: 0, sparkleGain: 0, airGain: 0
    });
    if (gen !== this._presetGen) { if (pitchNode) pitchNode.disconnect(); return; }
    if (!pitchNode) { this.presetInputNode.connect(this.presetOutputNode); return; }

    const deepChest = this.audioCtx.createBiquadFilter();
    deepChest.type = 'peaking';
    deepChest.frequency.setValueAtTime(190, this.audioCtx.currentTime);
    deepChest.Q.setValueAtTime(1.5, this.audioCtx.currentTime);
    deepChest.gain.setValueAtTime(6.5, this.audioCtx.currentTime);

    const speechPresence = this.audioCtx.createBiquadFilter();
    speechPresence.type = 'peaking';
    speechPresence.frequency.setValueAtTime(2900, this.audioCtx.currentTime);
    speechPresence.Q.setValueAtTime(2.2, this.audioCtx.currentTime);
    speechPresence.gain.setValueAtTime(4.0, this.audioCtx.currentTime);

    const waveShaper = this.audioCtx.createWaveShaper();
    waveShaper.curve = this.createSoftDistortionCurve(10);
    waveShaper.oversample = '2x';

    const makeupGain = this.audioCtx.createGain();
    makeupGain.gain.setValueAtTime(1.15, this.audioCtx.currentTime);

    this.presetInputNode.connect(pitchNode);
    pitchNode.connect(deepChest);
    deepChest.connect(speechPresence);
    speechPresence.connect(waveShaper);
    waveShaper.connect(makeupGain);
    makeupGain.connect(this.presetOutputNode);

    this.activePresetNodes.push(deepChest, speechPresence, waveShaper, makeupGain);
  }

  createSoftDistortionCurve(amount = 20) {
    const k = amount;
    const n_samples = 44100;
    const curve = new Float32Array(n_samples);
    const deg = Math.PI / 180;

    for (let i = 0; i < n_samples; ++i) {
      const x = (i * 2) / n_samples - 1;
      curve[i] = ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x));
    }
    return curve;
  }
}

window.EffectsEngine = EffectsEngine;
