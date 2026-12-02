import type { EmotionTag, GestureTag, LipSyncMetrics } from '../types';

export interface AvatarRenderer {
  resize(width: number, height: number): void;
  update(dt: number, lip: LipSyncMetrics): void;
  setEmotion(emotion: EmotionTag): void;
  playGesture(gesture: GestureTag): void;
  setPointer(normX: number, normY: number): void;
  getAnimations?(): string[];
  playAnimation?(name: string): void;
  dispose(): void;
}
