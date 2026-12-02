import { CapacitorHttp } from '@capacitor/core';
import type { AppSettings, ChatMessage, EmotionTag } from '../types';

const EMOTION_INSTRUCTION =
  'В самом начале ответа (и при смене настроения) можешь поставить один тег эмоции из списка: [happy], [sad], [angry], [surprised], [relaxed], [neutral]. Не объясняй эти теги.';

const EMOTION_RE = /\[(happy|sad|angry|surprised|relaxed|neutral)\]/gi;

export interface StreamCallbacks {
  onDelta: (cleanDelta: string, fullCleanText: string) => void;
  onSentence: (sentence: string) => void;
  onEmotion: (emotion: EmotionTag) => void;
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
    ? `${settings.persona.systemPrompt}\n\n${EMOTION_INSTRUCTION}`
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

  let rawBuffer = '';
  let cleanFull = '';
  let sentenceBuf = '';

  const processRawChunk = (delta: string) => {
    rawBuffer += delta;
    let match: RegExpExecArray | null;
    EMOTION_RE.lastIndex = 0;
    while ((match = EMOTION_RE.exec(delta)) !== null) {
      callbacks.onEmotion(match[1].toLowerCase() as EmotionTag);
    }

    const cleaned = delta.replace(EMOTION_RE, '');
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

  const flushRemaining = () => {
    const finalClean = rawBuffer.replace(EMOTION_RE, '').trim();
    if (sentenceBuf.trim()) {
      callbacks.onSentence(sentenceBuf.trim());
      sentenceBuf = '';
    }
    return finalClean;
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
