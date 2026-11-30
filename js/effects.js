/**
 * Effects Engine
 * Mengimplementasikan:
 * 1. 4-Phase Hann-Windowed Pitch Shifter (Bebas Efek Suara Robot / Penjual Bakso Boraks)
 * 2. Efek Audio Kausal: Delay & Echo dengan Damping Filter
 * 3. Voice Changer Presets: Normal, Robot, Laki-Laki, Wanita Remaja (Teen Girl), Pak Jokowi, Pak Prabowo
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
     2. 4-GRAIN OVERLAP PITCH SHIFTER (ANTI-COMB FILTER / HOLLOW)
     ========================================================== */
  /**
   * Menggunakan 4 butir gelombang (4-grain overlap-add) berfasa 0%, 25%, 50%, 75%
   * Solusi tuntas untuk menghilangkan pembatalan frekuensi (comb-filtering)
   * yang sebelumnya membuat suara terdengar seperti "saksi kriminal / penjual bakso boraks".
   * @param {number} factor - Rasio pitch (1.34 = wanita remaja cerah & ceria)
   * @param {number} grainSize - Ukuran grain (2048 sampel)
   */
  createPitchShifter(factor = 1.0, grainSize = 2048) {
    const L = 32768; // Buffer memori sirkular besar
    const W = grainSize;
    const buf = new Float32Array(L);
    let w = 0;
    let phase = 0;

    const node = this.audioCtx.createScriptProcessor(4096, 1, 1);
    node._factor = factor;
    this.currentPitchNode = node;

    function readAt(pos) {
      const p = ((pos % L) + L) % L;
      const i = Math.floor(p);
      const f = p - i;
      const a = buf[i];
      const b = buf[(i + 1) % L];
      return a + (b - a) * f;
    }

    node.onaudioprocess = (e) => {
      const inp = e.inputBuffer.getChannelData(0);
      const out = e.outputBuffer.getChannelData(0);
      const slope = 1 - node._factor;
      const D = 1024 + W * Math.abs(slope) + 64;

      for (let n = 0; n < inp.length; n++) {
        buf[w] = inp[n];

        // 4 Grains terdistribusi rata (0, 25%, 50%, 75%)
        let p0 = phase;
        let p1 = phase + W * 0.25; if (p1 >= W) p1 -= W;
        let p2 = phase + W * 0.50; if (p2 >= W) p2 -= W;
        let p3 = phase + W * 0.75; if (p3 >= W) p3 -= W;

        // Jendela Hann mulus (Raised Cosine)
        const g0 = 0.5 * (1 - Math.cos((2 * Math.PI * p0) / W));
        const g1 = 0.5 * (1 - Math.cos((2 * Math.PI * p1) / W));
        const g2 = 0.5 * (1 - Math.cos((2 * Math.PI * p2) / W));
        const g3 = 0.5 * (1 - Math.cos((2 * Math.PI * p3) / W));

        const s0 = readAt(w - (D + p0 * slope));
        const s1 = readAt(w - (D + p1 * slope));
        const s2 = readAt(w - (D + p2 * slope));
        const s3 = readAt(w - (D + p3 * slope));

        // Penjumlahan multi-fasa: g0 + g1 + g2 + g3 = 2.0 (konstan dan bebas notch filter)
        out[n] = 0.65 * (g0 * s0 + g1 * s1 + g2 * s2 + g3 * s3);

        w = (w + 1) % L;
        phase++;
        if (phase >= W) phase = 0;
      }
    };

    return node;
  }

  setPitchFactor(factor) {
    if (this.currentPitchNode) {
      this.currentPitchNode._factor = Math.max(0.5, Math.min(2.0, factor));
    }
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

    switch (presetName) {
      case 'robot':
        this.applyRobotPreset();
        break;
      case 'male':
        this.applyMalePreset();
        break;
      case 'female':
        this.applyTeenGirlPreset(); // Preset Wanita Remaja Baru!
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
   * PRESET WANITA REMAJA (TEEN GIRL VOICE - CERIA, MANIS, & RENYAH):
   * 1. 4-Grain Pitch Shifter x1.34 (+5 semitone):
   *    Menaikkan pitch pria (125-140Hz) ke 170-195Hz (vokal wanita muda).
   * 2. Scoop Filter pada 750Hz (-3 dB):
   *    Menghilangkan bunyi "ember/kaleng/saksi kriminal" yang bikin suara aneh.
   * 3. Formant Palatal 1.85kHz (+3.5 dB):
   *    Menonjolkan keceriaan dan kemanisan vokal remaja perempuan.
   * 4. Clarity Filter 3.2kHz (+2.5 dB) & Air Shelf 7.5kHz (+2.0 dB):
   *    Memberikan artikulasi konsonan yang imut, bersih, dan renyah.
   * 5. Dynamics Compressor cepat untuk menjaga intonasi ceria yang stabil.
   */
  applyTeenGirlPreset() {
    // 1. Pitch Shifter 4-Grain x1.34 (Sweet spot wanita remaja)
    const pitchNode = this.createPitchShifter(1.34, 2048);

    // 2. Highpass 150 Hz: potong dengung bass pria tanpa membuat vokal tipis
    const lowCut = this.audioCtx.createBiquadFilter();
    lowCut.type = 'highpass';
    lowCut.frequency.setValueAtTime(150, this.audioCtx.currentTime);
    lowCut.Q.setValueAtTime(0.7, this.audioCtx.currentTime);

    // 3. Body Filter (240 Hz, +1.5 dB): menjaga kelembutan vokal manusiawi
    const bodyFilter = this.audioCtx.createBiquadFilter();
    bodyFilter.type = 'peaking';
    bodyFilter.frequency.setValueAtTime(240, this.audioCtx.currentTime);
    bodyFilter.Q.setValueAtTime(1.2, this.audioCtx.currentTime);
    bodyFilter.gain.setValueAtTime(1.5, this.audioCtx.currentTime);

    // 4. Anti-Hollow Scoop Filter (750 Hz, -3.5 dB):
    // Membuang area "suara dalam kardus/ember" yang membuat suara pria terdengar aneh
    const antiHollow = this.audioCtx.createBiquadFilter();
    antiHollow.type = 'peaking';
    antiHollow.frequency.setValueAtTime(750, this.audioCtx.currentTime);
    antiHollow.Q.setValueAtTime(1.8, this.audioCtx.currentTime);
    antiHollow.gain.setValueAtTime(-3.5, this.audioCtx.currentTime);

    // 5. Teen Girl Formant Resonator (1850 Hz, +3.5 dB):
    // Kunci formant wanita muda: cerah, ramah, dan feminin
    const teenFormant = this.audioCtx.createBiquadFilter();
    teenFormant.type = 'peaking';
    teenFormant.frequency.setValueAtTime(1850, this.audioCtx.currentTime);
    teenFormant.Q.setValueAtTime(1.5, this.audioCtx.currentTime);
    teenFormant.gain.setValueAtTime(3.5, this.audioCtx.currentTime);

    // 6. Vocal Sparkle & Clarity (3200 Hz, +2.5 dB)
    const sparkleFilter = this.audioCtx.createBiquadFilter();
    sparkleFilter.type = 'peaking';
    sparkleFilter.frequency.setValueAtTime(3200, this.audioCtx.currentTime);
    sparkleFilter.Q.setValueAtTime(1.4, this.audioCtx.currentTime);
    sparkleFilter.gain.setValueAtTime(2.5, this.audioCtx.currentTime);

    // 7. Air Shelf (7500 Hz, +2.0 dB): hembusan nafas ceria remaja
    const airShelf = this.audioCtx.createBiquadFilter();
    airShelf.type = 'highshelf';
    airShelf.frequency.setValueAtTime(7500, this.audioCtx.currentTime);
    airShelf.gain.setValueAtTime(2.0, this.audioCtx.currentTime);

    // 8. Dynamics Compressor
    const comp = this.audioCtx.createDynamicsCompressor();
    comp.threshold.setValueAtTime(-20, this.audioCtx.currentTime);
    comp.knee.setValueAtTime(15, this.audioCtx.currentTime);
    comp.ratio.setValueAtTime(3.5, this.audioCtx.currentTime);
    comp.attack.setValueAtTime(0.005, this.audioCtx.currentTime);
    comp.release.setValueAtTime(0.18, this.audioCtx.currentTime);

    // 9. Makeup Gain
    const makeupGain = this.audioCtx.createGain();
    makeupGain.gain.setValueAtTime(1.35, this.audioCtx.currentTime);

    // Rangkai secara seri
    this.presetInputNode.connect(pitchNode);
    pitchNode.connect(lowCut);
    lowCut.connect(bodyFilter);
    bodyFilter.connect(antiHollow);
    antiHollow.connect(teenFormant);
    teenFormant.connect(sparkleFilter);
    sparkleFilter.connect(airShelf);
    airShelf.connect(comp);
    comp.connect(makeupGain);
    makeupGain.connect(this.presetOutputNode);

    this.activePresetNodes.push(pitchNode, lowCut, bodyFilter, antiHollow, teenFormant, sparkleFilter, airShelf, comp, makeupGain);
  }

  /**
   * Preset Laki-Laki (Deep Male Voice):
   * Pitch Shifting x0.85 + resonansi rongga dada 130 Hz
   */
  applyMalePreset() {
    const pitchNode = this.createPitchShifter(0.85, 2048);

    const chestFilter = this.audioCtx.createBiquadFilter();
    chestFilter.type = 'peaking';
    chestFilter.frequency.setValueAtTime(130, this.audioCtx.currentTime);
    chestFilter.Q.setValueAtTime(1.4, this.audioCtx.currentTime);
    chestFilter.gain.setValueAtTime(4.5, this.audioCtx.currentTime);

    const f1Filter = this.audioCtx.createBiquadFilter();
    f1Filter.type = 'peaking';
    f1Filter.frequency.setValueAtTime(320, this.audioCtx.currentTime);
    f1Filter.Q.setValueAtTime(1.8, this.audioCtx.currentTime);
    f1Filter.gain.setValueAtTime(3.0, this.audioCtx.currentTime);

    const lowpass = this.audioCtx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.setValueAtTime(5000, this.audioCtx.currentTime);

    const makeupGain = this.audioCtx.createGain();
    makeupGain.gain.setValueAtTime(1.25, this.audioCtx.currentTime);

    this.presetInputNode.connect(pitchNode);
    pitchNode.connect(chestFilter);
    chestFilter.connect(f1Filter);
    f1Filter.connect(lowpass);
    lowpass.connect(makeupGain);
    makeupGain.connect(this.presetOutputNode);

    this.activePresetNodes.push(pitchNode, chestFilter, f1Filter, lowpass, makeupGain);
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
  applyJokowiPreset() {
    const pitchNode = this.createPitchShifter(1.03, 2048);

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

    this.activePresetNodes.push(pitchNode, lowCut, nasalFilter, scoopFilter, compressor, makeupGain);
  }

  /**
   * Preset Pak Prabowo (DSP Formant & Pitch Shaping)
   */
  applyPrabowoPreset() {
    const pitchNode = this.createPitchShifter(0.88, 2048);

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

    this.activePresetNodes.push(pitchNode, deepChest, speechPresence, waveShaper, makeupGain);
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
