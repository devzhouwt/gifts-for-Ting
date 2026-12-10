import * as THREE from 'three';
import { motionOf, reducedMotion, type Quality } from '../core/quality';
import type { FrameCtx, ParticleScene, SceneInstance } from './types';

/* ---------------- 树形参数 ---------------- */
const TIP_Y = 3.35;
const HEIGHT = 6.45;
const MAX_R = 2.55;
const BASE_Y = TIP_Y - HEIGHT;
const TIERS = 7;
const CLUSTERS = 24;
const HELIX_TURNS = 9;
const GOLD = 2.399963229728653;

const rnd = Math.random;
const range = (a: number, b: number) => a + rnd() * (b - a);

/** 高度比例 u(0 尖 → 1 底) 处的树表半径，含分层裙摆 */
function surfaceRadius(u: number): number {
  const env = MAX_R * Math.pow(u, 0.78);
  const tier = (u * TIERS) % 1;
  return env * (0.58 + 0.42 * Math.pow(tier, 0.55));
}
/** 落在某层外缘的针叶更亮，台阶才读得出来 */
function rimBoost(u: number): number {
  const tier = (u * TIERS) % 1;
  return tier > 0.87 ? 1.45 : 1.0;
}
function yFromU(u: number): number {
  return TIP_Y - u * HEIGHT;
}

/* ---------------- 着色器 ---------------- */
const SPARK_V = /* glsl */ `
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aPhase;
  attribute float aTwinkle;
  uniform float uTime;
  uniform float uProj;
  uniform float uMotion;
  uniform float uRef;
  uniform float uIntro;
  uniform float uIntroOn;
  varying vec3 vColor;
  varying float vFade;
  const float BASE_Y = ${BASE_Y.toFixed(4)};
  const float HEIGHT = ${HEIGHT.toFixed(4)};
  void main() {
    vec3 p = position;
    float upness = clamp((p.y + 3.2) / 6.6, 0.0, 1.0);
    float sway = (1.0 - upness) * 0.05 + 0.012;
    float ph = aPhase * 6.283;
    p.x += sin(uTime * 0.75 + ph + p.y * 0.9) * sway * uMotion;
    p.z += cos(uTime * 0.61 + ph * 1.3) * sway * 0.8 * uMotion;

    // 出场：按高度错峰点亮，底层的点先就位。整体从缩着、暗着、偏转一点的状态
    // 舒展开，同时有一道光带自下而上扫过。
    float e = 1.0;
    float flash = 0.0;
    if (uIntroOn > 0.5) {
      float delay = clamp((p.y - BASE_Y) / HEIGHT, 0.0, 1.0) * 0.55;
      float t = clamp((uIntro - delay) / 0.45, 0.0, 1.0);
      e = 1.0 - pow(1.0 - t, 3.0);
      flash = sin(3.14159265 * t);
      float ang = (1.0 - e) * 0.32;
      float sc = mix(0.87, 1.0, e);
      float ca = cos(ang), sa = sin(ang);
      vec2 xz = vec2(p.x, p.z) * sc;
      p.x = xz.x * ca - xz.y * sa;
      p.z = xz.x * sa + xz.y * ca;
      p.y = mix(p.y - 0.5, p.y, e);
    }

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float dist = -mv.z;
    float tw = 0.5 + 0.5 * sin(uTime * (1.4 + aTwinkle * 2.2) + ph);
    float puls = 1.0 + aTwinkle * 0.55 * (tw - 0.5);

    gl_PointSize = min(aSize * (0.82 + 0.18 * e) * puls * uProj / max(dist, 0.2), 110.0);
    gl_Position = projectionMatrix * mv;

    vColor = aColor * (1.0 - aTwinkle * 0.45 + aTwinkle * 0.9 * tw)
             * (0.3 + 0.7 * e) * (1.0 + 1.45 * flash);
    // 按相对相机的距离衰减。用绝对距离的话整棵树会一起变暗，看着就发闷
    vFade = clamp(1.0 - (dist - uRef) * 0.085, 0.6, 1.12);
  }
`;

