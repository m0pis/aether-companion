import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { VRM, VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import type { VRMHumanBoneName } from '@pixiv/three-vrm';
import type { EmotionTag, GestureTag, LipSyncMetrics } from '../types';
import type { AvatarRenderer } from './types';

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

const ANIM_BONES: VRMHumanBoneName[] = [
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  'leftShoulder',
  'rightShoulder',
  'leftUpperArm',
  'rightUpperArm',
  'leftLowerArm',
  'rightLowerArm',
  'leftHand',
  'rightHand',
];

const GESTURE_DURATIONS: Record<GestureTag, number> = {
  wave: 2.6,
  nod: 1.5,
  shake: 1.7,
  think: 3.0,
  cheer: 2.4,
  shy: 2.8,
  shrug: 2.0,
  bow: 2.3,
  tilt: 2.2,
};

function smoothEnvelope(t: number, fadeIn = 0.2, fadeOut = 0.25): number {
  if (t <= 0 || t >= 1) return 0;
  let a = 1;
  if (t < fadeIn) a = t / fadeIn;
  else if (t > 1 - fadeOut) a = (1 - t) / fadeOut;
  // smoothstep
  return a * a * (3 - 2 * a);
}

export class VrmRenderer implements AvatarRenderer {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private vrm: VRM | null = null;
  private modelRoot: THREE.Object3D | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private lookTarget = new THREE.Object3D();
  private canvas: HTMLCanvasElement;

  private isVrm0 = true;
  private elapsed = 0;
  private blinkTimer = 3.0;
  private gazeTimer = 2.0;
  private randomGazeX = 0;
  private randomGazeY = 0;

  private emotion: EmotionTag = 'neutral';
  private emotionTimer = 0;
  private activeGesture: GestureTag | null = null;
  private gestureTime = 0;
  private gestureDuration = 2.2;
  private gestureQueue: GestureTag[] = [];

  private smoothMouth = 0;
  private smoothLow = 0;
  private smoothHigh = 0;
  private speechEnergy = 0;
  private pointerX = 0;
  private pointerY = 0;
  private pointerActiveTime = 0;
  private objectUrl: string | null = null;

  // Tap-to-react state
  private downX = 0;
  private downY = 0;
  private downTime = 0;
  private onPointerDownBound: (e: PointerEvent) => void;
  private onPointerUpBound: (e: PointerEvent) => void;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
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

    const hemi = new THREE.HemisphereLight(0xffffff, 0x2d3250, 1.28);
    this.scene.add(hemi);
    const dir = new THREE.DirectionalLight(0xffffff, 1.38);
    dir.position.set(1.5, 2.5, 2.2);
    this.scene.add(dir);
    const rim = new THREE.DirectionalLight(0x9cb4ff, 0.5);
    rim.position.set(-2.0, 2.0, -2.0);
    this.scene.add(rim);

    this.lookTarget.position.set(0, 1.4, 2.5);
    this.scene.add(this.lookTarget);

    // Quick tap on the avatar triggers a friendly gesture + smile
    this.onPointerDownBound = (e) => {
      this.downX = e.clientX;
      this.downY = e.clientY;
      this.downTime = performance.now();
    };
    this.onPointerUpBound = (e) => {
      const dist = Math.hypot(e.clientX - this.downX, e.clientY - this.downY);
      const dtMs = performance.now() - this.downTime;
      if (dist < 10 && dtMs < 260) {
        const tapGestures: GestureTag[] = ['wave', 'tilt', 'shy', 'nod', 'cheer'];
        const pick = tapGestures[Math.floor(Math.random() * tapGestures.length)];
        this.setEmotion(pick === 'shy' ? 'relaxed' : 'happy');
        this.playGesture(pick);
      }
    };
    canvas.addEventListener('pointerdown', this.onPointerDownBound);
    canvas.addEventListener('pointerup', this.onPointerUpBound);

    this.resize(canvas.clientWidth, canvas.clientHeight);
  }

  public async loadBlob(blob: Blob): Promise<void> {
    this.objectUrl = URL.createObjectURL(blob);
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));

    const gltf = await loader.loadAsync(this.objectUrl);
    const vrm = gltf.userData.vrm as VRM | undefined;

    if (vrm) {
      this.isVrm0 = vrm.meta?.metaVersion === '0';
      VRMUtils.rotateVRM0(vrm);
      this.vrm = vrm;
      this.modelRoot = vrm.scene;
      if (vrm.lookAt) {
        vrm.lookAt.target = this.lookTarget;
      }
      // Apply initial relaxed pose immediately so frame 1 never flashes T-pose
      this.applyPoseImmediate();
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

  private applyPoseImmediate(): void {
    if (!this.vrm?.humanoid) return;
    const targets = this.computeBoneTargets({ volume: 0, low: 0, mid: 0, high: 0 });
    for (const name of ANIM_BONES) {
      const node = this.vrm.humanoid.getNormalizedBoneNode(name);
      const t = targets[name];
      if (node && t) {
        node.rotation.set(t.x, t.y, t.z);
      }
    }
  }

  private frameCamera(obj: THREE.Object3D): void {
    const box = new THREE.Box3().setFromObject(obj);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const height = Math.max(0.5, size.y);

    const targetY = box.min.y + height * 0.72;
    const dist = Math.max(1.2, height * 1.18);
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
    this.emotionTimer = 6.0;
  }

  public playGesture(gesture: GestureTag): void {
    if (!this.activeGesture) {
      this.activeGesture = gesture;
      this.gestureTime = 0;
      this.gestureDuration = GESTURE_DURATIONS[gesture] ?? 2.2;
    } else if (this.gestureQueue.length < 3) {
      this.gestureQueue.push(gesture);
    }
  }

  public setPointer(normX: number, normY: number): void {
    this.pointerX = normX;
    this.pointerY = normY;
    this.pointerActiveTime = 2.8;
  }

  private computeBoneTargets(lip: LipSyncMetrics): Record<VRMHumanBoneName, Vec3> {
    // Normalized bone orientation differs by 180 deg around Y between VRM 0.x and VRM 1.0
    const d = this.isVrm0 ? 1 : -1;
    const t = this.elapsed;

    const target = {} as Record<VRMHumanBoneName, Vec3>;
    for (const b of ANIM_BONES) {
      target[b] = { x: 0, y: 0, z: 0 };
    }

    // 1. Lively organic idle (breathing, weight shift, natural arms with gentle elbow bend)
    const breath = Math.sin(t * 2.0);
    const sway = Math.sin(t * 0.75);
    const sway2 = Math.cos(t * 0.52);

    target.hips.z = sway * 0.025 * d;
    target.hips.y = sway2 * 0.035;

    target.spine.x = breath * 0.018 * d;
    target.spine.z = -sway * 0.022 * d;
    target.spine.y = sway * 0.03;

    target.chest.x = breath * 0.022 * d;

    target.leftShoulder.z = (-0.03 + breath * 0.015) * d;
    target.rightShoulder.z = (0.03 - breath * 0.015) * d;

    // Natural relaxed arms (slightly away from hips, softly bent elbows)
    target.leftUpperArm.z = (1.16 + Math.sin(t * 1.1) * 0.025) * d;
    target.leftUpperArm.x = (0.09 + sway * 0.03) * d;
    target.leftUpperArm.y = 0.08;

    target.rightUpperArm.z = (-1.16 - Math.sin(t * 1.1 + 0.8) * 0.025) * d;
    target.rightUpperArm.x = (0.09 - sway * 0.03) * d;
    target.rightUpperArm.y = -0.08;

    target.leftLowerArm.z = 0.16 * d;
    target.leftLowerArm.y = -0.22;
    target.rightLowerArm.z = -0.16 * d;
    target.rightLowerArm.y = 0.22;

    target.leftHand.z = -0.06 * d;
    target.rightHand.z = 0.06 * d;

    // Gaze + head follow (blends between touch pointer and natural idle glances)
    const usePointer = this.pointerActiveTime > 0 ? Math.min(1, this.pointerActiveTime) : 0;
    const gazeX = THREE.MathUtils.lerp(this.randomGazeX, this.pointerX * 0.75, usePointer);
    const gazeY = THREE.MathUtils.lerp(this.randomGazeY, this.pointerY * 0.5, usePointer);

    target.neck.y = gazeX * 0.16;
    target.neck.x = -gazeY * 0.08 * d;
    target.head.y = gazeX * 0.22 + Math.sin(t * 0.65) * 0.035;
    target.head.x = (-gazeY * 0.12 + Math.cos(t * 0.95) * 0.025) * d;
    target.head.z = Math.sin(t * 0.48) * 0.045 * d;

    // 2. Speech-driven micro-gestures (active whenever speaking — with OR without audio!)
    const sp = this.speechEnergy;
    if (sp > 0.02) {
      const talkNod = Math.sin(t * 6.2) * 0.075 * sp + lip.volume * 0.05;
      const talkSway = Math.sin(t * 2.6) * 0.07 * sp;
      target.head.x -= talkNod * d;
      target.head.z += Math.sin(t * 3.1) * 0.055 * sp * d;
      target.chest.y += talkSway;
      target.spine.x -= 0.035 * sp * d;

      // Subtle conversational hand/arm lift
      target.rightUpperArm.x += (0.28 + Math.sin(t * 3.4) * 0.12) * sp * d;
      target.rightUpperArm.z += 0.16 * sp * d;
      target.rightLowerArm.y += 0.55 * sp;
      target.rightLowerArm.z -= 0.18 * sp * d;

      target.leftUpperArm.x += (0.18 + Math.cos(t * 2.9) * 0.09) * sp * d;
      target.leftLowerArm.y -= 0.35 * sp;
    }

    // 3. Active procedural gesture overlay (triggered by LLM tags or user tap)
    if (this.activeGesture) {
      const p = Math.min(1, this.gestureTime / this.gestureDuration);
      const env = smoothEnvelope(p, 0.2, 0.25);

      switch (this.activeGesture) {
        case 'wave': {
          const waveOsc = Math.sin(t * 11.5);
          target.rightUpperArm.z = THREE.MathUtils.lerp(target.rightUpperArm.z, 0.58 * d, env);
          target.rightUpperArm.x = THREE.MathUtils.lerp(target.rightUpperArm.x, 0.28 * d, env);
          target.rightLowerArm.z = THREE.MathUtils.lerp(target.rightLowerArm.z, (1.25 + waveOsc * 0.34) * d, env);
          target.rightLowerArm.y = THREE.MathUtils.lerp(target.rightLowerArm.y, 0.25, env);
          target.rightHand.z = THREE.MathUtils.lerp(target.rightHand.z, waveOsc * 0.25 * d, env);
          target.head.z += 0.14 * env * d;
          target.spine.z -= 0.06 * env * d;
          break;
        }
        case 'nod': {
          const nodWave = Math.max(0, Math.sin(p * Math.PI * 4));
          target.head.x -= nodWave * 0.28 * env * d;
          target.neck.x -= nodWave * 0.1 * env * d;
          break;
        }
        case 'shake': {
          const shakeWave = Math.sin(p * Math.PI * 5);
          target.head.y += shakeWave * 0.34 * env;
          target.neck.y += shakeWave * 0.1 * env;
          break;
        }
        case 'think': {
          target.rightUpperArm.z = THREE.MathUtils.lerp(target.rightUpperArm.z, -0.55 * d, env);
          target.rightUpperArm.x = THREE.MathUtils.lerp(target.rightUpperArm.x, 0.85 * d, env);
          target.rightUpperArm.y = THREE.MathUtils.lerp(target.rightUpperArm.y, -0.45, env);
          target.rightLowerArm.y = THREE.MathUtils.lerp(target.rightLowerArm.y, 1.55, env);
          target.rightLowerArm.z = THREE.MathUtils.lerp(target.rightLowerArm.z, 0.35 * d, env);
          target.head.z -= 0.16 * env * d;
          target.head.x += 0.08 * env * d;
          target.head.y -= 0.14 * env;
          break;
        }
        case 'cheer': {
          const pump = Math.sin(t * 9.0) * 0.18;
          target.leftUpperArm.z = THREE.MathUtils.lerp(target.leftUpperArm.z, (-0.75 + pump) * d, env);
          target.leftUpperArm.x = THREE.MathUtils.lerp(target.leftUpperArm.x, 0.25 * d, env);
          target.leftLowerArm.z = THREE.MathUtils.lerp(target.leftLowerArm.z, -0.65 * d, env);

          target.rightUpperArm.z = THREE.MathUtils.lerp(target.rightUpperArm.z, (0.75 - pump) * d, env);
          target.rightUpperArm.x = THREE.MathUtils.lerp(target.rightUpperArm.x, 0.25 * d, env);
          target.rightLowerArm.z = THREE.MathUtils.lerp(target.rightLowerArm.z, 0.65 * d, env);

          target.chest.x += 0.1 * env * d;
          target.head.x += 0.08 * env * d;
          break;
        }
        case 'shy': {
          target.leftShoulder.z += 0.1 * env * d;
          target.rightShoulder.z -= 0.1 * env * d;
          target.leftUpperArm.x = THREE.MathUtils.lerp(target.leftUpperArm.x, 0.35 * d, env);
          target.leftUpperArm.z = THREE.MathUtils.lerp(target.leftUpperArm.z, 0.92 * d, env);
          target.leftLowerArm.y = THREE.MathUtils.lerp(target.leftLowerArm.y, -0.95, env);

          target.rightUpperArm.x = THREE.MathUtils.lerp(target.rightUpperArm.x, 0.35 * d, env);
          target.rightUpperArm.z = THREE.MathUtils.lerp(target.rightUpperArm.z, -0.92 * d, env);
          target.rightLowerArm.y = THREE.MathUtils.lerp(target.rightLowerArm.y, 0.95, env);

          target.head.x -= 0.14 * env * d;
          target.head.z += 0.16 * env * d;
          target.head.y += 0.18 * env;
          break;
        }
        case 'shrug': {
          target.leftShoulder.z = THREE.MathUtils.lerp(target.leftShoulder.z, -0.22 * d, env);
          target.rightShoulder.z = THREE.MathUtils.lerp(target.rightShoulder.z, 0.22 * d, env);
          target.leftUpperArm.z = THREE.MathUtils.lerp(target.leftUpperArm.z, 0.72 * d, env);
          target.leftUpperArm.x = THREE.MathUtils.lerp(target.leftUpperArm.x, 0.32 * d, env);
          target.leftLowerArm.y = THREE.MathUtils.lerp(target.leftLowerArm.y, -0.85, env);

          target.rightUpperArm.z = THREE.MathUtils.lerp(target.rightUpperArm.z, -0.72 * d, env);
          target.rightUpperArm.x = THREE.MathUtils.lerp(target.rightUpperArm.x, 0.32 * d, env);
          target.rightLowerArm.y = THREE.MathUtils.lerp(target.rightLowerArm.y, 0.85, env);

          target.head.z += 0.18 * env * d;
          break;
        }
        case 'bow': {
          target.spine.x -= 0.32 * env * d;
          target.chest.x -= 0.22 * env * d;
          target.head.x -= 0.16 * env * d;
          break;
        }
        case 'tilt': {
          target.head.z += 0.26 * env * d;
          target.neck.z += 0.08 * env * d;
          target.spine.x -= 0.06 * env * d;
          break;
        }
      }
    }

    return target;
  }

  public update(dt: number, lip: LipSyncMetrics): void {
    this.elapsed += dt;

    if (this.pointerActiveTime > 0) {
      this.pointerActiveTime = Math.max(0, this.pointerActiveTime - dt);
    }

    // Periodic natural random glances
    this.gazeTimer -= dt;
    if (this.gazeTimer <= 0) {
      this.gazeTimer = 2.4 + Math.random() * 3.8;
      if (Math.random() < 0.55) {
        this.randomGazeX = 0;
        this.randomGazeY = 0;
      } else {
        this.randomGazeX = (Math.random() - 0.5) * 0.55;
        this.randomGazeY = (Math.random() - 0.5) * 0.25;
      }
    }

    // Smooth speech activity envelope
    const targetSpeech = lip.volume > 0.05 ? 1 : 0;
    this.speechEnergy = THREE.MathUtils.lerp(this.speechEnergy, targetSpeech, 1 - Math.exp(-5 * dt));

    // Advance active gesture & dequeue next
    if (this.activeGesture) {
      this.gestureTime += dt;
      if (this.gestureTime >= this.gestureDuration) {
        this.activeGesture = this.gestureQueue.shift() ?? null;
        this.gestureTime = 0;
        if (this.activeGesture) {
          this.gestureDuration = GESTURE_DURATIONS[this.activeGesture] ?? 2.2;
        }
      }
    }

    // Gently return emotion to neutral after timeout
    if (this.emotion !== 'neutral' && this.emotionTimer > 0) {
      this.emotionTimer -= dt;
      if (this.emotionTimer <= 0) {
        this.emotion = 'neutral';
      }
    }

    if (this.vrm) {
      const h = this.vrm.humanoid;
      const expr = this.vrm.expressionManager;

      if (h) {
        const targets = this.computeBoneTargets(lip);
        const damp = 1 - Math.exp(-8.5 * dt);
        for (const name of ANIM_BONES) {
          const node = h.getNormalizedBoneNode(name);
          const tgt = targets[name];
          if (node && tgt) {
            node.rotation.x = THREE.MathUtils.lerp(node.rotation.x, tgt.x, damp);
            node.rotation.y = THREE.MathUtils.lerp(node.rotation.y, tgt.y, damp);
            node.rotation.z = THREE.MathUtils.lerp(node.rotation.z, tgt.z, damp);
          }
        }
      }

      // Eye look-at target
      const usePointer = this.pointerActiveTime > 0 ? Math.min(1, this.pointerActiveTime) : 0;
      const gx = THREE.MathUtils.lerp(this.randomGazeX, this.pointerX, usePointer);
      const gy = THREE.MathUtils.lerp(this.randomGazeY, this.pointerY, usePointer);
      this.lookTarget.position.set(gx * 1.15, this.controls.target.y + gy * 0.55, 2.5);

      if (expr) {
        // Auto blink
        this.blinkTimer -= dt;
        let blinkVal = 0;
        if (this.blinkTimer <= 0) {
          const p = -this.blinkTimer / 0.14;
          if (p >= 1) {
            this.blinkTimer = 2.6 + Math.random() * 3.6;
          } else {
            blinkVal = Math.sin(p * Math.PI);
          }
        }
        expr.setValue('blink', blinkVal);

        // Smooth emotion blend
        const emotions: EmotionTag[] = ['happy', 'sad', 'angry', 'surprised', 'relaxed'];
        const emDamp = 1 - Math.exp(-6 * dt);
        for (const e of emotions) {
          const tgt = e === this.emotion ? 0.78 : 0;
          const prev = expr.getValue(e) ?? 0;
          expr.setValue(e, THREE.MathUtils.lerp(prev, tgt, emDamp));
        }

        // Expressive multi-vowel lip-sync (works with real TTS AND silent text lip-sync)
        const mouthDamp = 1 - Math.exp(-20 * dt);
        this.smoothMouth = THREE.MathUtils.lerp(this.smoothMouth, lip.volume, mouthDamp);
        this.smoothLow = THREE.MathUtils.lerp(this.smoothLow, lip.low, mouthDamp);
        this.smoothHigh = THREE.MathUtils.lerp(this.smoothHigh, lip.high, mouthDamp);

        expr.setValue('aa', Math.min(1, this.smoothMouth * 0.92));
        expr.setValue('oh', Math.min(0.75, this.smoothLow * this.smoothMouth * 0.85));
        expr.setValue('ih', Math.min(0.65, this.smoothHigh * this.smoothMouth * 0.75));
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
    this.canvas.removeEventListener('pointerdown', this.onPointerDownBound);
    this.canvas.removeEventListener('pointerup', this.onPointerUpBound);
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
