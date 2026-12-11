import * as THREE from 'three';
import { Bloom, DEFAULT_BLOOM } from './bloom';
import { QUALITY, type Quality, type QualityName } from './quality';
import type { FrameCtx, InputState, ParticleScene, SceneInstance } from '../scenes/types';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Slot {
  id: string;
  instance: SceneInstance;
  q: Quality;
  rt: THREE.WebGLRenderTarget;
  iw: number;
  ih: number;
  rect: Rect;
  radius: number;
  alpha: number;
  visible: boolean;
  mat: THREE.ShaderMaterial;
}

export interface AddSlotOptions {
  rect?: Rect;
  radius?: number;
  alpha?: number;
  visible?: boolean;
}

const COMPOSITE_V = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// 每个 slot 一次合成：色调映射 + 圆角 SDF 遮罩 + 可选暗角。
// 圆角必须在这里做 —— 共享画布上没法用 CSS 裁出单个卡片的圆角。
const COMPOSITE_F = /* glsl */ `
  precision highp float;
  uniform sampler2D tBase;
  uniform sampler2D tGlow1;
  uniform sampler2D tGlow2;
  uniform vec2 uSize;
  uniform float uRadius;
  uniform float uAlpha;
  uniform float uI1;
  uniform float uI2;
  uniform float uExposure;
  uniform float uVignette;
  varying vec2 vUv;

  vec3 aces(vec3 x) {
    const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
  }
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

  void main() {
    // RT 纹理原点在左下，postCam 的 y 轴朝下，采样要翻一次 Y 才不会上下颠倒
    vec2 tuv = vec2(vUv.x, 1.0 - vUv.y);
    vec3 c = texture2D(tBase, tuv).rgb;
    c += texture2D(tGlow1, tuv).rgb * uI1;
    c += texture2D(tGlow2, tuv).rgb * uI2;
    c = aces(c * uExposure);
    c = pow(max(c, 0.0), vec3(0.4545));

    vec2 q = abs((vUv - 0.5) * uSize) - (uSize * 0.5 - uRadius);
    float sd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uRadius;
    float mask = (1.0 - smoothstep(-0.5, 0.5, sd)) * uAlpha;

    vec2 v = (vUv - 0.5) * vec2(uSize.x / max(uSize.y, 1.0), 1.0) * 1.1;
    c *= 1.0 - clamp(dot(v, v), 0.0, 1.0) * uVignette;
    c += (hash(vUv * uSize + 3.1) - 0.5) / 255.0;
    gl_FragColor = vec4(c * mask, mask);
  }
`;

/**
 * 全站只有一个 WebGLRenderer 和一个 canvas。
 * 每张卡片是一个 slot：场景渲染进自己的 RT，再作为一块带圆角的 quad 合成到画布上。
 * 这样卡片数量不再受「16 个 WebGL 上下文」的上限约束。
 */