const SPARK_F = /* glsl */ `
  precision highp float;
  uniform float uBoost;
  varying vec3 vColor;
  varying float vFade;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r = dot(d, d);
    if (r > 0.25) discard;
    float core = 1.0 - r * 4.0;
    float a = core * core * core;
    a += pow(core, 9.0) * 1.6;
    vec3 c = vColor * uBoost;
    gl_FragColor = vec4(c * a * vFade, a * vFade);
  }
`;

const FULLSCREEN_V = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const SNOW_V = /* glsl */ `
  attribute vec3 aSeed;
  attribute float aSize;
  uniform float uTime;
  uniform float uProj;
  uniform float uMotion;
  uniform float uFall;
  varying float vA;
  varying float vSoft;
  void main() {
    vec3 p = position;
    float fall = mod(p.y - uTime * aSeed.y * 1.35 * uMotion, uFall);
    p.y = fall - 4.2;
    p.x += sin(uTime * 0.55 * uMotion + aSeed.x * 6.283 + p.y * 0.35) * aSeed.z;
    p.z += cos(uTime * 0.43 * uMotion + aSeed.x * 5.112 + p.y * 0.28) * aSeed.z * 0.85;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float dist = -mv.z;
    gl_PointSize = min(aSize * uProj / max(dist, 0.3), 150.0);
    gl_Position = projectionMatrix * mv;

    float edge = smoothstep(0.0, 1.8, fall) * (1.0 - smoothstep(uFall - 2.6, uFall, fall));
    float near = 1.0 - smoothstep(-1.6, 0.4, mv.z);
    vA = edge * near * clamp(1.0 - (dist - 8.0) / 26.0, 0.25, 1.0);
    vSoft = aSeed.z;
  }
`;

interface Attrs {
  pos: Float32Array;
  col: Float32Array;
  siz: Float32Array;
  pha: Float32Array;
  twk: Float32Array;
}

function attrs(n: number): Attrs {
  return {
    pos: new Float32Array(n * 3),
    col: new Float32Array(n * 3),
    siz: new Float32Array(n),
    pha: new Float32Array(n),
    twk: new Float32Array(n),
  };
}

function sparkGeometry(a: Attrs): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(a.pos, 3));
  g.setAttribute('aColor', new THREE.Float32BufferAttribute(a.col, 3));
  g.setAttribute('aSize', new THREE.Float32BufferAttribute(a.siz, 1));
  g.setAttribute('aPhase', new THREE.Float32BufferAttribute(a.pha, 1));
  g.setAttribute('aTwinkle', new THREE.Float32BufferAttribute(a.twk, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 40);
  return g;
}

const PAL = {
  mint: new THREE.Color('#7dffbe'),
  mid: new THREE.Color('#25c46c'),
  deep: new THREE.Color('#0a6b45'),
  gold: new THREE.Color('#ffd27a'),
  amber: new THREE.Color('#ff9a3c'),
  ice: new THREE.Color('#d6f2ff'),
};
const BULBS = ['#fff4d2', '#ffd27a', '#ff6b7a', '#7fd6ff', '#c8ff9e'].map((h) => new THREE.Color(h));

