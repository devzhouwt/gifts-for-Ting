import * as THREE from 'three';
import { BaseWork, type FrameCtx, type Quality, type SceneInstance } from '@gift/sdk';

/**
 * 模板场景：一圈缓慢旋转的彩色粒子；点击画面领取 manifest 里声明的第一件道具
 * （演示奖励弹窗、背包入库、重复获得提示；BGM / 引导 / 对话 / 存档的用法见 works/_template/README.md）。
 */
class TemplateInstance implements SceneInstance {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  private readonly points: THREE.Points;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.PointsMaterial;
  private wasDown = false;
  private aspect = 1;

  constructor(q: Quality, private readonly onTap: () => void) {
    const count = Math.max(48, Math.floor(360 * q.particleScale));
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const color = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 * 5;
      const r = 1.1 + 0.5 * Math.sin(a * 0.7);
      const y = Math.sin(a) * 0.75;
      positions[i * 3] = Math.cos(a) * r;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = Math.sin(a) * r;
      color.setHSL((i / count) % 1, 0.7, 0.62);
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
    }
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.material = new THREE.PointsMaterial({
      size: 0.07,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.scene.add(this.points);
    this.camera.position.set(0, 0.6, 4.2);
    this.camera.lookAt(0, 0, 0);
  }

  update(ctx: FrameCtx): void {
    const aspect = ctx.width / Math.max(1, ctx.height);
    if (aspect !== this.aspect) {
      this.aspect = aspect;
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }
    this.points.rotation.y += ctx.dt * 0.6;
    this.points.rotation.x = ctx.input.py * 0.25;
    this.points.rotation.z = -ctx.input.px * 0.2;
    if (ctx.active && ctx.input.down && !this.wasDown) this.onTap();
    this.wasDown = ctx.input.down;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.scene.clear();
  }
}

/** 继承宿主的 BaseWork：只需要实现 createScene(q)，通用能力（奖励/背包/对话/引导/BGM/存档/纯享/返回画廊）都在基类里 */
export default class TemplateWork extends BaseWork {
  override createScene(q: Quality): SceneInstance {
    return new TemplateInstance(q, () => {
      this.showReward('first-gift');
    });
  }
}
