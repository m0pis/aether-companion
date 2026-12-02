import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { EmotionTag, GestureTag, LipSyncMetrics } from '../types';
import type { AvatarRenderer } from './types';

export class MascotRenderer implements AvatarRenderer {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private root: THREE.Group;
  private headGroup: THREE.Group;
  private leftEye: THREE.Mesh;
  private rightEye: THREE.Mesh;
  private mouthBar: THREE.Mesh;
  private halo: THREE.Mesh;
  private accentMat: THREE.MeshStandardMaterial;

  private elapsed = 0;
  private blinkTimer = 3.2;
  private targetPointer = new THREE.Vector2(0, 0);
  private smoothPointer = new THREE.Vector2(0, 0);
  private emotion: EmotionTag = 'neutral';
  private activeGesture: GestureTag | null = null;
  private gestureTime = 0;
  private gestureDur = 1.6;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(34, canvas.clientWidth / Math.max(1, canvas.clientHeight), 0.1, 40);
    this.camera.position.set(0, 0.2, 4.1);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.enablePan = false;
    this.controls.minDistance = 2.2;
    this.controls.maxDistance = 6.5;
    this.controls.target.set(0, 0.05, 0);

    const hemi = new THREE.HemisphereLight(0xdce8ff, 0x1a1e30, 1.3);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(2.5, 4, 3);
    this.scene.add(key);
    const rim = new THREE.PointLight(0x8a6cff, 3.5, 10);
    rim.position.set(-2.2, 1.2, -2);
    this.scene.add(rim);

    this.root = new THREE.Group();
    this.headGroup = new THREE.Group();
    this.root.add(this.headGroup);
    this.scene.add(this.root);