function buildCanopy(n: number): THREE.BufferGeometry {
  const a = attrs(n);
  const c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const u = 0.015 + 0.985 * Math.pow(rnd(), 0.86);
    const R = surfaceRadius(u);
    const kind = rnd();
    let r: number, size: number, bright: number, tw: number;

    if (kind < 0.68) {
      r = R * (0.82 + 0.18 * Math.pow(rnd(), 0.8));
      size = range(0.021, 0.042);
      bright = range(0.62, 1.2) * rimBoost(u);
      tw = range(0.1, 0.45);
    } else if (kind < 0.86) {
      r = R * Math.pow(rnd(), 0.55) * 0.72;
      size = range(0.015, 0.028);
      bright = range(0.2, 0.52);
      tw = range(0.05, 0.3);
    } else {
      r = R * (1.0 + Math.pow(rnd(), 1.5) * 0.16);
      size = range(0.012, 0.026);
      bright = range(0.5, 1.05);
      tw = range(0.25, 0.7);
    }

    const ci = (Math.floor(i * GOLD) + Math.floor(rnd() * CLUSTERS)) % CLUSTERS;
    const ang = (ci / CLUSTERS) * Math.PI * 2 + u * 2.2 + rnd() * 0.14;
    const droop = 0.17 * (r / MAX_R) * u;

    a.pos[i * 3] = Math.cos(ang) * r;
    a.pos[i * 3 + 1] = yFromU(u) - droop + (rnd() - 0.5) * 0.06;
    a.pos[i * 3 + 2] = Math.sin(ang) * r;

    const roll = rnd();
    if (roll < 0.115) {
      c.copy(PAL.gold).lerp(PAL.amber, rnd() * 0.6);
      bright *= 1.25;
    } else if (roll < 0.15) {
      c.copy(PAL.ice);
      bright *= 1.1;
    } else if (u < 0.45) {
      c.copy(PAL.mint).lerp(PAL.mid, u / 0.45);
    } else {
      c.copy(PAL.mid).lerp(PAL.deep, (u - 0.45) / 0.55);
    }

    a.col[i * 3] = c.r * bright;
    a.col[i * 3 + 1] = c.g * bright;
    a.col[i * 3 + 2] = c.b * bright;
    a.siz[i] = size;
    a.pha[i] = rnd();
    a.twk[i] = tw;
  }
  return sparkGeometry(a);
}

function buildGarland(n: number): THREE.BufferGeometry {
  const a = attrs(n);
  const c = new THREE.Color();
  const white = new THREE.Color('#ffffff');
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const u = 0.985 - 0.955 * t;
    const strand = i % 2 === 0 ? 0 : Math.PI;
    const ang = t * Math.PI * 2 * HELIX_TURNS + strand;
    const R = surfaceRadius(u) * 1.1 + 0.075;

    a.pos[i * 3] = Math.cos(ang) * R;
    a.pos[i * 3 + 1] = yFromU(u) - 0.02 * Math.sin(ang * 2);
    a.pos[i * 3 + 2] = Math.sin(ang) * R;

    const head = i % 7 === 0;
    c.copy(head ? BULBS[Math.floor(rnd() * BULBS.length)] : PAL.gold).lerp(white, head ? 0.25 : 0.1);
    const bright = head ? range(4.2, 6.4) : range(0.7, 1.25);
    a.col[i * 3] = c.r * bright;
    a.col[i * 3 + 1] = c.g * bright;
    a.col[i * 3 + 2] = c.b * bright;
    a.siz[i] = head ? range(0.075, 0.105) : range(0.02, 0.028);
    a.pha[i] = rnd();
    a.twk[i] = head ? range(0.55, 0.95) : range(0.2, 0.45);
  }
  return sparkGeometry(a);
}

function buildTrunk(n: number): THREE.BufferGeometry {
  const a = attrs(n);
  const bark = new THREE.Color('#5a3a24');
  const rim = new THREE.Color('#c98b47');
  const c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const h = rnd();
    const r = 0.2 + 0.05 * (1 - h) + rnd() * 0.03;
    const ang = rnd() * Math.PI * 2;
    a.pos[i * 3] = Math.cos(ang) * r;
    a.pos[i * 3 + 1] = BASE_Y - h * 0.62;
    a.pos[i * 3 + 2] = Math.sin(ang) * r;
    c.copy(bark).lerp(rim, rnd() * 0.35);
    const b = range(0.18, 0.55);
    a.col[i * 3] = c.r * b;
    a.col[i * 3 + 1] = c.g * b;
    a.col[i * 3 + 2] = c.b * b;
    a.siz[i] = range(0.018, 0.032);
    a.pha[i] = rnd();
    a.twk[i] = range(0.05, 0.2);
  }
  return sparkGeometry(a);
}

