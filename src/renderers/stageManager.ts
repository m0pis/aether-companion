import type { EmotionTag, GestureTag, StoredModel } from '../types';
import { AudioEngine } from '../services/audioEngine';
import type { AvatarRenderer } from './types';
import { MascotRenderer } from './mascotRenderer';
import { VrmRenderer } from './vrmRenderer';
import { SpineRenderer } from './spineRenderer';

export class StageManager {
  private container: HTMLElement;
  private audio: AudioEngine;
  private active: AvatarRenderer | null = null;
  private lastTs = 0;

  constructor(container: HTMLElement, audio: AudioEngine) {
    this.container = container;
    this.audio = audio;

    window.addEventListener('resize', () => this.handleResize());
    window.addEventListener('pointermove', (e) => {
      const nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      const ny = -((e.clientY / Math.max(1, window.innerHeight)) * 2 - 1);
      this.active?.setPointer(nx, ny);
    });

    this.lastTs = performance.now();
    this.loop(this.lastTs);
  }

  private recreateCanvas(): HTMLCanvasElement {
    this.active?.dispose();
    this.active = null;
    this.container.innerHTML = '';
    const canvas = document.createElement('canvas');
    canvas.id = 'stage-canvas';
    this.container.appendChild(canvas);
    return canvas;
  }

  public loadMascot(): void {
    const canvas = this.recreateCanvas();
    this.active = new MascotRenderer(canvas);
  }

  public async loadStoredModel(model: StoredModel): Promise<string[]> {
    const canvas = this.recreateCanvas();
    if (model.type === 'vrm') {
      const vrmRenderer = new VrmRenderer(canvas);
      await vrmRenderer.loadBlob(model.blob);
      this.active = vrmRenderer;
      return [];
    } else {
      const spineRenderer = new SpineRenderer(canvas);
      await spineRenderer.loadZip(model.blob);
      this.active = spineRenderer;
      return spineRenderer.getAnimations();
    }
  }

  public setEmotion(emotion: EmotionTag): void {
    this.active?.setEmotion(emotion);
  }

  public playGesture(gesture: GestureTag): void {
    this.active?.playGesture(gesture);
  }

  public playSpineAnimation(name: string): void {
    this.active?.playAnimation?.(name);
  }

  private handleResize(): void {
    this.active?.resize(this.container.clientWidth, this.container.clientHeight);
  }

  private loop = (ts: number): void => {
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, Math.max(0.001, (ts - this.lastTs) / 1000));
    this.lastTs = ts;
    const lip = this.audio.getLipSyncMetrics(dt);
    this.active?.update(dt, lip);
  };
}