    const shellMat = new THREE.MeshStandardMaterial({ color: 0xeff3ff, roughness: 0.25, metalness: 0.15 });
    const visorMat = new THREE.MeshStandardMaterial({ color: 0x0c1020, roughness: 0.12, metalness: 0.6 });
    this.accentMat = new THREE.MeshStandardMaterial({
      color: 0x6c8cff,
      emissive: 0x6c8cff,
      emissiveIntensity: 1.5,
      roughness: 0.2,
    });

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.76, 40, 32), shellMat);
    head.scale.set(1.06, 0.94, 0.95);
    this.headGroup.add(head);

    const visor = new THREE.Mesh(
      new THREE.SphereGeometry(0.68, 36, 28, -Math.PI * 0.36, Math.PI * 0.72, Math.PI * 0.28, Math.PI * 0.44),
      visorMat
    );
    visor.rotation.y = Math.PI * 0.5;
    visor.position.z = 0.13;
    this.headGroup.add(visor);

    const eyeGeo = new THREE.CapsuleGeometry(0.065, 0.09, 8, 16);
    this.leftEye = new THREE.Mesh(eyeGeo, this.accentMat);
    this.leftEye.position.set(-0.22, 0.05, 0.78);
    this.rightEye = new THREE.Mesh(eyeGeo, this.accentMat);
    this.rightEye.position.set(0.22, 0.05, 0.78);
    this.headGroup.add(this.leftEye, this.rightEye);

    this.mouthBar = new THREE.Mesh(new THREE.CapsuleGeometry(0.032, 0.14, 6, 12), this.accentMat);
    this.mouthBar.rotation.z = Math.PI / 2;
    this.mouthBar.position.set(0, -0.17, 0.78);
    this.headGroup.add(this.mouthBar);

    const podGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.12, 24);
    const podL = new THREE.Mesh(podGeo, this.accentMat);
    podL.rotation.z = Math.PI / 2;
    podL.position.set(-0.82, 0.02, 0);
    const podR = podL.clone();
    podR.position.x = 0.82;
    this.headGroup.add(podL, podR);

    this.halo = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.028, 16, 64), this.accentMat);
    this.halo.rotation.x = Math.PI / 2.2;
    this.halo.position.set(0, 0.95, -0.05);
    this.root.add(this.halo);

    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.38, 0.35, 16, 28), shellMat);
    body.position.set(0, -1.02, 0);
    this.root.add(body);

    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.13), this.accentMat);
    core.position.set(0, -0.95, 0.36);
    this.root.add(core);

    this.resize(canvas.clientWidth, canvas.clientHeight);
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
    const colors: Record<EmotionTag, number> = {
      neutral: 0x6c8cff,
      happy: 0x4df0b5,
      sad: 0x5c72c9,
      angry: 0xff526b,
      surprised: 0xffc857,
      relaxed: 0xa47cff,
    };
    const hex = colors[emotion] ?? 0x6c8cff;
    this.accentMat.color.setHex(hex);
    this.accentMat.emissive.setHex(hex);
  }

  public playGesture(gesture: GestureTag): void {
    this.activeGesture = gesture;
    this.gestureTime = 0;
    this.gestureDur = 1.6;
  }

  public setPointer(normX: number, normY: number): void {
    this.targetPointer.set(normX, normY);
  }

  public update(dt: number, lip: LipSyncMetrics): void {
    this.elapsed += dt;
    this.smoothPointer.lerp(this.targetPointer, Math.min(1, dt * 6));

    let gx = 0;
    let gy = 0;
    let gz = 0;
    let bounce = 0;

    if (this.activeGesture) {
      this.gestureTime += dt;
      const p = this.gestureTime / this.gestureDur;
      if (p >= 1) {
        this.activeGesture = null;
      } else {
        const env = Math.sin(p * Math.PI);
        if (this.activeGesture === 'nod' || this.activeGesture === 'bow') {
          gx = Math.sin(p * Math.PI * 4) * 0.25 * env;
        } else if (this.activeGesture === 'shake') {
          gy = Math.sin(p * Math.PI * 4) * 0.38 * env;
        } else if (this.activeGesture === 'cheer' || this.activeGesture === 'wave') {
          bounce = Math.abs(Math.sin(p * Math.PI * 3)) * 0.2 * env;
          gz = Math.sin(p * Math.PI * 4) * 0.14 * env;
        } else if (this.activeGesture === 'tilt' || this.activeGesture === 'think') {
          gz = 0.24 * env;
        }
      }
    }

    this.root.position.y = Math.sin(this.elapsed * 1.8) * 0.08 + 0.1 + bounce + lip.volume * 0.04;
    this.halo.rotation.z = this.elapsed * 0.7;
    this.halo.position.y = 0.95 + Math.cos(this.elapsed * 2.2) * 0.04;

    this.headGroup.rotation.y = this.smoothPointer.x * 0.35 + Math.sin(this.elapsed * 0.7) * 0.05 + gy;
    this.headGroup.rotation.x = -this.smoothPointer.y * 0.22 + Math.cos(this.elapsed * 0.9) * 0.03 + gx;
    this.headGroup.rotation.z = gz;

    this.blinkTimer -= dt;
    let eyeScaleY = 1;
    if (this.blinkTimer <= 0) {
      const blinkProg = -this.blinkTimer / 0.14;
      if (blinkProg >= 1) {
        this.blinkTimer = 2.6 + Math.random() * 3.2;
      } else {
        eyeScaleY = Math.max(0.1, Math.abs(Math.cos(blinkProg * Math.PI)));
      }
    }
    if (this.emotion === 'happy') eyeScaleY *= 0.72;
    if (this.emotion === 'surprised') eyeScaleY *= 1.25;

    this.leftEye.scale.y = eyeScaleY;
    this.rightEye.scale.y = eyeScaleY;

    const open = Math.max(0.25, 0.25 + lip.volume * 2.8);
    this.mouthBar.scale.set(open, 1 + lip.mid * 0.6, 1);

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  public dispose(): void {
    this.controls.dispose();
    this.renderer.dispose();
  }
}