function buildStar(n: number): THREE.BufferGeometry {
  const a = attrs(n);
  const warm = new THREE.Color('#fff3cf');
  const gold = new THREE.Color('#ffc45e');
  const c = new THREE.Color();
  const TIP = 0.78;
  const NOTCH = TIP * 0.4;
  const SECTOR = (Math.PI * 2) / 5;

  const starR = (ang: number): number => {
    let d = ((ang % SECTOR) + SECTOR) % SECTOR;
    d = Math.min(d, SECTOR - d);
    return TIP - (TIP - NOTCH) * Math.pow(d / (SECTOR / 2), 0.9);
  };

  for (let i = 0; i < n; i++) {
    let x: number, y: number, b: number, size: number;
    const roll = rnd();
    if (i < 8) {
      x = (rnd() - 0.5) * 0.07;
      y = (rnd() - 0.5) * 0.07;
      b = range(3.2, 4.6);
      size = range(0.045, 0.062);
    } else if (roll < 0.55) {
      const ang = rnd() * Math.PI * 2;
      const rr = starR(ang) * range(0.9, 1.03);
      x = Math.cos(ang) * rr;
      y = Math.sin(ang) * rr;
      b = range(2.8, 4.6);
      size = range(0.02, 0.036);
    } else if (roll < 0.86) {
      const ang = rnd() * Math.PI * 2;
      const rr = Math.sqrt(rnd()) * starR(ang) * 0.85;
      x = Math.cos(ang) * rr;
      y = Math.sin(ang) * rr;
      b = range(0.7, 1.5);
      size = range(0.016, 0.028);
    } else {
      const k = Math.floor(rnd() * 4);
      const ang = (k * Math.PI) / 2 + Math.PI / 4;
      const d = Math.pow(rnd(), 0.65) * TIP * 1.45;
      const perp = (rnd() - 0.5) * 0.04 * (1 + d * 3);
      x = Math.cos(ang) * d + Math.cos(ang + Math.PI / 2) * perp;
      y = Math.sin(ang) * d + Math.sin(ang + Math.PI / 2) * perp;
      b = range(0.7, 1.4) * Math.max(0.15, 1 - d / (TIP * 1.5));
      size = range(0.014, 0.026);
    }
    a.pos[i * 3] = x;
    a.pos[i * 3 + 1] = y;
    a.pos[i * 3 + 2] = (rnd() - 0.5) * 0.05;
    c.copy(warm).lerp(gold, rnd() * 0.7);
    a.col[i * 3] = c.r * b;
    a.col[i * 3 + 1] = c.g * b;
    a.col[i * 3 + 2] = c.b * b;
    a.siz[i] = size;
    a.pha[i] = rnd();
    a.twk[i] = range(0.25, 0.6);
  }
  return sparkGeometry(a);
}

function buildSnow(n: number): { geo: THREE.BufferGeometry; fall: number } {
  const pos = new Float32Array(n * 3);
  const seed = new Float32Array(n * 3);
  const siz = new Float32Array(n);
  const FALL = 24;
  for (let i = 0; i < n; i++) {
    pos[i * 3] = range(-16, 16);
    pos[i * 3 + 1] = rnd() * FALL;
    pos[i * 3 + 2] = range(-14, 10);
    seed[i * 3] = rnd();
    seed[i * 3 + 1] = range(0.55, 1.85);
    seed[i * 3 + 2] = range(0.1, 0.75);
    siz[i] = 0.015 + Math.pow(rnd(), 3) * 0.042;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 3));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(siz, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 8, 0), 42);
  return { geo, fall: FALL };
}

