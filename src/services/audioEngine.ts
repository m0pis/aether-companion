import type { LipSyncMetrics, VoiceFxPreset } from '../types';

export interface PlayOptions {
  speed: number;
  pitchSemitones: number;
  fx: VoiceFxPreset;
}

interface TextPulse {
  vol: number;
  low: number;
  mid: number;
  high: number;
  dur: number;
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

  // Text-driven silent lip-sync queue (works without any TTS audio)
  private textQueue: TextPulse[] = [];
  private textPulseElapsed = 0;
  private smoothLip: LipSyncMetrics = { volume: 0, low: 0, mid: 0, high: 0 };

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) this.stopAudioOnly();
  }

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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
   * Feeds streamed Russian/English text into a syllable lip-sync queue so the avatar
   * moves its mouth & gestures naturally even when TTS audio is disabled or muted.
   */
  public feedTextLipSync(text: string): void {
    const clean = text.toLowerCase();
    // Cap queue length so very long texts don't keep moving lips forever after streaming finishes
    if (this.textQueue.length > 90) return;

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (/[аяa]/.test(ch)) {
        this.textQueue.push({ vol: 0.88, low: 0.45, mid: 0.85, high: 0.25, dur: 0.085 });
      } else if (/[оёуюou]/.test(ch)) {
        this.textQueue.push({ vol: 0.78, low: 0.92, mid: 0.45, high: 0.15, dur: 0.085 });
      } else if (/[иыеэiey]/.test(ch)) {
        this.textQueue.push({ vol: 0.68, low: 0.2, mid: 0.55, high: 0.9, dur: 0.075 });
      } else if (/[.,!?;:\n—]/.test(ch)) {
        this.textQueue.push({ vol: 0, low: 0, mid: 0, high: 0, dur: 0.14 });
      } else if (/\s/.test(ch)) {
        this.textQueue.push({ vol: 0.04, low: 0, mid: 0, high: 0, dur: 0.04 });
      } else if (/[а-яa-z0-9]/.test(ch)) {
        this.textQueue.push({ vol: 0.26, low: 0.2, mid: 0.3, high: 0.2, dur: 0.045 });
      }
    }
  }

  public clearTextLipSync(): void {
    this.textQueue = [];
    this.textPulseElapsed = 0;
  }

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
    this.stopAudioOnly();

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
    if (!active) {
      this.clearTextLipSync();
    }
  }

  private stopAudioOnly(): void {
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

  public stop(): void {
    this.stopAudioOnly();
    this.clearTextLipSync();
  }

  public isSpeaking(): boolean {
    return this.activeSource !== null || this.syntheticSpeaking || this.textQueue.length > 0;
  }

  private lerpLip(target: LipSyncMetrics, dt: number): LipSyncMetrics {
    const k = 1 - Math.exp(-20 * dt);
    this.smoothLip.volume += (target.volume - this.smoothLip.volume) * k;
    this.smoothLip.low += (target.low - this.smoothLip.low) * k;
    this.smoothLip.mid += (target.mid - this.smoothLip.mid) * k;
    this.smoothLip.high += (target.high - this.smoothLip.high) * k;
    return { ...this.smoothLip };
  }

  public getLipSyncMetrics(dt: number): LipSyncMetrics {
    // 1. Real Web Audio playback (Gemini / OpenAI TTS)
    if (this.activeSource && this.analyser && this.timeData && this.freqData) {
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

      return this.lerpLip(
        {
          volume,
          low: avgRange(1, Math.floor(n * 0.14)),
          mid: avgRange(Math.floor(n * 0.14), Math.floor(n * 0.4)),
          high: avgRange(Math.floor(n * 0.4), Math.floor(n * 0.75)),
        },
        dt
      );
    }

    // 2. Text-driven syllable lip-sync (both for soundless mode and local TTS!)
    if (this.textQueue.length > 0) {
      this.textPulseElapsed += dt;
      while (this.textQueue.length > 0 && this.textPulseElapsed >= this.textQueue[0].dur) {
        this.textPulseElapsed -= this.textQueue[0].dur;
        this.textQueue.shift();
      }
      if (this.textQueue.length > 0) {
        const p = this.textQueue[0];
        return this.lerpLip({ volume: p.vol, low: p.low, mid: p.mid, high: p.high }, dt);
      }
    }

    // 3. Fallback synthetic speech rhythm (if local TTS is still speaking after text queue ended)
    if (this.syntheticSpeaking) {
      this.syntheticPhase += dt * 15;
      const v = Math.max(
        0,
        Math.sin(this.syntheticPhase) * 0.42 + Math.sin(this.syntheticPhase * 2.3) * 0.24 + 0.34
      );
      return this.lerpLip({ volume: Math.min(1, v), low: v * 0.75, mid: v, high: v * 0.55 }, dt);
    }

    return this.lerpLip({ volume: 0, low: 0, mid: 0, high: 0 }, dt);
  }
}