export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  lost = false;
  focus: string | null = null;
  onContextLost: (() => void) | null = null;
  readonly input: InputState = { px: 0, py: 0, down: false, dx: 0, dy: 0 };

  private slots = new Map<string, Slot>();
  private order: string[] = [];
  private bloom: Bloom;
  private postScene = new THREE.Scene();
  private postCam = new THREE.OrthographicCamera(0, 1, 0, 1, -1, 1);
  private quad: THREE.Mesh;
  private dummy: THREE.DataTexture;
  private dpr = 1;
  private dprCap = 1.75;
  private cssW = 1;
  private cssH = 1;
  private inputEl: HTMLElement | null = null;
  private lastX = 0;
  private lastY = 0;
  private pointerInside = false;
  /** 正在拖拽的指针 id；多点触控只认这一根，其余手指不推进拖拽 */
  private inputPointerId: number | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: true,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.autoClear = false;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 0);

    this.bloom = new Bloom(this.renderer);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1));
    this.quad.frustumCulled = false;
    this.postScene.add(this.quad);

    this.dummy = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.dummy.needsUpdate = true;

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
      this.onContextLost?.();
    });

    this.resize();
  }

  resize(): void {
    const el = this.renderer.domElement;
    // 用画布自身的盒子而不是 innerWidth：scrollbar-gutter 会让两者差十几像素，
    // 差值会让合成结果整体横向拉伸，卡片里的画面就错位了。
    const w = el.clientWidth || innerWidth;
    const h = el.clientHeight || innerHeight;
    this.cssW = Math.max(1, w);
    this.cssH = Math.max(1, h);
    this.dpr = Math.min(devicePixelRatio || 1, this.dprCap);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(this.cssW, this.cssH, false);
    // y 轴朝下，和 CSS / getBoundingClientRect 坐标一致
    this.postCam.left = 0;
    this.postCam.right = this.cssW;
    this.postCam.top = 0;
    this.postCam.bottom = this.cssH;
    this.postCam.updateProjectionMatrix();
    for (const s of this.slots.values()) this.syncInternalSize(s);
  }

  setDprCap(v: number): void {
    this.dprCap = v;
    this.resize();
  }

  get pixelRatio(): number {
    return this.dpr;
  }

  get viewport(): Rect {
    return { x: 0, y: 0, w: this.cssW, h: this.cssH };
  }

  private internalSize(rect: Rect, q: Quality): { iw: number; ih: number } {
    const iw = Math.max(2, Math.min(Math.round(rect.w * q.dpr), q.maxInternalWidth));
    const ih = Math.max(2, Math.round((iw * rect.h) / Math.max(rect.w, 1)));
    return { iw, ih };
  }

  private syncInternalSize(s: Slot): void {
    const { iw, ih } = this.internalSize(s.rect, s.q);
    if (iw === s.iw && ih === s.ih) return;
    s.iw = iw;
    s.ih = ih;
    s.rt.setSize(iw, ih);
  }

  addSlot(id: string, scene: ParticleScene, qName: QualityName, opts: AddSlotOptions = {}): void {
    this.removeSlot(id);
    const q = QUALITY[qName];
    const instance = scene.create(q);
    const rect = opts.rect ?? { x: 0, y: 0, w: 1, h: 1 };
    const { iw, ih } = this.internalSize(rect, q);
    const rt = new THREE.WebGLRenderTarget(iw, ih, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      generateMipmaps: false,
    });
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        tBase: { value: rt.texture },
        tGlow1: { value: this.dummy },
        tGlow2: { value: this.dummy },
        uSize: { value: new THREE.Vector2(rect.w, rect.h) },
        uRadius: { value: 0 },
        uAlpha: { value: opts.alpha ?? 1 },
        uI1: { value: 0 },
        uI2: { value: 0 },
        uExposure: { value: qName === 'thumb' ? 1.06 : 1.1 },
        uVignette: { value: qName === 'thumb' ? 0 : 0.62 },
      },
      vertexShader: COMPOSITE_V,
      fragmentShader: COMPOSITE_F,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      // postCam 的 y 轴朝下，投影会把三角形绕向翻过来，FrontSide 会被剔成背面
      side: THREE.DoubleSide,
    });
    const slot: Slot = {
      id,
      instance,
      q,
      rt,
      iw,
      ih,
      rect: { ...rect },
      radius: opts.radius ?? 0,
      alpha: opts.alpha ?? 1,
      visible: opts.visible ?? true,
      mat,
    };
    this.slots.set(id, slot);
    this.order.push(id);
  }

  hasSlot(id: string): boolean {
    return this.slots.has(id);
  }

  removeSlot(id: string): void {
    const s = this.slots.get(id);
    if (!s) return;
    this.slots.delete(id);
    this.order = this.order.filter((x) => x !== id);
    if (this.focus === id) this.focus = null;
    s.instance.dispose();
    s.rt.dispose();
    s.mat.dispose();
  }

  setRect(id: string, rect: Rect): void {
    const s = this.slots.get(id);
    if (!s) return;
    if (
      Math.abs(s.rect.x - rect.x) < 0.5 &&
      Math.abs(s.rect.y - rect.y) < 0.5 &&
      Math.abs(s.rect.w - rect.w) < 0.5 &&
      Math.abs(s.rect.h - rect.h) < 0.5
    ) {
      return;
    }
    s.rect = { ...rect };
    this.syncInternalSize(s);
  }

  setVisible(id: string, v: boolean): void {
    const s = this.slots.get(id);
    if (s) s.visible = v;
  }

  setAlpha(id: string, a: number): void {
    const s = this.slots.get(id);
    if (s) s.alpha = a;
  }

  setRadius(id: string, r: number): void {
    const s = this.slots.get(id);
    if (s) s.radius = r;
  }

  attachInput(el: HTMLElement | null): void {
    if (this.inputEl === el) return;
    this.inputEl = el;
    this.input.down = false;
    this.input.px = 0;
    this.input.py = 0;
  }

  private toLocal(clientX: number, clientY: number): { px: number; py: number } {
    if (!this.inputEl) return { px: 0, py: 0 };
    const r = this.inputEl.getBoundingClientRect();
    return {
      px: ((clientX - r.left) / Math.max(r.width, 1)) * 2 - 1,
      py: ((clientY - r.top) / Math.max(r.height, 1)) * 2 - 1,
    };
  }

  bindEvents(): void {
    addEventListener('pointermove', (e) => {
      // 缺坐标的合成事件（自动化注入等）会让 dx 变成 NaN 永久污染 yaw，直接丢弃
      if (!Number.isFinite(e.clientX + e.clientY)) return;
      // 鼠标移动却没按键，说明 up 已经丢了（比如在窗口外松开），就地松开。
      // 不看 pointerId：鼠标只有一只，还能顺带解救被触摸卡住的状态
      if (this.input.down && e.pointerType === 'mouse' && e.buttons === 0) {
        this.input.down = false;
        this.inputPointerId = null;
      }
      // 多点触控：只听正在拖的那根手指，其他手指不动拖拽也不动视差
      if (this.input.down && e.pointerId !== this.inputPointerId) return;
      const p = this.toLocal(e.clientX, e.clientY);
      if (this.input.down) {
        this.input.dx += e.clientX - this.lastX;
        this.input.dy += e.clientY - this.lastY;
      }
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.input.px = p.px;
      this.input.py = p.py;
      this.pointerInside = true;
    }, { passive: true });

    addEventListener('pointerdown', (e) => {
      if (!this.inputEl) return;
      // 已经有一根手指/鼠标在拖，第二根不接管（否则 lastX 跳变，树会抽搐一下）
      if (this.input.down) return;
      if (!this.inputEl.contains(e.target as Node)) return;
      // 按在按钮/滑条等交互控件上时不接管也不捕获：setPointerCapture 会把后续
      // pointerup 重定向到本元素，浏览器合成的 click 落在两者的公共祖先上，
      // 返回画廊这类按钮的 click 监听就永远收不到（实测 click target 变成 detail）
      if ((e.target as Element).closest('button, input, select, textarea, a')) return;
      this.input.down = true;
      this.inputPointerId = e.pointerId;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      // 捕获指针：就算在窗口外松开，pointerup 也会送回本元素，down 不会卡在 true
      try {
        this.inputEl.setPointerCapture(e.pointerId);
      } catch {
        /* 指针已经释放 */
      }
    });

    const release = (e?: PointerEvent) => {
      // 抬起的是另一根手指时不算松手，正在拖的那根还没抬
      if (e && this.inputPointerId !== null && e.pointerId !== this.inputPointerId) return;
      this.input.down = false;
      this.inputPointerId = null;
    };
    addEventListener('pointerup', release);
    addEventListener('pointercancel', release);
    addEventListener('blur', () => {
      release();
      this.pointerInside = false;
    });
  }

  render(time: number, dt: number): void {
    if (this.lost) return;
    const list: Slot[] = [];
    for (const id of this.order) {
      const s = this.slots.get(id);
      if (s && s.visible && s.alpha > 0.002 && s.rect.w > 1 && s.rect.h > 1) list.push(s);
    }
    if (!list.length) {
      this.input.dx = 0;
      this.input.dy = 0;
      return;
    }

    for (const s of list) {
      const ctx: FrameCtx = {
        time,
        dt,
        width: s.iw,
        height: s.ih,
        active: this.focus === s.id,
        input: this.input,
      };
      s.instance.update(ctx);
      this.renderer.setRenderTarget(s.rt);
      this.renderer.clear(true, true, false);
      this.renderer.render(s.instance.scene, s.instance.camera);
    }

    this.renderer.setRenderTarget(null);
    this.renderer.clear(true, true, false);
    for (const s of list) {
      const u = s.mat.uniforms;
      u.tBase.value = s.rt.texture;
      if (s.q.bloom === 'off') {
        u.tGlow1.value = this.dummy;
        u.tGlow2.value = this.dummy;
        u.uI1.value = 0;
        u.uI2.value = 0;
      } else {
        const levels: 1 | 2 = s.q.bloom === 'full' ? 2 : 1;
        const g = this.bloom.apply(s.rt.texture, s.iw, s.ih, levels, DEFAULT_BLOOM);
        // apply 会把目标停在 scratch 上，必须切回默认帧缓冲，否则合成会画进 scratch 自身
        this.renderer.setRenderTarget(null);
        u.tGlow1.value = g.g1;
        u.tGlow2.value = g.g2 ?? this.dummy;
        // 增益压住：宽范围的二级辉光一旦给多，清晰的本体就会被自己的模糊像盖住
        u.uI1.value = levels === 2 ? 0.32 : 0.38;
        u.uI2.value = levels === 2 ? 0.11 : 0;
      }
      u.uAlpha.value = s.alpha;
      u.uRadius.value = s.radius * this.dpr;
      u.uSize.value.set(Math.max(1, s.rect.w * this.dpr), Math.max(1, s.rect.h * this.dpr));
      this.quad.material = s.mat;
      this.quad.scale.set(s.rect.w, s.rect.h, 1);
      this.quad.position.set(s.rect.x + s.rect.w / 2, s.rect.y + s.rect.h / 2, 0);
      this.renderer.render(this.postScene, this.postCam);
    }

    this.input.dx = 0;
    this.input.dy = 0;
    if (!this.input.down && this.focus && !this.pointerInside) {
      this.input.px *= 0.9;
      this.input.py *= 0.9;
    }
  }

  dispose(): void {
    for (const id of [...this.slots.keys()]) this.removeSlot(id);
    this.bloom.dispose();
    this.quad.geometry.dispose();
    this.dummy.dispose();
    this.renderer.dispose();
  }
}
