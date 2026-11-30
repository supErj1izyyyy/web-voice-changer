/**
 * Effects Engine
 * Mengimplementasikan:
 * 1. Time-Domain Pitch Shifting (TD-PSOLA Dual Delay Line Crossfade)
 * 2. Efek Audio Kausal: Delay & Echo dengan Damping Filter
 * 3. Voice Changer Presets: Normal, Robot (Ring Mod), Male, Female, Pak Jokowi, Pak Prabowo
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

    // Variabel internal Preset
    this.currentPreset = 'normal';
    this.activePresetNodes = [];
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
    this.delayNode = this.audioCtx.createDelay(2.0); // max delay 2 detik
    this.delayNode.delayTime.setValueAtTime(0.28, this.audioCtx.currentTime); // 280ms

    this.delayFeedbackGain = this.audioCtx.createGain();
    this.delayFeedbackGain.gain.setValueAtTime(0.0, this.audioCtx.currentTime);

    this.delayWetGain = this.audioCtx.createGain();
    this.delayWetGain.gain.setValueAtTime(0.0, this.audioCtx.currentTime); // Awalnya mati

    // Delay Routing
    this.effectsInputNode.connect(this.delayNode);
    this.delayNode.connect(this.delayFeedbackGain);
    this.delayFeedbackGain.connect(this.delayNode); // feedback loop kausal
    this.delayNode.connect(this.delayWetGain);
    this.delayWetGain.connect(this.effectsOutputNode);

    // B. ECHO MODULE
    // Echo menggunakan delay + lowpass damping filter (penyerapan frekuensi tinggi alami)
    this.echoDelayNode = this.audioCtx.createDelay(2.0);
    this.echoDelayNode.delayTime.setValueAtTime(0.35, this.audioCtx.currentTime); // 350ms

    this.echoDampingFilter = this.audioCtx.createBiquadFilter();
    this.echoDampingFilter.type = 'lowpass';
    this.echoDampingFilter.frequency.setValueAtTime(2500, this.audioCtx.currentTime); // Meredam >2.5kHz

    this.echoFeedbackGain = this.audioCtx.createGain();
    this.echoFeedbackGain.gain.setValueAtTime(0.0, this.audioCtx.currentTime);

    this.echoWetGain = this.audioCtx.createGain();
    this.echoWetGain.gain.setValueAtTime(0.0, this.audioCtx.currentTime); // Awalnya mati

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
     2. TIME-DOMAIN PITCH SHIFTER ALGORITHM (TD-PSOLA CROSSFADE)
     ========================================================== */
  /**
   * Membuat node pergeseran nada (Pitch Shifter) waktu-nyata
   * Menggunakan 2 garis tunda (dual delay lines) yang dibaca dengan kemiringan berlawanan fase
   * dan di-crossfade dengan jendela segitiga (triangular window) agar tidak ada artefak klik/lompatan.
   * @param {number} factor - Rasio pitch (misal: 1.40 = perempuan, 0.76 = laki-laki)
   */
  createPitchShifter(factor = 1.0) {
    const L = 16384; // Circular buffer length
    const W = 2048;  // Window grain size
    const buf = new Float32Array(L);
    let w = 0;
    let phase = 0;

    const node = this.audioCtx.createScriptProcessor(4096, 1, 1);
    node._factor = factor;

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
        const p1 = phase;
        let p2 = phase + W / 2;
        if (p2 >= W) p2 -= W;

        const g1 = 1 - Math.abs((2 * p1) / W - 1);
        const g2 = 1 - Math.abs((2 * p2) / W - 1);

        // Pengali gain 1.4x untuk mengkompensasi reduksi RMS akibat pembatalan fasa crossfade
        out[n] = 1.4 * (g1 * readAt(w - (D + p1 * slope)) + g2 * readAt(w - (D + p2 * slope)));

        w = (w + 1) % L;
        phase++;
        if (phase >= W) phase = 0;
      }
    };

    return node;
  }

  /* ==========================================================
     3. VOICE CHANGER PRESETS (Pitch Shifter + Formant Shaping)
     ========================================================== */
  
  clearPresetNodes() {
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
   * Preset Perempuan (Female Voice - Natural & Jelas):
   * 1. Time-Domain Pitch Shifting x1.40: menaikkan frekuensi dasar (f0) dari 120-140Hz ke kisaran 170-195Hz.
   * 2. Low-cut / Low-shelf filter: membuang resonansi berat dada pria pada 60-200Hz.
   * 3. Formant presence filter: memperkuat frekuensi 2.2kHz dan 4kHz agar feminin, jernih, dan tidak cempreng/kartun.
   * 4. Makeup gain: memastikan output suara keras dan lantang.
   */
  applyFemalePreset() {
    // 1. Pitch Shifter Node: Geser nada sebesar x1.40
    const pitchNode = this.createPitchShifter(1.40);

    // 2. High-Pass filter untuk memangkas getaran dada rendah
    const highpass = this.audioCtx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.setValueAtTime(170, this.audioCtx.currentTime);
    highpass.Q.setValueAtTime(0.7, this.audioCtx.currentTime);

    // 3. Low Shelf Cut pada 250 Hz agar vokal ramping dan bersih
    const lowShelf = this.audioCtx.createBiquadFilter();
    lowShelf.type = 'lowshelf';
    lowShelf.frequency.setValueAtTime(250, this.audioCtx.currentTime);
    lowShelf.gain.setValueAtTime(-3.0, this.audioCtx.currentTime);

    // 4. Formant F2 Peaking Filter (~2200 Hz)
    const f2Filter = this.audioCtx.createBiquadFilter();
    f2Filter.type = 'peaking';
    f2Filter.frequency.setValueAtTime(2200, this.audioCtx.currentTime);
    f2Filter.Q.setValueAtTime(1.8, this.audioCtx.currentTime);
    f2Filter.gain.setValueAtTime(2.5, this.audioCtx.currentTime);

    // 5. Formant Presence Boost (~4000 Hz) untuk artikulasi vokal wanita yang jelas
    const presenceFilter = this.audioCtx.createBiquadFilter();
    presenceFilter.type = 'peaking';
    presenceFilter.frequency.setValueAtTime(4000, this.audioCtx.currentTime);
    presenceFilter.Q.setValueAtTime(1.2, this.audioCtx.currentTime);
    presenceFilter.gain.setValueAtTime(4.5, this.audioCtx.currentTime);

    // 6. High-Shelf (+2 dB pada 10 kHz) untuk hembusan udara (breathiness) alami
    const airFilter = this.audioCtx.createBiquadFilter();
    airFilter.type = 'highshelf';
    airFilter.frequency.setValueAtTime(10000, this.audioCtx.currentTime);
    airFilter.gain.setValueAtTime(2.0, this.audioCtx.currentTime);

    // 7. Makeup Gain Kompensasi Output
    const makeupGain = this.audioCtx.createGain();
    makeupGain.gain.setValueAtTime(1.4, this.audioCtx.currentTime);

    // Hubungkan rantai DSP
    this.presetInputNode.connect(pitchNode);
    pitchNode.connect(highpass);
    highpass.connect(lowShelf);
    lowShelf.connect(f2Filter);
    f2Filter.connect(presenceFilter);
    presenceFilter.connect(airFilter);
    airFilter.connect(makeupGain);
    makeupGain.connect(this.presetOutputNode);

    this.activePresetNodes.push(pitchNode, highpass, lowShelf, f2Filter, presenceFilter, airFilter, makeupGain);
  }

  /**
   * Preset Laki-Laki (Deep Male Formant & Pitch Shifting):
   * 1. Pitch Shifter x0.76: menurunkan frekuensi dasar ke kisaran 85-115Hz.
   * 2. Penguatan resonansi dada (100-250Hz) untuk kesan berwibawa dan dalam.
   */
  applyMalePreset() {
    // 1. Pitch Shifter Node: Turunkan nada ke x0.76
    const pitchNode = this.createPitchShifter(0.76);

    // 2. Resonansi dada (Chest resonance boost)
    const chestFilter = this.audioCtx.createBiquadFilter();
    chestFilter.type = 'peaking';
    chestFilter.frequency.setValueAtTime(120, this.audioCtx.currentTime);
    chestFilter.Q.setValueAtTime(1.5, this.audioCtx.currentTime);
    chestFilter.gain.setValueAtTime(4.0, this.audioCtx.currentTime);

    // 3. Formant Low-Mid boost (~300 Hz)
    const f1Filter = this.audioCtx.createBiquadFilter();
    f1Filter.type = 'peaking';
    f1Filter.frequency.setValueAtTime(300, this.audioCtx.currentTime);
    f1Filter.Q.setValueAtTime(1.8, this.audioCtx.currentTime);
    f1Filter.gain.setValueAtTime(3.0, this.audioCtx.currentTime);

    // 4. Lowpass filter lembut untuk meredam kecerahan berlebih
    const lowpass = this.audioCtx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.setValueAtTime(4500, this.audioCtx.currentTime);

    // 5. Makeup Gain
    const makeupGain = this.audioCtx.createGain();
    makeupGain.gain.setValueAtTime(1.3, this.audioCtx.currentTime);

    // Hubungkan berjenjang
    this.presetInputNode.connect(pitchNode);
    pitchNode.connect(chestFilter);
    chestFilter.connect(f1Filter);
    f1Filter.connect(lowpass);
    lowpass.connect(makeupGain);
    makeupGain.connect(this.presetOutputNode);

    this.activePresetNodes.push(pitchNode, chestFilter, f1Filter, lowpass, makeupGain);
  }

  /**
   * Preset Robot:
   * Menggunakan Ring Modulation (Amplitude Modulation dengan carrier sinus/sawtooth ~45-55 Hz)
   * Ditambah comb filter pendek untuk resonansi logam robotik.
   */
  applyRobotPreset() {
    // 1. Modulator Gain Node
    const ringModGain = this.audioCtx.createGain();
    ringModGain.gain.value = 0.0;

    // 2. Carrier Oscillator (45 Hz - frekuensi sideband robotik optimal)
    this.carrierOscillator = this.audioCtx.createOscillator();
    this.carrierOscillator.type = 'sine';
    this.carrierOscillator.frequency.setValueAtTime(45, this.audioCtx.currentTime);

    // Hubungkan carrier ke gain modulator
    this.carrierOscillator.connect(ringModGain.gain);
    this.carrierOscillator.start();

    // 3. Comb Filter (Delay mikro untuk efek logam)
    const combDelay = this.audioCtx.createDelay();
    combDelay.delayTime.setValueAtTime(0.015, this.audioCtx.currentTime); // 15ms comb
    const combFeedback = this.audioCtx.createGain();
    combFeedback.gain.setValueAtTime(0.65, this.audioCtx.currentTime);

    combDelay.connect(combFeedback);
    combFeedback.connect(combDelay);

    // 4. Bandpass filter pembentuk vokal robot
    const robotFilter = this.audioCtx.createBiquadFilter();
    robotFilter.type = 'bandpass';
    robotFilter.frequency.setValueAtTime(1200, this.audioCtx.currentTime);
    robotFilter.Q.setValueAtTime(1.5, this.audioCtx.currentTime);

    // 5. Makeup Gain agar output robot setara
    const makeupGain = this.audioCtx.createGain();
    makeupGain.gain.setValueAtTime(1.8, this.audioCtx.currentTime);

    // Hubungkan: Input -> ringModGain -> combDelay -> robotFilter -> makeupGain -> Output
    this.presetInputNode.connect(ringModGain);
    ringModGain.connect(combDelay);
    combDelay.connect(robotFilter);
    robotFilter.connect(makeupGain);
    makeupGain.connect(this.presetOutputNode);

    this.activePresetNodes.push(ringModGain, combDelay, combFeedback, robotFilter, makeupGain);
  }

  /**
   * Preset Pak Jokowi (DSP Formant & Pitch Shaping):
   * Karakteristik:
   * - Pitch sedikit dinaikkan halus (x1.04) agar lebih santai dan ringan
   * - Sedikit nasal resonance (~1.8 kHz)
   * - Meredam frekuensi ultra-bass yang berat agar lebih terdengar natural
   * - Dynamics Compressor untuk perataan volume bicara santai.
   */
  applyJokowiPreset() {
    const pitchNode = this.createPitchShifter(1.04);

    const lowCut = this.audioCtx.createBiquadFilter();
    lowCut.type = 'highpass';
    lowCut.frequency.setValueAtTime(130, this.audioCtx.currentTime);

    const nasalFilter = this.audioCtx.createBiquadFilter();
    nasalFilter.type = 'peaking';
    nasalFilter.frequency.setValueAtTime(1850, this.audioCtx.currentTime);
    nasalFilter.Q.setValueAtTime(2.5, this.audioCtx.currentTime);
    nasalFilter.gain.setValueAtTime(6.0, this.audioCtx.currentTime);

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
   * Preset Pak Prabowo (DSP Formant & Pitch Shaping):
   * Karakteristik:
   * - Pitch diturunkan (x0.82) untuk kesan berat, mantap, dan berbobot
   * - Resonansi dada rendah yang tebal (180 Hz - 260 Hz)
   * - Kehadiran vokal berorasi (presence di ~2.9 kHz)
   * - Soft-clipping saturation (WaveShaper tanh) untuk wibawa orasi.
   */
  applyPrabowoPreset() {
    const pitchNode = this.createPitchShifter(0.82);

    const deepChest = this.audioCtx.createBiquadFilter();
    deepChest.type = 'peaking';
    deepChest.frequency.setValueAtTime(190, this.audioCtx.currentTime);
    deepChest.Q.setValueAtTime(1.5, this.audioCtx.currentTime);
    deepChest.gain.setValueAtTime(7.0, this.audioCtx.currentTime);

    const speechPresence = this.audioCtx.createBiquadFilter();
    speechPresence.type = 'peaking';
    speechPresence.frequency.setValueAtTime(2900, this.audioCtx.currentTime);
    speechPresence.Q.setValueAtTime(2.2, this.audioCtx.currentTime);
    speechPresence.gain.setValueAtTime(4.5, this.audioCtx.currentTime);

    const waveShaper = this.audioCtx.createWaveShaper();
    waveShaper.curve = this.createSoftDistortionCurve(12);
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

  /**
   * Membentuk kurva distorsi non-linear lembut (Tanh-like)
   * untuk saturasi ketegasan suara
   */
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
