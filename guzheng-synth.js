// Procedural plucked-string voice. No recordings from the reference video are embedded.
(() => {
  const PARTIALS = [1, 2.001, 3.004, 4.009, 5.017, 6.028, 7.042, 8.06];
  const LEVELS = [1, 0.52, 0.24, 0.3, 0.12, 0.1, 0.055, 0.035];

  class GuzhengSynth {
    constructor() {
      this.context = null;
      this.nodes = [];
      this.voices = new Set();
      this.stroke = 0;
    }

    connect(context, destination) {
      if (this.context === context) return;
      this.dispose();
      this.context = context;
      const body = context.createBiquadFilter();
      body.type = "peaking";
      body.frequency.value = 720;
      body.Q.value = 0.8;
      body.gain.value = 1.8;
      const compressor = context.createDynamicsCompressor();
      compressor.threshold.value = -12;
      compressor.knee.value = 9;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.12;
      const guard = context.createWaveShaper();
      guard.curve = Float32Array.from({ length: 2049 }, (_, index) => {
        const x = index / 1024 - 1;
        return 0.9 * Math.tanh(x / 0.9);
      });
      guard.oversample = "2x";
      body.connect(compressor);
      compressor.connect(guard);
      guard.connect(destination);
      this.input = body;
      this.nodes = [body, compressor, guard];
      [[0.023, 0.055], [0.041, 0.035]].forEach(([seconds, level]) => {
        const delay = context.createDelay(0.1);
        const gain = context.createGain();
        delay.delayTime.value = seconds;
        gain.gain.value = level;
        body.connect(delay);
        delay.connect(gain);
        gain.connect(compressor);
        this.nodes.push(delay, gain);
      });
      this.noise = context.createBuffer(1, Math.ceil(context.sampleRate * 0.025), context.sampleRate);
      const samples = this.noise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() * 2 - 1) * (1 - i / samples.length);
    }

    play(midi, when, tremolo = false) {
      const context = this.context;
      if (!context || context.state === "closed") return null;
      const start = Math.max(context.currentTime, when);
      const duration = Math.max(2.2, Math.min(5.4, 4.4 * Math.pow(2, (60 - midi) / 36)));
      const frequency = 440 * Math.pow(2, (midi - 69) / 12);
      const strength = tremolo ? (++this.stroke % 2 ? 0.7 : 0.77) : 1;
      const master = context.createGain();
      master.gain.setValueAtTime(1, start);
      master.connect(this.input);
      const nodes = [master];
      const sources = [];
      PARTIALS.forEach((partial, index) => {
        if (frequency * partial >= context.sampleRate * 0.45) return;
        const osc = context.createOscillator();
        const gain = context.createGain();
        const level = LEVELS[index] * 0.3 * strength;
        const tail = duration / (1 + index * 0.48);
        osc.frequency.value = frequency * partial;
        osc.detune.setValueAtTime(index === 0 ? 6 : 3, start);
        osc.detune.exponentialRampToValueAtTime(0.01, start + 0.07);
        gain.gain.setValueAtTime(0.00001, start);
        gain.gain.linearRampToValueAtTime(level, start + 0.0025);
        gain.gain.exponentialRampToValueAtTime(level * 0.48, start + 0.09);
        gain.gain.exponentialRampToValueAtTime(0.00001, start + tail);
        osc.connect(gain);
        gain.connect(master);
        osc.start(start);
        osc.stop(start + duration + 0.02);
        sources.push(osc);
        nodes.push(osc, gain);
      });
      const nail = context.createBufferSource();
      const nailFilter = context.createBiquadFilter();
      const nailGain = context.createGain();
      nail.buffer = this.noise;
      nailFilter.type = "bandpass";
      nailFilter.frequency.value = Math.min(6500, frequency * 7);
      nailFilter.Q.value = 0.7;
      nailGain.gain.setValueAtTime(0.045 * strength, start);
      nailGain.gain.exponentialRampToValueAtTime(0.00001, start + 0.02);
      nail.connect(nailFilter);
      nailFilter.connect(nailGain);
      nailGain.connect(master);
      nail.start(start);
      nail.stop(start + 0.025);
      sources.push(nail);
      nodes.push(nail, nailFilter, nailGain);
      let stopped = false;
      let endTime = start + duration;
      const voice = {
        startTime: start,
        get endTime() { return endTime; },
        stop: (at = context.currentTime) => {
          if (stopped) return;
          stopped = true;
          const time = Math.max(context.currentTime, at);
          master.gain.cancelScheduledValues(time);
          master.gain.setValueAtTime(1, time);
          master.gain.linearRampToValueAtTime(0, time + 0.025);
          sources.forEach(source => { try { source.stop(time + 0.03); } catch {} });
          endTime = time + 0.03;
          this.voices.delete(voice);
        },
      };
      voice.oscs = [{ stop: voice.stop }];
      sources[0].onended = () => {
        stopped = true;
        nodes.forEach(node => node.disconnect());
        this.voices.delete(voice);
      };
      this.voices.add(voice);
      // Keep rapid strokes overlapping, but bound live mobile polyphony without stealing queued MIDI.
      const sounding = [...this.voices].filter(item => item.startTime <= context.currentTime + 0.02 && item.endTime > context.currentTime);
      if (start <= context.currentTime + 0.02 && sounding.length > 32) sounding[0].stop();
      return voice;
    }

    dispose() {
      this.voices.forEach(voice => voice.stop());
      this.voices.clear();
      this.nodes.forEach(node => node.disconnect());
      this.nodes = [];
      this.context = null;
      this.input = null;
      this.noise = null;
    }
  }

  window.GuzhengSynth = GuzhengSynth;
})();
