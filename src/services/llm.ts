import { CapacitorHttp } from '@capacitor/core';
import type { AppSettings, ChatMessage, EmotionTag, GestureTag } from '../types';

const ACTION_INSTRUCTION =
  'Ты управляешь своим 3D-аватаром в реальном времени! Вставляй в текст теги эмоций и жестов по смыслу, чтобы живо реагировать:\n' +
  'Эмоции: [happy], [sad], [angry], [surprised], [relaxed], [neutral]\n' +
  'Жесты: [wave] (помахать), [nod] (кивнуть), [shake] (покачать головой), [think] (задуматься), [cheer] (порадоваться), [shy] (смутиться), [shrug] (пожать плечами), [bow] (поклониться), [tilt] (наклонить голову).\n' +
  'Пример: "[happy][wave] Привет! [tilt] Чем сегодня займёмся?" Используй 1–3 тега на ответ и никогда не объясняй их.';

const EMOTIONS = new Set<EmotionTag>(['happy', 'sad', 'angry', 'surprised', 'relaxed', 'neutral']);
const GESTURES = new Set<GestureTag>(['wave', 'nod', 'shake', 'think', 'cheer', 'shy', 'shrug', 'bow', 'tilt']);
const ANY_TAG_RE = /\[([a-z]+)\]/gi;

export interface StreamCallbacks {
  onDelta: (cleanDelta: string, fullCleanText: string) => void;
  onSentence: (sentence: string) => void;
  onEmotion: (emotion: EmotionTag) => void;
  onGesture: (gesture: GestureTag) => void;
}

export async function fetchAvailableModels(settings: AppSettings): Promise<string[]> {
  const base = settings.llm.baseUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = {};
  if (settings.llm.apiKey.trim()) {
    headers.Authorization = `Bearer ${settings.llm.apiKey.trim()}`;
  }

  let data: any;
  if (settings.llm.useNativeHttp) {
    const res = await CapacitorHttp.get({ url: `${base}/models`, headers });
    if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
    data = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
  } else {
    const res = await fetch(`${base}/models`, { headers });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  }

  const list = Array.isArray(data?.data) ? data.data : [];
  return list
    .map((m: any) => (typeof m?.id === 'string' ? m.id : ''))
    .filter(Boolean)
    .sort();
}

export async function sendChatCompletion(
  settings: AppSettings,
  history: ChatMessage[],
  callbacks: StreamCallbacks,
  signal: AbortSignal
): Promise<string> {
  const base = settings.llm.baseUrl.replace(/\/+$/, '');
  if (!base) throw new Error('Укажи Base URL провайдера в настройках');

  const systemContent = settings.persona.enableEmotions
    ? `${settings.persona.systemPrompt}\n\n${ACTION_INSTRUCTION}`
    : settings.persona.systemPrompt;

  const messages: ChatMessage[] = [
    { role: 'system', content: systemContent },
    ...history.slice(-20),
  ];

  const useStream = settings.llm.stream && !settings.llm.useNativeHttp;

  const body = {
    model: settings.llm.model.trim() || 'gpt-4o-mini',
    messages,
    temperature: settings.llm.temperature,
    stream: useStream,
  };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (settings.llm.apiKey.trim()) {
    headers.Authorization = `Bearer ${settings.llm.apiKey.trim()}`;
  }

  let pendingTagBuf = '';
  let cleanFull = '';
  let sentenceBuf = '';

  const emitClean = (cleaned: string) => {
    if (!cleaned) return;
    cleanFull += cleaned;
    sentenceBuf += cleaned;
    callbacks.onDelta(cleaned, cleanFull.trimStart());

    const sentenceMatch = sentenceBuf.match(/^([\s\S]*?[.!?…\n]+)(?:\s+|$)([\s\S]*)$/);
    if (sentenceMatch && sentenceMatch[1].trim().length >= 8) {
      callbacks.onSentence(sentenceMatch[1].trim());
      sentenceBuf = sentenceMatch[2] || '';
    }
  };

  const extractTags = (text: string): string => {
    return text.replace(ANY_TAG_RE, (full, word: string) => {
      const tag = word.toLowerCase();
      if (EMOTIONS.has(tag as EmotionTag)) {
        callbacks.onEmotion(tag as EmotionTag);
        return '';
      }
      if (GESTURES.has(tag as GestureTag)) {
        callbacks.onGesture(tag as GestureTag);
        return '';
      }
      return full;
    });
  };

  const processRawChunk = (delta: string) => {
    pendingTagBuf += delta;

    // Hold back an incomplete trailing "[..." tag up to 16 chars so tags never flicker on screen
    const lastOpen = pendingTagBuf.lastIndexOf('[');
    const lastClose = pendingTagBuf.lastIndexOf(']');
    let ready = pendingTagBuf;
    if (lastOpen > lastClose && pendingTagBuf.length - lastOpen <= 16) {
      ready = pendingTagBuf.slice(0, lastOpen);
      pendingTagBuf = pendingTagBuf.slice(lastOpen);
    } else {
      pendingTagBuf = '';
    }

    if (ready) {
      emitClean(extractTags(ready));
    }
  };

  const flushRemaining = () => {
    if (pendingTagBuf) {
      emitClean(extractTags(pendingTagBuf));
      pendingTagBuf = '';
    }
    if (sentenceBuf.trim()) {
      callbacks.onSentence(sentenceBuf.trim());
      sentenceBuf = '';
    }
    return cleanFull.trim();
  };

  if (settings.llm.useNativeHttp) {
    const res = await CapacitorHttp.post({
      url: `${base}/chat/completions`,
      headers,
      data: body,
    });
    if (res.status >= 400) {
      throw new Error(`API HTTP ${res.status}: ${JSON.stringify(res.data).slice(0, 160)}`);
    }
    const data = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    const text: string = data?.choices?.[0]?.message?.content ?? '';
    processRawChunk(text);
    return flushRemaining();
  }

  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`API HTTP ${res.status} ${errText.slice(0, 160)}`);
  }

  if (!useStream || !res.body) {
    const data = await res.json();
    const text: string = data?.choices?.[0]?.message?.content ?? '';
    processRawChunk(text);
    return flushRemaining();
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let sseBuffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    sseBuffer += decoder.decode(value, { stream: true });

    const lines = sseBuffer.split(/\r?\n/);
    sseBuffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;

      try {
        const parsed = JSON.parse(payload);
        const delta: string = parsed?.choices?.[0]?.delta?.content ?? '';
        if (delta) {
          processRawChunk(delta);
        }
      } catch {
        // ignore partial json
      }
    }
  }

  return flushRemaining();
}
