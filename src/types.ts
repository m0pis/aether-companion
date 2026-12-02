export type AvatarType = 'mascot' | 'vrm' | 'spine';
export type EmotionTag = 'neutral' | 'happy' | 'sad' | 'angry' | 'surprised' | 'relaxed';
export type GestureTag = 'wave' | 'nod' | 'shake' | 'think' | 'cheer' | 'shy' | 'shrug' | 'bow' | 'tilt';
export type TtsProvider = 'gemini' | 'openai' | 'browser' | 'off';
export type VoiceFxPreset = 'none' | 'anime' | 'radio' | 'echo';
export type StageBgPreset = 'midnight' | 'obsidian' | 'sunset' | 'emerald';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface StoredModel {
  id: string;
  name: string;
  type: 'vrm' | 'spine';
  size: number;
  addedAt: number;
  blob: Blob;
}

export interface CatalogModel {
  id: string;
  name: string;
  type: 'vrm' | 'spine';
  description?: string;
  url: string;
  sizeHint?: string;
}

export interface LocalVoiceOption {
  index: number;
  name: string;
  lang: string;
  voiceURI: string;
}

export interface AppSettings {
  llm: {
    baseUrl: string;
    apiKey: string;
    model: string;
    temperature: number;
    stream: boolean;
    useNativeHttp: boolean;
  };
  tts: {
    provider: TtsProvider;
    muted: boolean;
    silentLipSync: boolean;
    localVoiceURI: string;
    geminiApiKey: string;
    geminiBaseUrl: string;
    geminiModel: string;
    geminiVoice: string;
    geminiStyle: string;
    openaiBaseUrl: string;
    openaiApiKey: string;
    openaiModel: string;
    openaiVoice: string;
    speed: number;
    pitchSemitones: number;
    fx: VoiceFxPreset;
  };
  persona: {
    name: string;
    systemPrompt: string;
    enableEmotions: boolean;
  };
  ui: {
    bg: StageBgPreset;
    activeModelId: string;
    catalogUrl: string;
  };
}

export interface LipSyncMetrics {
  volume: number;
  low: number;
  mid: number;
  high: number;
}
