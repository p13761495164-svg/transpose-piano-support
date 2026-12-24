/* Salamander Grand Piano recordings: Alexander Holm, CC BY 3.0.
 * Attribution and source: assets/piano/NOTICE.txt. */
(() => {
  const ROOTS = Array.from({ length: 30 }, (_, index) => 21 + index * 3);
  const NAMES = ["C", "Cs", "D", "Ds", "E", "F", "Fs", "G", "Gs", "A", "As", "B"];
  const LEVEL = 1.7;
  const sampleUrl = (midi) => "./assets/piano/" + NAMES[midi % 12] + (Math.floor(midi / 12) - 1) + ".mp3";
  const nearestRoot = (midi) => Math.max(21, Math.min(108, 21 + 3 * Math.round((midi - 21) / 3)));

  class PianoSampler {
    constructor() {
      this.buffers = new Map();
      this.pending = new Map();
      this.retryAfter = new Map();
      this.voices = new Set();
      this.context = null;
      this.nodes = [];
      this.warming = null;
      this.pedalEnabled = true;
    }

    connect(context, destination) {
      if (this.context === context) return;
      this.dispose();
      this.context = context;
      const body = context.createBiquadFilter();
      body.type = "peaking";
      body.frequency.value = 320;
      body.Q.value = 0.8;
      body.gain.value = -1.8;
      const clarity = context.createBiquadFilter();
      clarity.type = "peaking";
      clarity.frequency.value = 1800;
      clarity.Q.value = 0.65;
      clarity.gain.value = 1.2;
      const soften = context.createBiquadFilter();
      soften.type = "lowpass";
      soften.frequency.value = 6500;
      soften.Q.value = 0.55;
      const compressor = context.createDynamicsCompressor();
      compressor.threshold.value = -9;
      compressor.knee.value = 12;
      compressor.ratio.value = 3;
      compressor.attack.value = 0.008;
      compressor.release.value = 0.22;
      const peakGuard = context.createWaveShaper();
      peakGuard.curve = Float32Array.from({ length: 2049 }, (_, i) => {
        const x = i / 1024 - 1;
        const magnitude = Math.abs(x);
        return magnitude <= 0.65 ? x : Math.sign(x) * (0.65 + 0.3 * (1 - Math.exp(-(magnitude - 0.65) / 0.3)));
      });
      peakGuard.oversample = "2x";
      body.connect(clarity);
      clarity.connect(soften);
      soften.connect(compressor);
      // Catch simultaneous hammer transients while the slower compressor settles.
      compressor.connect(peakGuard);
      peakGuard.connect(destination);
      this.input = body;
      this.nodes = [body, clarity, soften, compressor, peakGuard];

      // Short, quiet stereo reflections keep the hammer clear without a long reverb wash.
      [[0.031, -0.65, 0.065], [0.047, 0.65, 0.05], [0.079, 0, 0.025]].forEach(([time, pan, level]) => {
        const delay = context.createDelay(0.1);
        const gain = context.createGain();
        const panner = context.createStereoPanner();
        delay.delayTime.value = time;
        gain.gain.value = level;
        panner.pan.value = pan;
        soften.connect(delay);
        delay.connect(gain);
        gain.connect(panner);
        panner.connect(compressor);
        this.nodes.push(delay, gain, panner);
      });
    }

    async load(root) {
      if (this.buffers.has(root)) return this.buffers.get(root);
      if (this.pending.has(root)) return this.pending.get(root);
      if (!this.context || Date.now() < (this.retryAfter.get(root) || 0)) return null;
      const context = this.context;
      const task = (async () => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12000);
        try {
          const response = await fetch(sampleUrl(root), { signal: controller.signal, cache: "force-cache" });
          if (!response.ok) throw new Error("Piano sample HTTP " + response.status);
          const decoded = await context.decodeAudioData(await response.arrayBuffer());
          // The source files have very long tails. Keep natural attacks and cap mobile RAM.
          const seconds = root < 48 ? 14 : root < 84 ? 12 : 8;
          const length = Math.min(decoded.length, Math.floor(decoded.sampleRate * seconds));
          const buffer = context.createBuffer(decoded.numberOfChannels, length, decoded.sampleRate);
          for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
            buffer.copyToChannel(decoded.getChannelData(channel).subarray(0, length), channel);
          }
          this.buffers.set(root, buffer);
          this.retryAfter.delete(root);
          return buffer;
        } catch (error) {
          this.retryAfter.set(root, Date.now() + 5000);
          return null;
        } finally {
          clearTimeout(timeout);
          this.pending.delete(root);
        }
      })();
      this.pending.set(root, task);
      return task;
    }

    warm() {
      if (!this.context) return Promise.resolve();
      if (this.warming) return this.warming;
      const queue = ROOTS.filter((root) => !this.buffers.has(root)).sort((a, b) => Math.abs(a - 66) - Math.abs(b - 66));
      const worker = async () => { while (queue.length) await this.load(queue.shift()); };
      this.warming = Promise.all([worker(), worker()]).finally(() => { this.warming = null; });
      return this.warming;
    }

    setPedal(enabled) {
      this.pedalEnabled = Boolean(enabled);
      this.voices.forEach((voice) => voice.updatePedal());
    }

    play(midi, when, hold = Infinity) {
      const context = this.context;
      if (!context || context.state === "closed") return null;
      const root = nearestRoot(midi);
      if (!this.buffers.has(root)) void this.load(root);
      const available = [...this.buffers.keys()].sort((a, b) => Math.abs(a - midi) - Math.abs(b - midi));
      const chosen = this.buffers.has(root) ? root : available[0];
      if (chosen === undefined || Math.abs(chosen - midi) > 3) return null;
      const start = Math.max(context.currentTime, when);
      const buffer = this.buffers.get(chosen);
      const rate = Math.pow(2, (midi - chosen) / 12);
      const duration = Math.min(buffer.duration / rate, midi < 48 ? 13.5 : midi < 84 ? 11.5 : 7.5);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = rate;
      const gain = context.createGain();
      const damper = context.createGain();
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(LEVEL, start + 0.003);
      gain.gain.setValueAtTime(LEVEL, start + Math.max(0.004, duration - 0.8));
      gain.gain.linearRampToValueAtTime(0, start + duration);
      source.connect(gain);
      gain.connect(damper);
      damper.connect(this.input);
      source.start(start);
      source.stop(start + duration + 0.01);
      let ended = false;
      let stopped = false;
      let noteOffTime = Infinity;
      let endTime = start + duration;
      const voice = {
        oscs: [],
        startTime: start,
        get endTime() { return endTime; },
        stop: (at = context.currentTime) => {
          if (ended) return;
          stopped = true;
          const time = Math.max(context.currentTime, at);
          // Holding the current envelope avoids a click when stopping a releasing voice.
          if (gain.gain.cancelAndHoldAtTime) gain.gain.cancelAndHoldAtTime(time);
          else {
            gain.gain.cancelScheduledValues(time);
            gain.gain.setValueAtTime(0, time);
          }
          gain.gain.linearRampToValueAtTime(0, time + 0.012);
          source.stop(time + 0.015);
          endTime = time + 0.015;
          this.voices.delete(voice);
        },
        release: (at = context.currentTime) => {
          noteOffTime = Math.max(start, at);
          voice.updatePedal();
        },
        updatePedal: () => {
          if (ended || stopped) return;
          const now = context.currentTime;
          if (this.pedalEnabled && noteOffTime <= now) return;
          const level = damper.gain.value;
          damper.gain.cancelScheduledValues(now);
          damper.gain.setValueAtTime(level, now);
          if (this.pedalEnabled || !Number.isFinite(noteOffTime)) {
            damper.gain.linearRampToValueAtTime(1, now + 0.005);
            endTime = start + duration;
          } else {
            const releaseTime = Math.max(now, noteOffTime);
            damper.gain.setValueAtTime(level, releaseTime);
            damper.gain.linearRampToValueAtTime(0, releaseTime + 0.12);
            endTime = Math.min(start + duration, releaseTime + 0.13);
          }
          source.stop(endTime + 0.01);
        },
      };
      // Existing playback/recording code can stop this voice just like its oscillator voices.
      voice.oscs.push({ stop: voice.stop, release: voice.release });
      source.onended = () => {
        ended = true;
        source.disconnect();
        gain.disconnect();
        damper.disconnect();
        this.voices.delete(voice);
      };
      this.voices.add(voice);
      if (Number.isFinite(hold)) voice.release(start + Math.max(0.12, hold));
      // Imported MIDI queues future notes up front; never steal those as if already sounding.
      if (start <= context.currentTime + 0.02) {
        const sounding = [...this.voices].filter((item) => item.startTime <= context.currentTime + 0.02 && item.endTime > context.currentTime);
        if (sounding.length > 64) sounding[0].stop();
      }
      return voice;
    }

    dispose() {
      this.voices.forEach((voice) => voice.stop());
      this.voices.clear();
      this.nodes.forEach((node) => node.disconnect());
      this.nodes = [];
      this.context = null;
      this.input = null;
    }
  }

  window.PianoSampler = PianoSampler;
})();
