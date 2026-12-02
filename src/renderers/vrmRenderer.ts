import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { VRM, VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import type { EmotionTag, LipSyncMetrics } from '../types';
import type { AvatarRenderer } from './types';

export class VrmRenderer implements AvatarRenderer {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private vrm: VRM | null = null;
  private modelRoot: THREE.Object3D | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private lookTarget = new THREE.Object3D();

  private elapsed = 0;
  private blinkTimer = 3.0;
  private emotion: EmotionTag = 'neutral';
  private emotionStrength = 0;
  private smoothMouth = 0;
  private pointerX = 0;
  private pointerY = 0;
  private objectUrl: string | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, canvas.clientWidth / Math.max(1, canvas.clientHeight), 0.1, 50);
    this.camera.position.set(0, 1.38, 2.2);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.minDistance = 0.6;
    this.controls.maxDistance = 6.0;
    this.controls.target.set(0, 1.25, 0);

    const hemi = new THREE.HemisphereLight(0xffffff, 0x2d3250, 1.25);
    this.scene.add(hemi);
    const dir = new THREE.DirectionalLight(0xffffff, 1.35);
    dir.position.set(1.5, 2.5, 2.2);
    this.scene.add(dir);

    this.lookTarget.position.set(0, 1.4, 2.5);
    this.scene.add(this.lookTarget);

    this.resize(canvas.clientWidth, canvas.clientHeight);
  }

  public async loadBlob(blob: Blob): Promise<void> {
    this.objectUrl = URL.createObjectURL(blob);
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));

    const gltf = await loader.loadAsync(this.objectUrl);
    const vrm = gltf.userData.vrm as VRM | undefined;

    if (vrm) {
      VRMUtils.rotateVRM0(vrm);
      this.vrm = vrm;
      this.modelRoot = vrm.scene;
      if (vrm.lookAt) {
        vrm.lookAt.target = this.lookTarget;
      }
      this.relaxTPose(vrm);
    } else {
      this.modelRoot = gltf.scene;
      if (gltf.animations.length > 0) {
        this.mixer = new THREE.AnimationMixer(gltf.scene);
        this.mixer.clipAction(gltf.animations[0]).play();
      }
    }

    this.scene.add(this.modelRoot);
    this.frameCamera(this.modelRoot);
  }

  private relaxTPose(vrm: VRM): void {
    const h = vrm.humanoid;
    if (!h) return;
    const lUpper = h.getNormalizedBoneNode('leftUpperArm');
    const rUpper = h.getNormalizedBoneNode('rightUpperArm');
    const lLower = h.getNormalizedBoneNode('leftLowerArm');
    const rLower = h.getNormalizedBoneNode('rightLowerArm');

    if (lUpper) {
      lUpper.rotation.z = 1.15;
      lUpper.rotation.x = 0.08;
    }
    if (rUpper) {
      rUpper.rotation.z = -1.15;
      rUpper.rotation.x = 0.08;
    }
    if (lLower) lLower.rotation.z = 0.14;
    if (rLower) rLower.rotation.z = -0.14;
  }

  private frameCamera(obj: THREE.Object3D): void {
    const box = new THREE.Box3().setFromObject(obj);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const height = Math.max(0.5, size.y);

    const targetY = box.min.y + height * 0.74;
    const dist = Math.max(1.2, height * 1.15);
    this.controls.target.set(center.x, targetY, center.z);
    this.camera.position.set(center.x, targetY + height * 0.04, center.z + dist);
    this.controls.update();
  }

  public resize(width: number, height: number): void {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  public setEmotion(emotion: EmotionTag): void {
    this.emotion = emotion;
    this.emotionStrength = 0;
  }

  public setPointer(normX: number, normY: number): void {
    this.pointerX = normX;
    this.pointerY = normY;
  }

  public update(dt: number, lip: LipSyncMetrics): void {
    this.elapsed += dt;

    if (this.vrm) {
      const h = this.vrm.humanoid;
      const expr = this.vrm.expressionManager;

      const spine = h?.getNormalizedBoneNode('spine');
      const chest = h?.getNormalizedBoneNode('chest');
      const head = h?.getNormalizedBoneNode('head');
      const breath = Math.sin(this.elapsed * 2.1);

      if (spine) {
        spine.rotation.x = breath * 0.015;
        spine.rotation.z = Math.sin(this.elapsed * 0.8) * 0.014;
      }
      if (chest) {
        chest.rotation.x = breath * 0.012;
      }
      if (head) {
        head.rotation.y = THREE.MathUtils.lerp(head.rotation.y, this.pointerX * 0.25 + Math.sin(this.elapsed * 0.6) * 0.04, dt * 4);
        head.rotation.x = THREE.MathUtils.lerp(head.rotation.x, -this.pointerY * 0.14 + Math.cos(this.elapsed * 0.9) * 0.025, dt * 4);
      }

      this.lookTarget.position.set(
        this.pointerX * 1.2,
        this.controls.target.y + this.pointerY * 0.6,
        2.5
      );

      if (expr) {
        this.blinkTimer -= dt;
        let blinkVal = 0;
        if (this.blinkTimer <= 0) {
          const p = -this.blinkTimer / 0.14;
          if (p >= 1) {
            this.blinkTimer = 2.8 + Math.random() * 3.5;
          } else {
            blinkVal = Math.sin(p * Math.PI);
          }
        }
        expr.setValue('blink', blinkVal);

        this.emotionStrength = Math.min(1, this.emotionStrength + dt * 3);
        const emotions: EmotionTag[] = ['happy', 'sad', 'angry', 'surprised', 'relaxed'];
        for (const e of emotions) {
          const target = e === this.emotion ? 0.72 * this.emotionStrength : 0;
          const prev = expr.getValue(e) ?? 0;
          expr.setValue(e, THREE.MathUtils.lerp(prev, target, Math.min(1, dt * 6)));
        }

        this.smoothMouth = THREE.MathUtils.lerp(this.smoothMouth, lip.volume, Math.min(1, dt * 22));
        expr.setValue('aa', Math.min(1, this.smoothMouth * 0.95));
        expr.setValue('oh', Math.min(0.65, lip.low * this.smoothMouth * 0.7));
        expr.setValue('ih', Math.min(0.55, lip.high * this.smoothMouth * 0.6));
      }

      this.vrm.update(dt);
    }

    if (this.mixer) {
      this.mixer.update(dt);
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  public dispose(): void {
    this.controls.dispose();
    if (this.vrm) {
      VRMUtils.deepDispose(this.vrm.scene);
      this.vrm = null;
    }
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.renderer.dispose();
  }
}
