import type { LipSyncMetrics, VoiceFxPreset } from '../types';

export interface PlayOptions {
  speed: number;
  pitchSemitones: number;
  fx: VoiceFxPreset;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private freqData: Parameters<AnalyserNode['getByteFrequencyData']>[0] | null = null;
  private timeData: Parameters<AnalyserNode['getByteTimeDomainData']>[0] | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private syntheticSpeaking = false;
  private syntheticPhase = 0;
  private muted = false;

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) this.stop();
  }

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.55;
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
      this.timeData = new Uint8Array(this.analyser.fftSize);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  /**
   * Decodes raw 16-bit signed little-endian PCM (used by Gemini TTS: audio/L16;rate=24000)
   */
  public pcm16ToAudioBuffer(pcmBytes: Uint8Array, sampleRate = 24000): AudioBuffer {
    const ctx = this.ensureContext();
    const sampleCount = Math.floor(pcmBytes.byteLength / 2);
    const buffer = ctx.createBuffer(1, sampleCount, sampleRate);
    const channel = buffer.getChannelData(0);
    const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);
    for (let i = 0; i < sampleCount; i++) {
      channel[i] = view.getInt16(i * 2, true) / 32768;
    }
    return buffer;
  }

  public async decodeAudioBytes(bytes: ArrayBuffer): Promise<AudioBuffer> {
    const ctx = this.ensureContext();
    return await ctx.decodeAudioData(bytes.slice(0));
  }

  public playBuffer(buffer: AudioBuffer, opts: PlayOptions): Promise<void> {
    if (this.muted) return Promise.resolve();
    const ctx = this.ensureContext();
    this.stop();

    return new Promise((resolve) => {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = Math.max(0.5, Math.min(2.0, opts.speed));
      if ('detune' in source) {
        source.detune.value = opts.pitchSemitones * 100;
      }

      const analyser = this.analyser!;
      const masterGain = ctx.createGain();
      masterGain.gain.value = 1.0;

      let tail: AudioNode = source;

      if (opts.fx === 'anime') {
        const highShelf = ctx.createBiquadFilter();
        highShelf.type = 'highshelf';
        highShelf.frequency.value = 3200;
        highShelf.gain.value = 5.5;
        tail.connect(highShelf);
        tail = highShelf;
      } else if (opts.fx === 'radio') {
        const bandpass = ctx.createBiquadFilter();
        bandpass.type = 'bandpass';
        bandpass.frequency.value = 1650;
        bandpass.Q.value = 1.3;

        const shaper = ctx.createWaveShaper();
        const curve = new Float32Array(256);
        for (let i = 0; i < 256; i++) {
          const x = (i * 2) / 256 - 1;
          curve[i] = ((3 + 12) * x * 20 * (Math.PI / 180)) / (Math.PI + 12 * Math.abs(x));
        }
        shaper.curve = curve;

        tail.connect(bandpass);
        bandpass.connect(shaper);
        tail = shaper;
      } else if (opts.fx === 'echo') {
        const delay = ctx.createDelay(0.5);
        delay.delayTime.value = 0.14;
        const fb = ctx.createGain();
        fb.gain.value = 0.28;
        const wet = ctx.createGain();
        wet.gain.value = 0.35;

        tail.connect(delay);
        delay.connect(fb);
        fb.connect(delay);
        delay.connect(wet);
        wet.connect(analyser);
      }

      tail.connect(analyser);
      analyser.connect(masterGain);
      masterGain.connect(ctx.destination);

      this.activeSource = source;
      source.onended = () => {
        if (this.activeSource === source) {
          this.activeSource = null;
        }
        try {
          source.disconnect();
        } catch {
          // ignore
        }
        resolve();
      };
      source.start(0);
    });
  }

  public setSyntheticSpeaking(active: boolean): void {
    this.syntheticSpeaking = active;
  }

  public stop(): void {
    this.syntheticSpeaking = false;
    if (this.activeSource) {
      try {
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {
        // ignore
      }
      this.activeSource = null;
    }
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }

  public isSpeaking(): boolean {
    return this.activeSource !== null || this.syntheticSpeaking;
  }

  public getLipSyncMetrics(dt: number): LipSyncMetrics {
    if (this.syntheticSpeaking) {
      this.syntheticPhase += dt * 16;
      const v = Math.max(0, Math.sin(this.syntheticPhase) * 0.45 + Math.sin(this.syntheticPhase * 2.3) * 0.25 + 0.35);
      return { volume: Math.min(1, v), low: v * 0.8, mid: v, high: v * 0.5 };
    }

    if (!this.activeSource || !this.analyser || !this.timeData || !this.freqData) {
      return { volume: 0, low: 0, mid: 0, high: 0 };
    }

    this.analyser.getByteTimeDomainData(this.timeData);
    this.analyser.getByteFrequencyData(this.freqData);

    let sumSq = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const centered = (this.timeData[i] - 128) / 128;
      sumSq += centered * centered;
    }
    const rms = Math.sqrt(sumSq / this.timeData.length);
    const volume = Math.min(1, Math.max(0, (rms - 0.015) * 4.5));

    const n = this.freqData.length;
    const avgRange = (start: number, end: number) => {
      let sum = 0;
      const count = Math.max(1, end - start);
      for (let i = start; i < end; i++) sum += this.freqData![i];
      return Math.min(1, (sum / (count * 255)) * 1.8);
    };

    return {
      volume,
      low: avgRange(1, Math.floor(n * 0.14)),
      mid: avgRange(Math.floor(n * 0.14), Math.floor(n * 0.4)),
      high: avgRange(Math.floor(n * 0.4), Math.floor(n * 0.75)),
    };
  }
}