function buildDrift(n: number): THREE.BufferGeometry {
  const a = attrs(n);
  const snow = new THREE.Color('#dff0ff');
  const warm = new THREE.Color('#ffdfae');
  const c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const ang = rnd() * Math.PI * 2;
    const r = 0.85 + Math.pow(rnd(), 0.9) * 4.6;
    a.pos[i * 3] = Math.cos(ang) * r;
    a.pos[i * 3 + 1] = BASE_Y - 0.1 + Math.sin(r * 1.7) * 0.05 + rnd() * 0.06;
    a.pos[i * 3 + 2] = Math.sin(ang) * r * 0.85 - 0.6;
    c.copy(snow).lerp(warm, Math.max(0, 1 - r / 3.6) * 0.7);
    const b = range(0.1, 0.38) * (1 - Math.min(r / 6.5, 0.75));
    a.col[i * 3] = c.r * b;
    a.col[i * 3 + 1] = c.g * b;
    a.col[i * 3 + 2] = c.b * b;
    a.siz[i] = range(0.012, 0.038);
    a.pha[i] = rnd();
    a.twk[i] = range(0.05, 0.4);
  }
  return sparkGeometry(a);
}

function buildEmbers(n: number): THREE.BufferGeometry {
  const pos = new Float32Array(n * 3);
  const seed = new Float32Array(n * 3);
  const siz = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const u = range(0.15, 0.9);
    const R = surfaceRadius(u);
    const ang = rnd() * Math.PI * 2;
    pos[i * 3] = Math.cos(ang) * R * range(0.5, 1.15);
    pos[i * 3 + 1] = yFromU(u) + range(-0.2, 0.6);
    pos[i * 3 + 2] = Math.sin(ang) * R * range(0.5, 1.15);
    seed[i * 3] = rnd();
    seed[i * 3 + 1] = range(0.35, 1);
    seed[i * 3 + 2] = range(-0.4, 0.4);
    siz[i] = range(0.014, 0.036);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 3));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(siz, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 40);
  return geo;
}

function buildBokeh(n: number): THREE.BufferGeometry {
  const a = attrs(n);
  const cool = new THREE.Color('#8fc6ff');
  const warm = new THREE.Color('#ffca82');
  const c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    a.pos[i * 3] = range(-13, 13);
    a.pos[i * 3 + 1] = range(-3.4, 8.5);
    a.pos[i * 3 + 2] = range(-22, -5);
    c.copy(rnd() < 0.55 ? warm : cool);
    const b = range(0.05, 0.17);
    a.col[i * 3] = c.r * b;
    a.col[i * 3 + 1] = c.g * b;
    a.col[i * 3 + 2] = c.b * b;
    a.siz[i] = range(0.035, 0.12);
    a.pha[i] = rnd();
    a.twk[i] = range(0.1, 0.5);
  }
  return sparkGeometry(a);
}

/* ---------------- 实例 ---------------- */
class TreeInstance implements SceneInstance {
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;

  private uTime = { value: 0 };
  private uProj = { value: 1200 };
  private uMotion = { value: 1 };
  private uRes = { value: new THREE.Vector2(1, 1) };
  private uFall = { value: 24 };
  private uRef = { value: 13.2 };
  private uIntro = { value: 1 };
  private starMat!: THREE.ShaderMaterial;

  private world = new THREE.Group();
  private spin = new THREE.Group();
  private star = new THREE.Group();
  private owned: Array<{ dispose: () => void }> = [];
  private t = 0;
  private motion: number;

  private yaw = 0;
  private yawVel = 0;
  private pitch = 0;
  private pitchTarget = 0;
  private camX = 0;
  private camY = 0.95;
  private dist = 13.2;
  private frame = 1;
  private starSpin = 0;
  private wasDown = false;

