import type { EmotionTag, LipSyncMetrics } from '../types';

export interface AvatarRenderer {
  resize(width: number, height: number): void;
  update(dt: number, lip: LipSyncMetrics): void;
  setEmotion(emotion: EmotionTag): void;
  setPointer(normX: number, normY: number): void;
  getAnimations?(): string[];
  playAnimation?(name: string): void;
  dispose(): void;
}
