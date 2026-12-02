import JSZip from 'jszip';
import * as spine from '@esotericsoftware/spine-webgl';
import type { EmotionTag, GestureTag, LipSyncMetrics } from '../types';
import type { AvatarRenderer } from './types';

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Не удалось декодировать текстуру Spine'));
    };
    img.src = url;
  });
}

export class SpineRenderer implements AvatarRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext;
  private sceneRenderer: spine.SceneRenderer;
  private skeleton: spine.Skeleton | null = null;
  private state: spine.AnimationState | null = null;
  private animations: string[] = [];
  private talkAnimName: string | null = null;
  private mouthBone: spine.Bone | null = null;
  private mouthBaseScaleY = 1;
  private boundsOffset = new spine.Vector2();
  private boundsSize = new spine.Vector2();

  private panX = 0;
  private panY = 0;
  private zoom = 1;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private pinchDist = 0;
  private premultipliedAlpha = true;

  private onPointerDownBound: (e: PointerEvent) => void;
  private onPointerMoveBound: (e: PointerEvent) => void;
  private onPointerUpBound: () => void;
  private onWheelBound: (e: WheelEvent) => void;
  private onTouchMoveBound: (e: TouchEvent) => void;
  private onTouchEndBound: () => void;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true });
    if (!gl) throw new Error('WebGL не поддерживается');
    this.gl = gl;
    this.sceneRenderer = new spine.SceneRenderer(canvas, gl);

    this.onPointerDownBound = (e) => {
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    };
    this.onPointerMoveBound = (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.panX -= dx * this.zoom * 1.4;
      this.panY += dy * this.zoom * 1.4;
    };
    this.onPointerUpBound = () => {
      this.dragging = false;
    };
    this.onWheelBound = (e) => {
      e.preventDefault();
      this.zoom = Math.max(0.25, Math.min(4.0, this.zoom * (e.deltaY > 0 ? 1.08 : 0.92)));
    };
    this.onTouchMoveBound = (e) => {
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        if (this.pinchDist > 0) {
          const factor = this.pinchDist / dist;
          this.zoom = Math.max(0.25, Math.min(4.0, this.zoom * factor));
        }
        this.pinchDist = dist;
      }
    };
    this.onTouchEndBound = () => {
      this.pinchDist = 0;
    };

    canvas.addEventListener('pointerdown', this.onPointerDownBound);
    window.addEventListener('pointermove', this.onPointerMoveBound);
    window.addEventListener('pointerup', this.onPointerUpBound);
    canvas.addEventListener('wheel', this.onWheelBound, { passive: false });
    canvas.addEventListener('touchmove', this.onTouchMoveBound, { passive: true });
    canvas.addEventListener('touchend', this.onTouchEndBound);

    this.resize(canvas.clientWidth, canvas.clientHeight);
  }

  public async loadZip(zipBlob: Blob): Promise<void> {
    const zip = await JSZip.loadAsync(zipBlob);
    const files = Object.values(zip.files).filter((f) => !f.dir);

    const atlasFile = files.find(
      (f) => f.name.toLowerCase().endsWith('.atlas') || f.name.toLowerCase().endsWith('.atlas.txt')
    );
    const jsonFile = files.find((f) => f.name.toLowerCase().endsWith('.json'));
    const skelFile = files.find(
      (f) => f.name.toLowerCase().endsWith('.skel') || f.name.toLowerCase().endsWith('.skel.bytes')
    );

    if (!atlasFile) {
      throw new Error('В архиве не найден файл .atlas');
    }
    if (!jsonFile && !skelFile) {
      throw new Error('В архиве не найден .json или .skel скелета Spine');
    }

    const atlasText = await atlasFile.async('text');
    const atlas = new spine.TextureAtlas(atlasText);

    for (const page of atlas.pages) {
      const targetName = page.name.split('/').pop()?.toLowerCase() || page.name.toLowerCase();
      const imgEntry =
        files.find((f) => f.name.toLowerCase().endsWith(targetName)) ||
        files.find((f) => /\.(png|webp|jpg|jpeg)$/i.test(f.name));

      if (!imgEntry) {
        throw new Error(`Не найдена текстура "${page.name}" в архиве`);
      }

      const imgBlob = await imgEntry.async('blob');
      const img = await loadImageFromBlob(imgBlob);
      const glTex = new spine.GLTexture(this.gl, img);
      page.setTexture(glTex);
      if (typeof page.pma === 'boolean') {
        this.premultipliedAlpha = page.pma;
      }
    }

    const atlasLoader = new spine.AtlasAttachmentLoader(atlas);
    let skeletonData: spine.SkeletonData;

    if (jsonFile) {
      const jsonText = await jsonFile.async('text');
      const jsonObj = JSON.parse(jsonText);
      const skeletonJson = new spine.SkeletonJson(atlasLoader);
      skeletonData = skeletonJson.readSkeletonData(jsonObj);
    } else {
      const binBytes = await skelFile!.async('uint8array');
      const skeletonBin = new spine.SkeletonBinary(atlasLoader);
      skeletonData = skeletonBin.readSkeletonData(binBytes);
    }

    const skeleton = new spine.Skeleton(skeletonData);
    skeleton.setToSetupPose();
    (skeleton as any).updateWorldTransform((spine as any).Physics?.update);
    skeleton.getBounds(this.boundsOffset, this.boundsSize, []);

    const stateData = new spine.AnimationStateData(skeletonData);
    stateData.defaultMix = 0.25;
    const state = new spine.AnimationState(stateData);

    this.animations = skeletonData.animations.map((a) => a.name);
    const idleAnim =
      this.animations.find((n) => /idle|wait|stand|breath|normal/i.test(n)) ||
      this.animations[0];

    if (idleAnim) {
      state.setAnimation(0, idleAnim, true);
    }

    this.talkAnimName = this.animations.find((n) => /talk|speak|mouth|lip|voice/i.test(n)) || null;
    this.mouthBone = skeleton.bones.find((b) => /mouth|jaw|lip/i.test(b.data.name)) || null;
    if (this.mouthBone) {
      this.mouthBaseScaleY = this.mouthBone.scaleY;
    }

    this.skeleton = skeleton;
    this.state = state;

    this.panX = this.boundsOffset.x + this.boundsSize.x * 0.5;
    this.panY = this.boundsOffset.y + this.boundsSize.y * 0.48;
    const canvasW = Math.max(1, this.canvas.width);
    const canvasH = Math.max(1, this.canvas.height);
    const scaleX = this.boundsSize.x / (canvasW * 0.85);
    const scaleY = this.boundsSize.y / (canvasH * 0.78);
    this.zoom = Math.max(0.25, Math.max(scaleX, scaleY) || 1);
  }

  public getAnimations(): string[] {
    return this.animations;
  }

  public playAnimation(name: string): void {
    if (!this.state || !this.animations.includes(name)) return;
    this.state.setAnimation(0, name, true);
  }

  public setEmotion(emotion: EmotionTag): void {
    if (!this.state || this.animations.length === 0) return;

    const patterns: Record<EmotionTag, RegExp> = {
      happy: /happy|smile|joy|laugh|cheer/i,
      sad: /sad|cry|depress|down/i,
      angry: /angry|mad|rage|annoy|roar/i,
      surprised: /surprise|shock|wow|amaze|jump/i,
      relaxed: /relax|calm|sleep|shy/i,
      neutral: /idle|normal|default|wait/i,
    };

    const match = this.animations.find((a) => patterns[emotion].test(a));
    if (match) {
      this.state.setAnimation(0, match, true);
    }
  }

  public playGesture(gesture: GestureTag): void {
    if (!this.state || this.animations.length === 0) return;
    const match = this.animations.find((a) => new RegExp(gesture, 'i').test(a));
    if (match) {
      const idle = this.animations.find((n) => /idle|wait|stand|normal/i.test(n)) || this.animations[0];
      this.state.setAnimation(0, match, false);
      if (idle && idle !== match) {
        this.state.addAnimation(0, idle, true, 0);
      }
    }
  }

  public setPointer(_normX: number, _normY: number): void {
    // Reserved for IK look-at bone targeting
  }

  public resize(width: number, height: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(1, Math.floor(width * dpr));
    this.canvas.height = Math.max(1, Math.floor(height * dpr));
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  public update(dt: number, lip: LipSyncMetrics): void {
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (!this.skeleton || !this.state) return;

    if (this.talkAnimName) {
      const track1 = this.state.getCurrent(1);
      if (lip.volume > 0.08) {
        if (!track1) {
          const entry = this.state.setAnimation(1, this.talkAnimName, true);
          entry.alpha = Math.min(1, lip.volume * 1.4);
        } else {
          track1.alpha = Math.min(1, lip.volume * 1.4);
        }
      } else if (track1) {
        track1.alpha *= 0.75;
        if (track1.alpha < 0.03) {
          this.state.clearTrack(1);
        }
      }
    }

    this.state.update(dt);
    this.state.apply(this.skeleton);

    if (this.mouthBone) {
      this.mouthBone.scaleY = this.mouthBaseScaleY * (1 + lip.volume * 0.45);
    }

    const rootBone = this.skeleton.bones[0];
    if (!this.talkAnimName && !this.mouthBone && rootBone) {
      rootBone.scaleY = 1 + lip.volume * 0.025;
    }

    if (typeof (this.skeleton as any).update === 'function') {
      (this.skeleton as any).update(dt);
    }
    (this.skeleton as any).updateWorldTransform((spine as any).Physics?.update);

    this.sceneRenderer.camera.viewportWidth = this.canvas.width;
    this.sceneRenderer.camera.viewportHeight = this.canvas.height;
    this.sceneRenderer.camera.position.x = this.panX;
    this.sceneRenderer.camera.position.y = this.panY;
    this.sceneRenderer.camera.zoom = this.zoom;
    this.sceneRenderer.camera.update();

    this.sceneRenderer.begin();
    this.sceneRenderer.drawSkeleton(this.skeleton, this.premultipliedAlpha);
    this.sceneRenderer.end();
  }

  public dispose(): void {
    this.canvas.removeEventListener('pointerdown', this.onPointerDownBound);
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    window.removeEventListener('pointerup', this.onPointerUpBound);
    this.canvas.removeEventListener('wheel', this.onWheelBound);
    this.canvas.removeEventListener('touchmove', this.onTouchMoveBound);
    this.canvas.removeEventListener('touchend', this.onTouchEndBound);
    this.sceneRenderer.dispose();
  }
}
