// Owner-supplied isolated notes, approved in the local preview on 2026-12-25.
// Keep the existing GuzhengSynth API for keyboard, MIDI and tremolo callers.
(() => {
  const SAMPLES = [
    { midi: 62, cents: 1.095 }, { midi: 64, cents: 1.56 },
    { midi: 66, cents: 1.507 }, { midi: 69, cents: 6.78 },
    { midi: 71, cents: -3.444 }, { midi: 74, cents: -0.812 },
    { midi: 76, cents: 3.146 }, { midi: 78, cents: 3.927 },
    { midi: 81, cents: 0.434 },
  ];
  const SAMPLE_BASE = new URL("./assets/guzheng/v1/", document.currentScript.src);
  const nearest = (midi, samples = SAMPLES) => samples.reduce((closest, sample) =>
    Math.abs(sample.midi - midi) < Math.abs(closest.midi - midi) ? sample : closest);

  class GuzhengSynth {
    constructor() {
      this.context = null;
      this.nodes = [];
      this.buffers = new Map();
      this.pending = new Map();
      this.retryAfter = new Map();
      this.controllers = new Set();
      this.voices = new Set();
      this.generation = 0;
      this.warming = null;
      this.stroke = 0;
    }

    connect(context, destination) {
      if (this.context === context) return;
      this.dispose();
      this.context = context;
      const output = context.createGain();
      output.gain.value = 0.85;
      const limiter = context.createDynamicsCompressor();
      limiter.threshold.value = -5;
      limiter.knee.value = 4;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.12;
      const guard = context.createWaveShaper();
      guard.curve = Float32Array.from({ length: 4097 }, (_, index) => {
        const value = index / 2048 - 1;
        const magnitude = Math.abs(value);
        return magnitude <= 0.85 ? value : Math.sign(value) * (0.85 + 0.11 * Math.tanh((magnitude - 0.85) / 0.11));
      });
      guard.oversample = "2x";
      output.connect(limiter);
      limiter.connect(guard);
      guard.connect(destination);
      this.input = output;
      this.nodes = [output, limiter, guard];
    }

    async load(root) {
      if (this.buffers.has(root)) return this.buffers.get(root);
      if (this.pending.has(root)) return this.pending.get(root);
      if (!this.context || Date.now() < (this.retryAfter.get(root) || 0)) return null;
      const context = this.context;
      const generation = this.generation;
      const controller = new AbortController();
      this.controllers.add(controller);
      const timeout = setTimeout(() => controller.abort(), 12000);
      const task = (async () => {
        try {
          const response = await fetch(new URL(root + ".wav", SAMPLE_BASE), { signal: controller.signal, cache: "force-cache" });
          if (!response.ok) throw new Error("Guzheng sample HTTP " + response.status);
          const data = await response.arrayBuffer();
          if (generation !== this.generation) return null;
          const buffer = await context.decodeAudioData(data);
          if (generation !== this.generation) return null;
          this.buffers.set(root, buffer);
          this.retryAfter.delete(root);
          return buffer;
        } catch (error) {
          if (generation === this.generation) this.retryAfter.set(root, Date.now() + 5000);
          return null;
        } finally {
          clearTimeout(timeout);
          this.controllers.delete(controller);
          if (this.pending.get(root) === task) this.pending.delete(root);
        }
      })();
      this.pending.set(root, task);
      return task;
    }

    warm() {
      if (!this.context) return Promise.resolve();
      if (this.warming) return this.warming;
      const generation = this.generation;
      const queue = SAMPLES.filter(sample => !this.buffers.has(sample.midi))
        .sort((a, b) => Math.abs(a.midi - 66) - Math.abs(b.midi - 66));
      const worker = async () => {
        while (queue.length && generation === this.generation) await this.load(queue.shift().midi);
      };
      this.warming = Promise.all([worker(), worker()]).finally(() => {
        if (generation === this.generation) this.warming = null;
      });
      return this.warming;
    }

    play(midi, when, tremolo = false, pitchBend = 0) {
      const context = this.context;
      if (!context || context.state === "closed") return null;
      const preferred = nearest(midi);
      if (!this.buffers.has(preferred.midi)) void this.load(preferred.midi);
      const available = SAMPLES.filter(sample => this.buffers.has(sample.midi));
      if (!available.length) return null;
      const sample = nearest(midi, available);
      const buffer = this.buffers.get(sample.midi);
      const rate = Math.pow(2, (midi - sample.midi - sample.cents / 100) / 12);
      const start = Math.max(context.currentTime, when);
      // A downward bend slows the sample; leave room for its full tail, within the same eight-second cap.
      const longestTail = buffer.duration / rate * Math.pow(2, 3 / 12);
      const duration = Math.min(longestTail, 8);
      const capped = duration < longestTail;
      const strength = tremolo ? (++this.stroke % 2 ? 0.7 : 0.77) : 1;
      const source = context.createBufferSource();
      const gain = context.createGain();
      source.buffer = buffer;
      source.playbackRate.value = rate;
      source.detune.value = Math.max(-3, Math.min(3, Number(pitchBend) || 0)) * 100;
      gain.gain.setValueAtTime(strength, start);
      // Only very low transpositions need an extra tail cap; original attacks stay untouched.
      if (capped) {
        gain.gain.setValueAtTime(strength, start + duration - 0.16);
        gain.gain.linearRampToValueAtTime(0, start + duration);
      }
      source.connect(gain);
      gain.connect(this.input);
      let stopped = false;
      let endTime = start + duration;
      const voice = {
        startTime: start,
        get endTime() { return endTime; },
        get ended() { return stopped || context.currentTime >= endTime; },
        setPitchBend: (semitones, relaxing = false) => {
          if (stopped || !Number.isFinite(semitones)) return;
          const cents = Math.max(-3, Math.min(3, semitones)) * 100;
          source.detune.setTargetAtTime(cents, context.currentTime, relaxing ? 0.045 : 0.018);
        },
        holdPitchBend: () => {
          if (stopped) return;
          const pitch = source.detune;
          const time = context.currentTime;
          const cents = pitch.value;
          pitch.cancelScheduledValues(time);
          pitch.setValueAtTime(cents, time);
        },
        stop: (at = context.currentTime) => {
          if (stopped) return;
          stopped = true;
          const time = Math.max(context.currentTime, at);
          if (gain.gain.cancelAndHoldAtTime) gain.gain.cancelAndHoldAtTime(time);
          else {
            const level = capped ? strength * Math.max(0, Math.min(1, (start + duration - time) / 0.16)) : strength;
            gain.gain.cancelScheduledValues(time);
            gain.gain.setValueAtTime(level, time);
          }
          gain.gain.linearRampToValueAtTime(0, time + 0.025);
          try { source.stop(time + 0.03); } catch {}
          endTime = time + 0.03;
          this.voices.delete(voice);
        },
      };
      voice.oscs = [{ stop: voice.stop }];
      source.onended = () => {
        stopped = true;
        source.disconnect();
        gain.disconnect();
        this.voices.delete(voice);
      };
      this.voices.add(voice);
      source.start(start);
      source.stop(start + duration + 0.01);
      // Allow overlapping strokes and both rows, without stealing future imported MIDI notes.
      const sounding = [...this.voices].filter(item => item.startTime <= context.currentTime + 0.02 && item.endTime > context.currentTime);
      if (start <= context.currentTime + 0.02 && sounding.length > 32) sounding[0].stop();
      return voice;
    }

    dispose() {
      this.generation++;
      this.controllers.forEach(controller => controller.abort());
      this.controllers.clear();
      this.pending.clear();
      this.retryAfter.clear();
      this.warming = null;
      this.voices.forEach(voice => voice.stop());
      this.voices.clear();
      this.nodes.forEach(node => node.disconnect());
      this.nodes = [];
      this.context = null;
      this.input = null;
      // AudioBuffers can be reused by a replacement context after iOS audio interruption.
    }
  }

  window.GuzhengSynth = GuzhengSynth;
})();
