import { CapacitorHttp } from '@capacitor/core';
import type { AppSettings } from '../types';
import { AudioEngine } from './audioEngine';

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function cleanTextForSpeech(text: string): string {
  return text
    .replace(/\[(?:happy|sad|angry|surprised|relaxed|neutral)\]/gi, '')
    .replace(/```[\s\S]*?```/g, 'код')
    .replace(/[*_`#~>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export class SpeechQueue {
  private queue: string[] = [];
  private processing = false;
  private cancelled = false;
  private audio: AudioEngine;
  private getSettings: () => AppSettings;
  private onSpeakingChange?: (speaking: boolean) => void;
  private onError?: (msg: string) => void;

  constructor(
    audio: AudioEngine,
    getSettings: () => AppSettings,
    onSpeakingChange?: (speaking: boolean) => void,
    onError?: (msg: string) => void
  ) {
    this.audio = audio;
    this.getSettings = getSettings;
    this.onSpeakingChange = onSpeakingChange;
    this.onError = onError;
  }

  public enqueue(rawText: string): void {
    const settings = this.getSettings();
    if (settings.tts.provider === 'off' || settings.tts.muted) return;
    const cleaned = cleanTextForSpeech(rawText);
    if (!cleaned) return;
    this.cancelled = false;
    this.queue.push(cleaned);
    if (!this.processing) {
      void this.pump();
    }
  }

  public stop(): void {
    this.cancelled = true;
    this.queue = [];
    this.audio.stop();
    this.onSpeakingChange?.(false);
  }

  private async pump(): Promise<void> {
    this.processing = true;
    this.onSpeakingChange?.(true);

    while (this.queue.length > 0 && !this.cancelled) {
      const sentence = this.queue.shift()!;
      const settings = this.getSettings();
      if (settings.tts.muted || settings.tts.provider === 'off') break;

      try {
        if (settings.tts.provider === 'gemini') {
          await this.speakGemini(sentence, settings);
        } else if (settings.tts.provider === 'openai') {
          await this.speakOpenAI(sentence, settings);
        } else if (settings.tts.provider === 'browser') {
          await this.speakBrowser(sentence, settings);
        }
      } catch (err) {
        if (!this.cancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          this.onError?.(`TTS ошибка: ${msg}`);
        }
      }
    }

    this.processing = false;
    this.onSpeakingChange?.(false);
  }

  private async speakGemini(text: string, settings: AppSettings): Promise<void> {
    const apiKey = settings.tts.geminiApiKey.trim();
    if (!apiKey) throw new Error('Не указан Google API Key для Gemini TTS');

    const base = settings.tts.geminiBaseUrl.replace(/\/+$/, '');
    const model = settings.tts.geminiModel.trim() || 'gemini-2.5-flash-preview-tts';
    const url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const promptText = settings.tts.geminiStyle.trim()
      ? `${settings.tts.geminiStyle.trim()}\n${text}`
      : text;

    const payload = {
      contents: [{ parts: [{ text: promptText }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: settings.tts.geminiVoice || 'Kore',
            },
          },
        },
      },
    };

    let data: any;
    if (settings.llm.useNativeHttp) {
      const res = await CapacitorHttp.post({
        url,
        headers: { 'Content-Type': 'application/json' },
        data: payload,
      });
      if (res.status >= 400) {
        throw new Error(`Gemini HTTP ${res.status}: ${JSON.stringify(res.data).slice(0, 140)}`);
      }
      data = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    } else {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const errTxt = await res.text().catch(() => '');
        throw new Error(`Gemini HTTP ${res.status} ${errTxt.slice(0, 140)}`);
      }
      data = await res.json();
    }

    if (this.cancelled) return;

    const parts: any[] = data?.candidates?.[0]?.content?.parts ?? [];
    const inline = parts.find((p) => p?.inlineData?.data)?.inlineData;
    if (!inline?.data) {
      throw new Error('Gemini не вернул аудио-данные');
    }

    const mime: string = inline.mimeType || 'audio/L16;codec=pcm;rate=24000';
    const bytes = base64ToUint8Array(inline.data);

    let buffer: AudioBuffer;
    if (/pcm|L16/i.test(mime)) {
      const rateMatch = /rate=(\d+)/i.exec(mime);
      const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
      buffer = this.audio.pcm16ToAudioBuffer(bytes, sampleRate);
    } else {
      buffer = await this.audio.decodeAudioBytes(bytes.buffer as ArrayBuffer);
    }

    if (this.cancelled) return;

    await this.audio.playBuffer(buffer, {
      speed: settings.tts.speed,
      pitchSemitones: settings.tts.pitchSemitones,
      fx: settings.tts.fx,
    });
  }

  private async speakOpenAI(text: string, settings: AppSettings): Promise<void> {
    const base = (settings.tts.openaiBaseUrl.trim() || settings.llm.baseUrl).replace(/\/+$/, '');
    const key = settings.tts.openaiApiKey.trim() || settings.llm.apiKey.trim();
    if (!base) throw new Error('Не указан Base URL для TTS');

    const res = await fetch(`${base}/audio/speech`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({
        model: settings.tts.openaiModel.trim() || 'tts-1',
        voice: settings.tts.openaiVoice.trim() || 'nova',
        input: text,
        response_format: 'mp3',
      }),
    });

    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new Error(`OpenAI TTS HTTP ${res.status} ${errTxt.slice(0, 140)}`);
    }

    const arr = await res.arrayBuffer();
    if (this.cancelled) return;

    const buffer = await this.audio.decodeAudioBytes(arr);
    await this.audio.playBuffer(buffer, {
      speed: settings.tts.speed,
      pitchSemitones: settings.tts.pitchSemitones,
      fx: settings.tts.fx,
    });
  }

  private speakBrowser(text: string, settings: AppSettings): Promise<void> {
    return new Promise((resolve) => {
      if (!('speechSynthesis' in window)) {
        resolve();
        return;
      }
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = /[а-яё]/i.test(text) ? 'ru-RU' : 'en-US';
      utter.rate = Math.max(0.5, Math.min(2, settings.tts.speed));
      utter.pitch = Math.max(0.5, Math.min(2, 1 + settings.tts.pitchSemitones * 0.08));

      utter.onstart = () => this.audio.setSyntheticSpeaking(true);
      utter.onend = () => {
        this.audio.setSyntheticSpeaking(false);
        resolve();
      };
      utter.onerror = () => {
        this.audio.setSyntheticSpeaking(false);
        resolve();
      };
      window.speechSynthesis.speak(utter);
    });
  }
}