  constructor(q: Quality) {
    this.motion = motionOf(q);
    this.uMotion.value = this.motion;
    const s = q.particleScale;
    const thumb = q.name === 'thumb';
    // 卡片是横向窗口，树按高度构图会偏小，缩略图拉近一点让它占满画面
    this.frame = thumb ? 0.94 : 1;
    // 缩略图和「减少动效」都不放出场动画，直接是稳定态
    this.uIntro.value = thumb || reducedMotion ? 1 : 0;

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 90);
    this.camera.position.set(0, this.camY, this.dist);
    this.camera.lookAt(0, 0.12, 0);
    this.world.add(this.spin);
    this.scene.add(this.world);

    const spark = (boost: number, intro = false): THREE.ShaderMaterial => {
      const m = new THREE.ShaderMaterial({
        uniforms: {
          uTime: this.uTime,
          uProj: this.uProj,
          uMotion: this.uMotion,
          uRef: this.uRef,
          uIntro: this.uIntro,
          uIntroOn: { value: intro ? 1 : 0 },
          uBoost: { value: boost },
        },
        vertexShader: SPARK_V,
        fragmentShader: SPARK_F,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      this.owned.push(m);
      return m;
    };
    const add = (geo: THREE.BufferGeometry, mat: THREE.ShaderMaterial, parent: THREE.Object3D): void => {
      this.owned.push(geo);
      parent.add(new THREE.Points(geo, mat));
    };

    add(buildCanopy(Math.max(900, Math.round(26000 * s))), spark(1, true), this.spin);
    add(buildGarland(Math.max(120, Math.round(1250 * Math.min(1, s * 2.2)))), spark(1.6, true), this.spin);
    add(buildTrunk(Math.max(60, Math.round(420 * s))), spark(1, true), this.spin);
    this.starMat = spark(1.75);
    add(buildStar(thumb ? 300 : 540), this.starMat, this.star);
    this.star.position.set(0, TIP_Y + 0.46, 0);
    this.scene.add(this.star);

    add(buildDrift(Math.max(120, Math.round(1100 * s))), spark(1, true), this.scene);
    add(buildBokeh(thumb ? 80 : 240), spark(1), this.scene);

    /* 飘雪 */
    const snow = buildSnow(Math.max(400, Math.round(3400 * Math.min(1, s * 1.6))));
    this.uFall.value = snow.fall;
    const snowMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: this.uTime,
        uProj: this.uProj,
        uMotion: this.uMotion,
        uFall: this.uFall,
        uTint: { value: new THREE.Color('#eaf6ff') },
      },
      vertexShader: SNOW_V,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform vec3 uTint;
        varying float vA;
        varying float vSoft;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float r = length(d);
          if (r > 0.5) discard;
          float core = smoothstep(0.5, 0.1, r);
          float ring = smoothstep(0.5, 0.38, r) * smoothstep(0.2, 0.42, r) * vSoft * 0.6;
          float a = (core * 0.88 + ring) * vA;
          gl_FragColor = vec4(uTint * a, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.owned.push(snow.geo, snowMat);
    this.scene.add(new THREE.Points(snow.geo, snowMat));

    /* 上升余烬 */
    const emberMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: this.uTime,
        uProj: this.uProj,
        uMotion: this.uMotion,
        uTint: { value: new THREE.Color('#ffcf87') },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aSeed;
        attribute float aSize;
        uniform float uTime;
        uniform float uProj;
        uniform float uMotion;
        varying float vA;
        void main() {
          vec3 p = position;
          float life = fract(aSeed.x + uTime * 0.055 * aSeed.y * uMotion);
          p.y += life * 2.9;
          p.x += sin(life * 7.0 + aSeed.x * 20.0) * (0.18 + aSeed.z * 0.4) * life;
          p.z += cos(life * 5.5 + aSeed.x * 14.0) * 0.14 * life;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = min(aSize * (1.0 - life * 0.5) * uProj / max(-mv.z, 0.3), 80.0);
          gl_Position = projectionMatrix * mv;
          vA = sin(life * 3.14159) * 0.9;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform vec3 uTint;
        varying float vA;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float r = dot(d, d);
          if (r > 0.25) discard;
          float a = pow(1.0 - r * 4.0, 2.0) * vA;
          gl_FragColor = vec4(uTint * a, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    add(buildEmbers(Math.max(40, Math.round(260 * s * 2))), emberMat, this.world);

    /* 地面光池 */
    const groundMat = new THREE.ShaderMaterial({
      uniforms: { uTime: this.uTime, uIntro: this.uIntro },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform float uTime;
        uniform float uIntro;
        varying vec2 vUv;
        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float d = length(p * vec2(1.0, 1.45));
          float pool = pow(max(0.0, 1.0 - d), 8.0);
          float pulse = 0.88 + 0.12 * sin(uTime * 0.8);
          // 出场时光池先亮一档再收回，像树是从地面长出来的
          float gi = mix(1.7, 1.0, clamp(uIntro, 0.0, 1.0));
          vec3 col = mix(vec3(0.14, 0.50, 0.34), vec3(1.0, 0.72, 0.38), 0.34) * pool * 0.085 * pulse * gi;
          col += vec3(0.85, 0.72, 0.52) * exp(-pow((d - 0.10) * 6.5, 2.0)) * 0.016 * gi;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const groundGeo = new THREE.PlaneGeometry(13, 13);
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = BASE_Y - 0.14;
    ground.renderOrder = -2;
    this.owned.push(groundGeo, groundMat);
    this.scene.add(ground);

    /* 夜空背景：填满整个 slot，保证 RT 不透明 */
    const bgMat = new THREE.ShaderMaterial({
      uniforms: { uTime: this.uTime, uRes: this.uRes },
      vertexShader: FULLSCREEN_V,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform float uTime;
        uniform vec2 uRes;
        varying vec2 vUv;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        void main() {
          vec2 uv = vUv;
          vec3 low = vec3(0.0075, 0.0085, 0.017);
          vec3 mid = vec3(0.0055, 0.016, 0.028);
          vec3 high = vec3(0.0028, 0.006, 0.015);
          vec3 c = mix(low, mid, smoothstep(0.0, 0.55, uv.y));
          c = mix(c, high, smoothstep(0.45, 1.0, uv.y));

          vec2 g = (uv - vec2(0.5, 0.40)) * vec2(uRes.x / max(uRes.y, 1.0), 1.0);
          float d = length(g);
          c += vec3(0.014, 0.044, 0.032) * exp(-d * d * 12.5) * (0.85 + 0.15 * sin(uTime * 0.5));
          c += vec3(0.048, 0.031, 0.014) * exp(-pow(max(d - 0.05, 0.0) * 5.6, 2.0)) * 0.5;

          vec2 cell = floor(uv * vec2(170.0, 96.0));
          float h = hash(cell);
          if (h > 0.984) {
            vec2 f = fract(uv * vec2(170.0, 96.0)) - 0.5;
            float tw = 0.5 + 0.5 * sin(uTime * (0.6 + h * 3.0) + h * 42.0);
            float sp = exp(-dot(f, f) * 44.0) * (0.22 + 0.85 * tw);
            c += vec3(0.62, 0.76, 1.0) * sp * (0.35 + 0.65 * smoothstep(0.15, 0.9, uv.y));
          }
          gl_FragColor = vec4(c, 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    const bgGeo = new THREE.PlaneGeometry(2, 2);
    const bg = new THREE.Mesh(bgGeo, bgMat);
    bg.frustumCulled = false;
    bg.renderOrder = -1000;
    this.owned.push(bgGeo, bgMat);
    this.scene.add(bg);
  }

  update(ctx: FrameCtx): void {
    this.t += ctx.dt * this.motion;
    this.uTime.value = this.t;
    this.uProj.value = (ctx.height * 0.5) / Math.tan(((this.camera.fov * 0.5) * Math.PI) / 180);
    this.uRes.value.set(ctx.width, ctx.height);

    const aspect = ctx.width / Math.max(ctx.height, 1);
    if (Math.abs(this.camera.aspect - aspect) > 1e-4) {
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }
    // 竖屏时后退，避免树冠被裁
    const back = aspect < 0.85 ? 1.3 : aspect < 1.15 ? 1.12 : 1;
    const target = this.dist * back * this.frame;
    if (Math.abs(this.camera.position.z - target) > 0.01) this.camera.position.z = target;
    this.uRef.value = target;

    if (ctx.active) {
      const inp = ctx.input;
      if (inp.down && !this.wasDown) this.yawVel = 0;
      if (inp.down) {
        const dyaw = inp.dx * 0.0058;
        this.yaw += dyaw;
        this.yawVel = dyaw / Math.max(ctx.dt, 1 / 240) * 0.45;
        this.pitchTarget = Math.max(-0.42, Math.min(0.5, this.pitchTarget + inp.dy * 0.0038));
      } else {
        this.yaw += this.yawVel * ctx.dt * 3.2;
        this.yawVel *= Math.pow(0.05, ctx.dt);
        this.yaw += ctx.dt * 0.055 * this.motion;
      }
      this.wasDown = inp.down;

      this.pitch += (this.pitchTarget - this.pitch) * Math.min(1, ctx.dt * 6);
      this.world.rotation.x = this.pitch + inp.py * 0.045;

      const k = Math.min(1, ctx.dt * 2.6);
      this.camX += (inp.px * 1.05 - this.camX) * k;
      this.camY += (0.95 - inp.py * 0.5 - this.camY) * k;
      this.camera.position.x = this.camX;
      this.camera.position.y = this.camY;
      this.camera.lookAt(this.camX * 0.22, 0.12, 0);
    } else {
      // 缩略图：固定小俯角 + 缓慢自转，不做交互
      this.yaw += ctx.dt * 0.12 * this.motion;
      this.pitch += (-0.05 - this.pitch) * Math.min(1, ctx.dt * 3);
      this.world.rotation.x = this.pitch;
      this.camX += (0 - this.camX) * Math.min(1, ctx.dt * 2);
      this.camY += (0.95 - this.camY) * Math.min(1, ctx.dt * 2);
      this.camera.position.x = this.camX;
      this.camera.position.y = this.camY;
      this.camera.lookAt(0, 0.12, 0);
    }

    this.spin.rotation.y = this.yaw;
    this.world.position.y = Math.sin(this.t * 0.6) * 0.02;

    if (this.uIntro.value < 1) {
      this.uIntro.value = Math.min(1, this.uIntro.value + ctx.dt / 1.4);
    }

    this.star.quaternion.copy(this.camera.quaternion);
    this.starSpin += ctx.dt * 0.1 * this.motion;
    this.star.rotateZ(this.starSpin);

    // 星冠最后登场：从小点弹到位，同时补一记闪光
    const si = Math.min(1, Math.max(0, (this.uIntro.value - 0.62) / 0.38));
    const sx = si - 1;
    const pop = 1 + 2.70158 * sx * sx * sx + 1.70158 * sx * sx;
    const settle = 1 + Math.sin(this.t * 1.15) * 0.06;
    this.star.scale.setScalar((0.12 + 0.88 * pop) * settle);
    this.starMat.uniforms.uBoost.value = 1.75 * (1 + 1.5 * Math.sin(Math.PI * si));
  }

  dispose(): void {
    for (const o of this.owned) o.dispose();
    this.owned.length = 0;
    this.scene.clear();
  }
}

export const christmasTree: ParticleScene = {
  meta: {
    id: 'tree',
    title: '圣诞树',
    subtitle: '暗夜荧光 · 灯串与飘雪',
    accent: '#5fe3a1',
    hint: '按住拖动可以旋转 · 移动鼠标画面会跟着动',
  },
  create: (q) => new TreeInstance(q),
};
