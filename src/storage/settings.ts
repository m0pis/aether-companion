import type { AppSettings, ChatMessage } from '../types';

const SETTINGS_KEY = 'aether_settings_v1';
const HISTORY_KEY = 'aether_history_v1';

export const PERSONA_PRESETS: Record<string, { name: string; prompt: string }> = {
  chill: {
    name: 'Aether',
    prompt:
      'Ты — живой, остроумный ИИ-напарник на телефоне. Отвечай по-русски, кратко, естественно и по делу, без канцелярита и занудства. Можешь подшучивать, но всегда реально помогай.',
  },
  anime: {
    name: 'Мира',
    prompt:
      'Ты — энергичный и заботливый аниме-компаньон на экране смартфона. Говори по-русски живо, выразительно и кратко (1–3 предложения), как будто общаешься вживую.',
  },
  tactical: {
    name: 'Вектор',
    prompt:
      'Ты — тактический ИИ-ассистент в стиле киберпанк-рации. Отвечай чётко, лаконично и с сухим юмором. Без воды.',
  },
};

export const DEFAULT_SETTINGS: AppSettings = {
  llm: {
    baseUrl: 'https://relay.fast/v1',
    apiKey: '',
    model: 'deepseek-v4.1-flash',
    temperature: 0.8,
    stream: true,
    useNativeHttp: false,
  },
  tts: {
    provider: 'browser',
    muted: false,
    silentLipSync: true,
    localVoiceURI: '',
    geminiApiKey: '',
    geminiBaseUrl: 'https://generativelanguage.googleapis.com',
    geminiModel: 'gemini-2.5-flash-preview-tts',
    geminiVoice: 'Kore',
    geminiStyle: 'Говори живо, естественно и выразительно:',
    openaiBaseUrl: '',
    openaiApiKey: '',
    openaiModel: 'tts-1',
    openaiVoice: 'nova',
    speed: 1.0,
    pitchSemitones: 0,
    fx: 'none',
  },
  persona: {
    name: PERSONA_PRESETS.chill.name,
    systemPrompt: PERSONA_PRESETS.chill.prompt,
    enableEmotions: true,
  },
  ui: {
    bg: 'midnight',
    activeModelId: 'builtin-mascot',
    catalogUrl: './catalog.json',
  },
};

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return structuredClone(DEFAULT_SETTINGS);
    const parsed = JSON.parse(raw);
    return {
      llm: { ...DEFAULT_SETTINGS.llm, ...(parsed.llm ?? {}) },
      tts: { ...DEFAULT_SETTINGS.tts, ...(parsed.tts ?? {}) },
      persona: { ...DEFAULT_SETTINGS.persona, ...(parsed.persona ?? {}) },
      ui: { ...DEFAULT_SETTINGS.ui, ...(parsed.ui ?? {}) },
    };
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export function saveSettings(settings: AppSettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function loadHistory(): ChatMessage[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveHistory(messages: ChatMessage[]): void {
  const trimmed = messages.slice(-40);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(trimmed));
}

export function exportSettingsCode(settings: AppSettings): string {
  const json = JSON.stringify(settings);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return 'AETHER1:' + btoa(binary);
}

export function importSettingsCode(code: string): AppSettings {
  const trimmed = code.trim();
  const payload = trimmed.startsWith('AETHER1:') ? trimmed.slice(8) : trimmed;
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const json = new TextDecoder().decode(bytes);
  const parsed = JSON.parse(json);
  return {
    llm: { ...DEFAULT_SETTINGS.llm, ...(parsed.llm ?? {}) },
    tts: { ...DEFAULT_SETTINGS.tts, ...(parsed.tts ?? {}) },
    persona: { ...DEFAULT_SETTINGS.persona, ...(parsed.persona ?? {}) },
    ui: { ...DEFAULT_SETTINGS.ui, ...(parsed.ui ?? {}) },
  };
}
