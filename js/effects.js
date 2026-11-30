/**
 * Effects Engine
 * Mengimplementasikan:
 * 1. Time-Domain Pitch Shifting (Hann-Windowed COLA Dual Delay Line Crossfade)
 * 2. Efek Audio Kausal: Delay & Echo dengan Damping Filter
 * 3. Voice Changer Presets: Normal, Robot (Ring Mod), Male, Female (Natural Voice), Pak Jokowi, Pak Prabowo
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
    // y[n] = x[n] + α·y[n-D]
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
     2. HANN-WINDOWED PITCH SHIFTER (Bebas Bunyi Minion/Chipmunk)
     ========================================================== */
  /**
   * Membuat node pergeseran nada (Pitch Shifter) dengan jendela Raised Cosine (Hann).
   * Memenuhi sifat Constant Overlap-Add (COLA: g1 + g2 = 1.0 konstan),
   * sehingga transisi pembacaan audio sangat halus tanpa artefak buzz kartun.
   * @param {number} factor - Rasio nada (misal: 1.21 = wanita alami, 0.85 = pria)
   * @param {number} grainSize - Panjang butir jendela (default 1280 sampel ~ 26ms pada 48kHz)
   */
  createPitchShifter(factor = 1.0, grainSize = 1280) {
    const L = 16384;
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
      const D = 640 + W * Math.abs(slope) + 32;

      for (let n = 0; n < inp.length; n++) {
        buf[w] = inp[n];
        const p1 = phase;
        let p2 = phase + W / 2;
        if (p2 >= W) p2 -= W;

        // Jendela Hann (Raised Cosine): g1 + g2 = 1.0 sempurna tanpa lonjakan amplitudo
        const g1 = 0.5 * (1 - Math.cos((2 * Math.PI * p1) / W));
        const g2 = 0.5 * (1 - Math.cos((2 * Math.PI * p2) / W));

        out[n] = 1.35 * (g1 * readAt(w - (D + p1 * slope)) + g2 * readAt(w - (D + p2 * slope)));

        w = (w + 1) % L;
        phase++;
        if (phase >= W) phase = 0;
      }
    };

    return node;
  }

  /**
   * Mengatur faktor pitch secara langsung saat slider diputar
   */
  setPitchFactor(factor) {
    if (this.currentPitchNode) {
      this.currentPitchNode._factor = Math.max(0.5, Math.min(2.0, factor));
    }
  }

  /* ==========================================================
     3. VOICE CHANGER PRESETS (Natural Vocal Acoustic Modeling)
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
        this.applyFemalePreset();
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

  /**
   * Preset Normal: Passthrough langsung tanpa manipulasi nada
   */
  applyNormalPreset() {
    this.presetInputNode.connect(this.presetOutputNode);
  }

  /**
   * Preset Perempuan (Natural Human Female Voice):
   * SOLUSI ANTI-MINION:
   * 1. Pitch Ratio x1.21 (+3.3 semitone): Menaikkan f0 pria (125-140Hz) ke 155-175Hz,
   *    bukan x1.40 yang membuat suara menciut seperti chipmunk/minion.
   * 2. Menjaga resonansi dada manusiawi di 220-280 Hz agar vokal tetap bervolume & hangat.
   * 3. Formant rongga faring di 1.2 kHz (+2.5 dB) untuk karakter feminin yang lembut.
   * 4. Membuang frekuensi cempreng kartun di atas 6.5 kHz dengan gentle lowpass.
   * 5. Dynamics compressor untuk intonasi vokal yang anggun dan stabil.
   */
  applyFemalePreset() {
    // 1. Pitch Shifter: rasio x1.21 (sweet spot vokal wanita alami)
    const pitchNode = this.createPitchShifter(1.21, 1280);

    // 2. Highpass lembut 110 Hz: hanya membuang gemuruh sub-bass, bukan memotong badan vokal
    const lowCut = this.audioCtx.createBiquadFilter();
    lowCut.type = 'highpass';
    lowCut.frequency.setValueAtTime(110, this.audioCtx.currentTime);
    lowCut.Q.setValueAtTime(0.7, this.audioCtx.currentTime);

    // 3. Vocal Warmth Filter (260 Hz, +2 dB): menjaga ketebalan suara manusia agar tidak kopong
    const bodyFilter = this.audioCtx.createBiquadFilter();
    bodyFilter.type = 'peaking';
    bodyFilter.frequency.setValueAtTime(260, this.audioCtx.currentTime);
    bodyFilter.Q.setValueAtTime(1.2, this.audioCtx.currentTime);
    bodyFilter.gain.setValueAtTime(2.0, this.audioCtx.currentTime);

    // 4. Formant F1/F2 Pharyngeal Resonator (1250 Hz, +3 dB): resonansi vokal feminin yang bulat
    const formantFilter = this.audioCtx.createBiquadFilter();
    formantFilter.type = 'peaking';
    formantFilter.frequency.setValueAtTime(1250, this.audioCtx.currentTime);
    formantFilter.Q.setValueAtTime(1.6, this.audioCtx.currentTime);
    formantFilter.gain.setValueAtTime(3.0, this.audioCtx.currentTime);

    // 5. Mild Presence (2600 Hz, +1.5 dB): kejelasan artikulasi konsonan tanpa menusuk
    const clarityFilter = this.audioCtx.createBiquadFilter();
    clarityFilter.type = 'peaking';
    clarityFilter.frequency.setValueAtTime(2600, this.audioCtx.currentTime);
    clarityFilter.Q.setValueAtTime(1.5, this.audioCtx.currentTime);
    clarityFilter.gain.setValueAtTime(1.5, this.audioCtx.currentTime);

    // 6. Anti-Squeak Lowpass (6500 Hz): memotong frekuensi cempreng kartun/minion
    const antiSqueak = this.audioCtx.createBiquadFilter();
    antiSqueak.type = 'lowpass';
    antiSqueak.frequency.setValueAtTime(6500, this.audioCtx.currentTime);
    antiSqueak.Q.setValueAtTime(0.7, this.audioCtx.currentTime);

    // 7. Vocal Dynamics Compressor: merapikan dinamika suara bicara wanita
    const comp = this.audioCtx.createDynamicsCompressor();
    comp.threshold.setValueAtTime(-18, this.audioCtx.currentTime);
    comp.knee.setValueAtTime(20, this.audioCtx.currentTime);
    comp.ratio.setValueAtTime(3, this.audioCtx.currentTime);
    comp.attack.setValueAtTime(0.008, this.audioCtx.currentTime);
    comp.release.setValueAtTime(0.20, this.audioCtx.currentTime);

    // 8. Makeup Gain
    const makeupGain = this.audioCtx.createGain();
    makeupGain.gain.setValueAtTime(1.3, this.audioCtx.currentTime);

    // Rangkai berjenjang
    this.presetInputNode.connect(pitchNode);
    pitchNode.connect(lowCut);
    lowCut.connect(bodyFilter);
    bodyFilter.connect(formantFilter);
    formantFilter.connect(clarityFilter);
    clarityFilter.connect(antiSqueak);
    antiSqueak.connect(comp);
    comp.connect(makeupGain);
    makeupGain.connect(this.presetOutputNode);

    this.activePresetNodes.push(pitchNode, lowCut, bodyFilter, formantFilter, clarityFilter, antiSqueak, comp, makeupGain);
  }

  /**
   * Preset Laki-Laki (Deep Male Voice):
   * Pitch Shifting x0.85 + resonansi rongga dada 130 Hz
   */
  applyMalePreset() {
    const pitchNode = this.createPitchShifter(0.85, 1280);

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
    const pitchNode = this.createPitchShifter(1.03, 1280);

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
    const pitchNode = this.createPitchShifter(0.88, 1280);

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
