// tree8.ts（圣诞树 08）的副本。08 已冻结；09 为当前调参落点。
// 09 继承 08 的全部动画、互动礼盒、星冠与调参面板本地持久化逻辑；
// 互动礼盒沿用 08 的随机策略（无固定礼盒）；与 08 的差异仅在 THROW_GIFT_BAD_FRAMES[1]
// 额外剔除 46/47 缺陷帧，以及调参面板使用独立存储 key。
// 编号约定：每验收一版就复制成新文件递增编号，旧文件冻结不再改动。
import * as THREE from 'three';
import { motionOf, reducedMotion, type Quality } from '../core/quality';
import type { FrameCtx, ParticleScene, SceneInstance } from './types';
import { GIFT_ITEMS, showGiftReward, type GiftRewardHandle } from '../ui/giftReward';
import artZhouUrl from '../assets/art-words/zhou.webp?url';
import artTingUrl from '../assets/art-words/ting.webp?url';
import artYiUrl from '../assets/art-words/yi.webp?url';
import artWenUrl from '../assets/art-words/wen.webp?url';
import artTaoUrl from '../assets/art-words/tao.webp?url';
import artYanUrl from '../assets/art-words/yan.webp?url';
import { showSantaDialog, showSantaFarewell, type SantaDialogChoice, type SantaDialogHandle, type SantaFarewellHandle } from '../ui/santaDialog';
import santaPointsUrl from '../assets/santa-points.bin?url';
import santaThrowPointsUrl from '../assets/santa-throw-points.bin?url';
import santaCastPointsUrl from '../assets/santa-cast-points.bin?url';
import santaRetreatPointsUrl from '../assets/santa-retreat-points-tree8.bin?url';
import santaTurnPointsUrl from '../assets/santa-reindeer-turn-points.bin?url';
import santaTakeoffPointsUrl from '../assets/santa-takeoff-points.bin?url';
import santaGamePointsUrl from '../assets/santa-game-points.bin?url';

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
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/* 出场仪式时间轴（秒）：纯黑 → 灯珠自下而上逐颗点亮并照亮附近 → 星冠凝实
   → 炸开，光以球面波从树顶漫过整棵树和远景 → 全场亮起 */
const T_BEAD0 = 0.5;
const T_BEAD1 = 3.7;
const T_STAR = 3.75;
const T_BURST = 4.6;
const T_END = 6.0;
/** 星冠在世界空间的高度，炸开的球面波从这里向外推 */
const STAR_Y = TIP_Y + 0.46;
/** 顶部粒子五角星：静散等待 → 逐渐聚合凝实 → 保持到用户点击 → 点击炸开回落 */
const STAR_COND_GAP = 30;
const STAR_COND_IN = 2.4;
const STAR_COND_BURST = 0.8;
/** 点击炸开后四周粒子放射飞散的时长（秒），参考阶段一星核爆开 0.85s 的节奏 */
const STAR_SCATTER_DUR = 0.9;
/** 积雪节奏：从积雪起点到积满用多久 */
const SNOW_SPAN = 20;
/** 积雪延迟：星核引爆后等多久开始积雪、甩雪停下后等多久恢复积雪，两处共用这一个参数 */
const SNOW_DELAY = 0;
// 甩雪：旋转角速度超过 SHED_W0 才离心脱雪（慢拖和自转都甩不动），
// 超出部分每 rad/s 按 SHED_RATE 的速度甩落，每单位雪量抛 SHED_EMIT 颗雪粒。
// 下面这些默认值全部暴露在详情页右下角的调参面板里，可实时修改，并保存到浏览器本地
const SHED_W0 = 6;
const SHED_RATE = 0.34;
const SHED_EMIT = 8000;
// 池容量要接得住密度上限 15000 时一次全甩的在飞峰值（约 5000+），否则旧粒子会被中途回收
const SHED_POOL = 6000;

type Tree8PhaseKey = 'ceremony' | 'snow' | 'arrive' | 'talk' | 'throwGifts' | 'retreat';
type Tree8PhaseState = Record<Tree8PhaseKey, boolean>;
interface Tree8SnowParams {
  delay: number;
  span: number;
  shedW0: number;
  shedRate: number;
  shedEmit: number;
}
const SNOW_DEFAULTS: Tree8SnowParams = {
  delay: SNOW_DELAY,
  span: SNOW_SPAN,
  shedW0: SHED_W0,
  shedRate: SHED_RATE,
  shedEmit: SHED_EMIT,
};
const SNOW_LIMITS: Record<keyof Tree8SnowParams, [number, number]> = {
  delay: [0, 8],
  span: [5, 60],
  shedW0: [1, 10],
  shedRate: [0.1, 1.2],
  shedEmit: [4000, 15000],
};
const PHASE_DEFAULTS: Tree8PhaseState = {
  ceremony: false,
  snow: false,
  arrive: true,
  talk: true,
  throwGifts: true,
  retreat: true,
};
const PANEL_STORAGE_KEY = 'gifts-for-Ting:tree9-panel';

interface StoredPanelState {
  snow?: Partial<Record<keyof Tree8SnowParams, unknown>>;
  phases?: Partial<Record<Tree8PhaseKey, unknown>>;
}

function readStoredPanel(): StoredPanelState {
  try {
    const raw = window.localStorage.getItem(PANEL_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as StoredPanelState;
  } catch {
    return {};
  }
}

function loadSnowParams(): Tree8SnowParams {
  const out = { ...SNOW_DEFAULTS };
  const saved = readStoredPanel().snow;
  if (saved && typeof saved === 'object') {
    for (const key of Object.keys(SNOW_DEFAULTS) as Array<keyof Tree8SnowParams>) {
      const v = saved[key];
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      const [min, max] = SNOW_LIMITS[key];
      out[key] = Math.min(max, Math.max(min, v));
    }
  }
  return out;
}

function loadPhaseState(): Tree8PhaseState {
  const out = { ...PHASE_DEFAULTS };
  const saved = readStoredPanel().phases;
  if (saved && typeof saved === 'object') {
    for (const key of Object.keys(PHASE_DEFAULTS) as Tree8PhaseKey[]) {
      const v = saved[key];
      if (typeof v === 'boolean') out[key] = v;
    }
  }
  return out;
}

function savePanelState(snow: Tree8SnowParams, phases: Tree8PhaseState): void {
  try {
    window.localStorage.setItem(PANEL_STORAGE_KEY, JSON.stringify({ snow, phases }));
  } catch {
    // 隐私模式/存储被禁用时只保留本次会话状态
  }
}

function clearPanelState(): void {
  try {
    window.localStorage.removeItem(PANEL_STORAGE_KEY);
  } catch {
    // 同上
  }
}

// 阶段开关（详情页调参面板可切）：挂在模块作用域并持久化到浏览器本地；
// 场景构造时拍快照，所以开关「重进场景才生效」，不打断正在播的画面
const phaseState: Tree8PhaseState = loadPhaseState();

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
  attribute vec3 aCondense;
  attribute float aCondGain;
  attribute float aCondFill;
  attribute float aNeedle;
  attribute float aSnowBase;
  uniform float uCondense;
  uniform float uStarBurst;
  uniform float uBurstProg;
  uniform float uTime;
  uniform float uProj;
  uniform float uMotion;
  uniform float uRef;
  uniform float uBeam;
  uniform vec3 uSpot;
  uniform float uSpotI;
  uniform float uReveal;
  uniform float uLit;
  uniform float uWave;
  uniform float uGain;
  uniform float uDark;
  uniform float uSnow;
  uniform float uTreePurple;
  uniform float uPinkSnow;
  uniform vec3 uPurpleCol;
  uniform vec3 uPinkCol;
  varying vec3 vColor;
  varying float vFade;
  varying float vSnow;
  varying float vNeedle;
  const float BASE_Y = ${BASE_Y.toFixed(4)};
  const float HEIGHT = ${HEIGHT.toFixed(4)};
  const float STAR_Y = ${STAR_Y.toFixed(4)};
  const float MAX_R = ${MAX_R.toFixed(4)};

  // 星爆的球面波：半径越过这个点就点亮它，边缘做柔化
  float waveAt(vec3 p, float soft) {
    return 1.0 - smoothstep(uWave, uWave + soft, distance(p, vec3(0.0, STAR_Y, 0.0)));
  }
  // 积雪用的值噪声：让盖雪按空间成片，而不是每颗粒子各自散点变白
  float shash(vec3 p) {
    p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419));
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float snoise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n0 = shash(i);
    float n1 = shash(i + vec3(1.0, 0.0, 0.0));
    float n2 = shash(i + vec3(0.0, 1.0, 0.0));
    float n3 = shash(i + vec3(1.0, 1.0, 0.0));
    float n4 = shash(i + vec3(0.0, 0.0, 1.0));
    float n5 = shash(i + vec3(1.0, 0.0, 1.0));
    float n6 = shash(i + vec3(0.0, 1.0, 1.0));
    float n7 = shash(i + vec3(1.0, 1.0, 1.0));
    return mix(mix(mix(n0, n1, f.x), mix(n2, n3, f.x), f.y),
               mix(mix(n4, n5, f.x), mix(n6, n7, f.x), f.y), f.z);
  }
  void main() {
    vec3 p = mix(position, aCondense, uCondense);
    float scattering = (aCondFill > 0.5 && uBurstProg > 0.0) ? 1.0 : 0.0;
    // 炸开时只有填充粒子从星心向四周做抛物线抛射并落到屏幕下方；基础粒子沿 uCondense 直接展开成松散离散星
    float condFill = mix(1.0, smoothstep(0.25, 0.85, uCondense), aCondFill);
    if (scattering > 0.5) condFill = 1.0;
    float upness = clamp((p.y + 3.2) / 6.6, 0.0, 1.0);
    float sway = (1.0 - upness) * 0.05 + 0.012;
    float ph = aPhase * 6.283;
    p.x += sin(uTime * 0.75 + ph + p.y * 0.9) * sway * uMotion;
    p.z += cos(uTime * 0.61 + ph * 1.3) * sway * 0.8 * uMotion;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    // 参考阶段一星核爆开：从星心沿立体随机方向快速射出，三次缓出减速、收缩并淡出
    // 位移在相机视图空间算（星冠整体跟随相机再滚转 90°，局部 xy 与屏幕方向不一致）
    if (scattering > 0.5) {
      float k = uBurstProg;
      float e = 1.0 - pow(1.0 - k, 3.0);
      float th = fract(aPhase * 7.13) * 6.2831853;
      float cz = fract(aPhase * 5.17) * 2.0 - 1.0;
      float sr = sqrt(max(1.0 - cz * cz, 0.0));
      vec3 dir = vec3(cos(th) * sr, sin(th) * sr, cz);
      float spd = mix(0.55, 1.15, fract(aPhase * 3.71));
      mv.xyz += dir * spd * e * 6.6;
    }
    float dist = -mv.z;
    float tw = 0.5 + 0.5 * sin(uTime * (1.4 + aTwinkle * 2.2) + ph);
    float puls = 1.0 + aTwinkle * 0.55 * (tw - 0.5);

    // uDark=1：点灯阶段整棵树是黑的，亮度全部来自灯串——扫过的高度保持点亮
    // （灯珠还亮着），刚扫过的一段更亮，当前灯珠附近还有暖色近场光；
    // uDark=2：随星爆的球面波整体淡入（星空等远景）；uDark=0 自带开关。
    float darkF;
    float hot = 0.0;
    if (uDark < 0.5) {
      darkF = 1.0;
    } else if (uDark < 1.5) {
      float h = clamp((p.y - BASE_Y) / HEIGHT, 0.0, 1.0);
      float behind = uBeam - h;
      float mottle = 0.6 + 0.4 * sin(p.x * 4.3 + p.z * 3.7 + ph * 1.7);
      // 扫过的区域保持点亮，刚扫过的一段更亮；未扫到的只留一丝轮廓。
      // 针叶是加性叠加的几万个点，darkF 只要 0.02 就已经很明显，量级要压住。
      float wake = behind > 0.0 ? 0.45 + 0.55 * exp(-behind * 2.2) : exp(behind * 7.0) * 0.05;
      // 光主要落在树身附近，飘在外的浮尘只吃近场光
      float spill = exp(-max(length(p.xz) - (MAX_R * (1.0 - h) + 0.3), 0.0) * 0.85);
      vec3 ds = p - uSpot;
      float d2 = dot(ds, ds);
      hot = exp(-d2 * 4.2) * uSpotI;
      float halo = exp(-d2 * 0.5) * uSpotI;
      float lit = uLit * (0.0016 + wake * (0.052 + 0.02 * mottle) * spill + hot * 0.95 + halo * 0.22);
      float rev = waveAt(p, 1.2);
      darkF = mix(min(lit, 1.0), 1.0, rev);
      hot *= 1.0 - rev;
    } else {
      darkF = waveAt(p, 3.0) * uReveal;
    }

    // 积雪：uSnow 0→1。连成片的块状积雪用空间噪声当门槛——噪声高的整片先盖住，
    // 随雪量向外长、彼此连通；颗粒再带一点 aPhase 的随机粉雪撒在片外。
    // 值噪声天然对比度低，先拉开再当门槛，否则片会被颗粒抖动淹没、只剩粉感。
    // 高处的枝略微先积，盖住的颗粒胀大一点，雪才有厚度而不是染色
    float hsn = clamp((p.y - BASE_Y) / HEIGHT, 0.0, 1.0);
    float field = 0.62 * snoise(position * vec3(1.05, 0.85, 1.05)) + 0.38 * snoise(position * 2.6 + 7.31);
    field = clamp(0.5 + (field - 0.5) * 1.7, 0.0, 1.0);
    float gate = field * 0.82 + aPhase * 0.18;
    vSnow = smoothstep(gate, gate + 0.1, uSnow * 1.3 - (1.0 - hsn) * 0.1);

    float condDim = 1.0 - 0.92 * smoothstep(0.45, 0.96, uCondense) * (1.0 - smoothstep(0.0, 0.18, uStarBurst));
    gl_PointSize = min(aSize * puls * (1.0 + uCondense * (0.1 + 0.3 * aCondGain)) * (0.35 + 0.65 * condFill) * (0.3 + 0.7 * condDim) * (1.0 + 0.45 * uStarBurst) * mix(1.0, 2.5 * (1.0 - 0.65 * uBurstProg), scattering) * (1.0 + 1.3 * hot + 0.4 * vSnow) * uProj / max(dist, 0.2), 110.0);
    vec4 clip = projectionMatrix * mv;
    gl_Position = clip;

    float scatterFade = 1.0;
    if (scattering > 0.5) {
      scatterFade = (1.0 - uBurstProg) * (1.0 - uBurstProg);
    }
    vec3 baseCol = aColor * (1.0 - aTwinkle * 0.45 + aTwinkle * 0.9 * tw) * uGain * darkF * condFill
           * (1.0 + uCondense * (0.15 + 0.85 * aCondGain)) * (1.0 + 0.55 * uStarBurst) * condDim * scatterFade;
    if (scattering > 0.5) {
      baseCol = vec3(1.0, 0.94, 0.84) * uGain * darkF * (1.0 + 0.55 * uStarBurst) * scatterFade;
    }
    float lum = dot(baseCol, vec3(0.2126, 0.7152, 0.0722));
    vec3 purpleTarget = uPurpleCol * (lum / max(dot(uPurpleCol, vec3(0.2126, 0.7152, 0.0722)), 1e-3));
    baseCol = mix(baseCol, purpleTarget, aNeedle * uTreePurple);
    vec3 pinkTarget = uPinkCol * (lum / max(dot(uPinkCol, vec3(0.2126, 0.7152, 0.0722)), 1e-3));
    baseCol = mix(baseCol, pinkTarget, aSnowBase * uPinkSnow);
    vColor = baseCol + vec3(1.0, 0.90, 0.76) * hot * 0.6;
    vNeedle = aNeedle * uTreePurple;
    // 按相对相机的距离衰减。用绝对距离的话整棵树会一起变暗，看着就发闷
    vFade = clamp(1.0 - (dist - uRef) * 0.085, 0.6, 1.12);
  }
`;

const SPARK_F = /* glsl */ `
  precision highp float;
  uniform float uBoost;
  uniform vec3 uSnowTint;
  uniform vec3 uPurpleCol;
  varying vec3 vColor;
  varying float vFade;
  varying float vSnow;
  varying float vNeedle;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r = dot(d, d);
    if (r > 0.25) discard;
    float core = 1.0 - r * 4.0;
    float a = core * core * core;
    a += pow(core, 9.0) * 1.6;
    // 积雪：盖住的针叶压成安静的冷白（uSnow 只挂在树冠材质上，灯串树干不受影响）
    vec3 c = mix(vColor, uSnowTint, vSnow * 0.88) * uBoost;
    // 紫色树模式：只染露出的针叶；满雪被雪完全盖住时保持正常雪色，
    // 甩掉积雪后露出的针叶才显紫色（换色过程对用户不可见）
    float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
    vec3 purp = uPurpleCol * (lum / max(dot(uPurpleCol, vec3(0.2126, 0.7152, 0.0722)), 1e-3));
    c = mix(c, purp, vNeedle * (1.0 - vSnow));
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

// 灯珠：一颗大而软的暖光点。aOrder 是它在螺旋上的顺序，uBeam 越过它时点亮并闪一下。
const BULB_V = /* glsl */ `
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aPhase;
  attribute float aOrder;
  uniform float uTime;
  uniform float uProj;
  uniform float uRef;
  uniform float uBeam;
  uniform float uLit;
  varying vec3 vColor;
  varying float vFade;
  void main() {
    vec3 p = position;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float dist = -mv.z;

    // 灯珠不是瞬亮，而是零点几秒内暖起来，之后持续发亮并轻微呼吸
    float age = uBeam - aOrder;
    float on = uLit * smoothstep(-0.012, 0.045, age);
    float pop = age > 0.0 ? exp(-age * 7.0) : 0.0;
    float tw = 0.5 + 0.5 * sin(uTime * (1.1 + aPhase * 2.4) + aPhase * 6.283);
    float vary = 0.78 + 0.44 * fract(aPhase * 5.31);
    float bri = on * (1.0 + (4.0 + 4.0 * fract(aPhase * 2.17)) * pop) * (0.82 + 0.18 * tw) * vary;

    gl_PointSize = min(aSize * (1.0 + 0.55 * pop) * uProj / max(dist, 0.2), 190.0);
    gl_Position = projectionMatrix * mv;
    vColor = aColor * bri;
    vFade = clamp(1.0 - (dist - uRef) * 0.085, 0.6, 1.12);
  }
`;

const BULB_F = /* glsl */ `
  precision highp float;
  uniform float uBoost;
  varying vec3 vColor;
  varying float vFade;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r = length(d);
    if (r > 0.5) discard;
    // 可见光斑只留紧贴灯珠的一小圈：真正照亮树身和雪花的是 uSpot/wake 那一套，不受这里影响
    float core = 1.0 - smoothstep(0.04, 0.32, r);
    float halo = 1.0 - smoothstep(0.0, 0.4, r);
    float a = pow(core, 3.0) * 1.6 + pow(halo, 3.4) * 0.12;
    vec3 c = vColor * uBoost * a * vFade;
    gl_FragColor = vec4(c, a * vFade);
  }
`;

// 星冠炸开的碎片：从星心沿随机方向飞散，0.55s 内淡出
const BURST_V = /* glsl */ `
  attribute vec3 aDir;
  attribute float aSpd;
  attribute float aSize;
  uniform float uProj;
  uniform float uBurstT;
  varying float vA;
  void main() {
    float k = clamp(uBurstT / 0.85, 0.0, 1.0);
    float e = 1.0 - pow(1.0 - k, 3.0);
    vec3 p = position + aDir * aSpd * e * 6.6;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = min(aSize * (1.0 - 0.65 * k) * uProj / max(-mv.z, 0.3), 150.0);
    gl_Position = projectionMatrix * mv;
    vA = (1.0 - k) * (1.0 - k);
  }
`;

const BURST_F = /* glsl */ `
  precision highp float;
  varying float vA;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r = dot(d, d);
    if (r > 0.25) discard;
    float a = pow(1.0 - r * 4.0, 3.0) * vA;
    gl_FragColor = vec4(vec3(1.0, 0.94, 0.84) * a, a);
  }
`;

// 全屏闪光：星爆那一刻轻轻提亮整块 slot（不做纯白遮屏，树要始终看得见）
const FLASH_F = /* glsl */ `
  precision highp float;
  uniform float uFlash;
  void main() {
    gl_FragColor = vec4(vec3(1.0, 0.96, 0.88) * uFlash, 1.0);
  }
`;

/* ---------------- 阶段三：圣诞老人出场（参考片逐帧粒子动画） ----------------
   31 帧抠图（圣诞老人出场动画/抠图输出_20261213_165820，0~3.75s）经
   temp/santa-points/gen_points.py 自适应采样成 santa-points.bin：
   平坦区块出 1 个 ½ 分辨率大点，细节/边缘区块逐像素补小点，每点保留
   预乘 alpha 的源像素颜色。播放时按源片时间戳整帧硬切——源片本身就是
   低帧率动画，硬切才与源片逐帧一致；不做绑定/插值/形变，队形内部
   粒子永远保持采样原位。整队只叠加一段画面外滑入的刚体平移，落地后
   常驻树旁，脚下留暖金光池。 */
const SANTA_V = /* glsl */ `
  attribute vec3 aColor;   // 预乘 alpha 的源像素色（sRGB 编码）
  attribute float aSize;   // 画布单位（px）点径（=2×网格距），uScale 折算成世界单位
  attribute float aSnow;   // 礼盒顶点归一化高度/斑驳权重（0 底 1 顶），用于从顶部向下覆雪
  uniform float uProj;
  uniform float uScale;
  uniform float uSize;
  uniform float uGlow;
  uniform float uSnowCap;  // 礼盒覆雪进度 0..1（仅积雪压落礼盒非零）
  uniform vec3 uSnowTint;
  varying vec3 vColor;
  // 合成器（stage.ts COMPOSITE_F）把 RT 内容当线性色：aces(c*1.1) 后 pow(1/2.2)
  // 输出屏幕，树/天空的颜色都是照这条曲线调出来的。源像素是 sRGB 值，直接写 RT
  // 会被两次提亮洗成粉白（红 173,51,37 → 显示 230,150,120）。预补偿：写入
  // acesInv(s^2.2)/1.1，合成器逐像素还原成源色。
  vec3 acesInv(vec3 y) {
    vec3 A = vec3(2.43) * y - vec3(2.51);
    vec3 B = vec3(0.59) * y - vec3(0.03);
    vec3 disc = sqrt(max(B * B - 4.0 * A * (0.14 * y), vec3(0.0)));
    return (-B - disc) / (2.0 * A);
  }
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(aSize * uSize * uScale * uProj / max(-mv.z, 0.2), 1.1, 42.0 * uSize);
    gl_Position = projectionMatrix * mv;
    vec3 lin = acesInv(pow(max(aColor, vec3(0.0)), vec3(2.2))) / 1.1;
    // 覆雪：随 uSnowCap 增大，雪线从礼盒顶部向下压，白色逐步盖住本体；uSnowCap=0 时完全不生效
    float snowEdge = 1.05 - pow(uSnowCap, 0.85) * 0.63;
    float snowMask = smoothstep(snowEdge, snowEdge + 0.12, aSnow) * 0.86;
    lin = mix(lin, uSnowTint, snowMask);
    // 1.2 上限：纯白要 ~6.6 线性才显示 255，会大幅越过 bloom 阈值(1.0)产生光晕；
    // 压到 1.2 显示 ~236，肉眼几乎无感且基本不进辉光
    vColor = min(lin, vec3(1.2)) * uGlow;
  }
`;

const SANTA_F = /* glsl */ `
  precision highp float;
  varying vec3 vColor;
  uniform float uGlow;
  uniform float uCover;
  void main() {
    // 乘积 tent 剖面（bilinear 单位分解）：点径恰为 2×网格距时，格点叠加场
    // 在任意缩放/亚像素相位下恒等于源图亮度，随视角漂移不会出现
    // 圆片铺不满方格导致的暗格/条纹/黑点。
    vec2 q = max(vec2(0.0), 1.0 - abs(gl_PointCoord - 0.5) * 2.0);
    float a = q.x * q.y;
    // uCover 只给 alpha-over 的互动礼盒调高：把单点覆盖率抬高到相邻四点叠加后
    // 接近 1，否则点阵覆盖率只有 ~0.7，背后的光束/雪点会透出来；加色层保持 1
    float cov = min(1.0, a * uCover);
    float al = cov * clamp(uGlow, 0.0, 1.0);
    gl_FragColor = vec4(vColor * cov, al);
  }
`;

/* 互动礼盒的金色射线光束：多组旋转金色射线 + 中心辉光 + 向外流动亮带 + 忽明忽暗；
   预乘 alpha 混合，盖在亮白雪树上仍保持金色可读。 */
const RAYS_BEAM_V = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const RAYS_BEAM_F = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform float uGlow;
  uniform float uSeed;
  uniform float uSnowCutY; // 覆雪分界线（光束平面 y，1.2=不遮挡）：线上方被雪盖住的部分不显示金色射线
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;
    float ang = atan(p.y, p.x);
    float rot = uTime * 1.15 + uSeed;
    // 射线从礼盒边缘（内圈）起势，向外渐隐；三组不同密度/亮度的光束叠加并同步旋转
    float inner = smoothstep(0.06, 0.30, r);
    float outer = pow(max(0.0, 1.0 - r), 1.05);
    float beamA = pow(max(0.0, cos(ang * 7.0 + rot * 2.0)), 2.6);
    float beamB = pow(max(0.0, cos(ang * 11.0 + rot * 3.15 + 0.9)), 5.5);
    float beamC = pow(max(0.0, cos(ang * 17.0 + rot * 4.86 + 2.1)), 11.0);
    // 每条射线忽明忽暗 + 沿半径向外流动的亮带，形成能量向外喷射感
    float flick = 0.62 + 0.38 * sin(uTime * 3.6 + ang * 9.0 + uSeed * 2.0);
    float flow = 0.68 + 0.32 * sin(r * 13.0 - uTime * 7.0 + ang * 2.0);
    float rays = (beamA * 1.0 + beamB * 0.75 + beamC * 0.6) * flick * flow;
    float core = exp(-r * r * 14.0) * 1.15 + exp(-r * r * 3.6) * 0.35;
    float coreMask = 1.0 - smoothstep(0.62, 1.0, r);
    float wave = sin(p.x * 4.6 + uSeed * 4.0) * 0.09 + sin(p.x * 9.3 - uSeed * 2.3) * 0.045;
    float cutY = uSnowCutY + wave * clamp((1.2 - uSnowCutY) * 0.9, 0.0, 1.0);
    float snowMask = 1.0 - smoothstep(cutY - 0.09, cutY + 0.09, p.y);
    float a = clamp((rays * inner * outer * 1.25 + core * coreMask) * uGlow, 0.0, 1.0) * snowMask;
    vec3 col = mix(
      vec3(1.55, 0.72, 0.09),
      vec3(2.35, 1.72, 0.66),
      clamp(rays * 0.55 + core * 0.9, 0.0, 1.0)
    );
    gl_FragColor = vec4(col * a, a);
  }
`;

/* 落地扬起的雪雾：CPU 池，位置/透明度每帧写回 */
const POOF_V = /* glsl */ `
  attribute float aA;
  attribute float aSize;
  uniform float uProj;
  varying float vA;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = min(aSize * uProj / max(-mv.z, 0.2), 40.0);
    gl_Position = projectionMatrix * mv;
    vA = aA;
  }
`;

const POOF_F = /* glsl */ `
  precision highp float;
  uniform vec3 uSnowTint;
  varying float vA;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r = length(d);
    if (r > 0.5) discard;
    float a = pow(1.0 - smoothstep(0.0, 0.5, r), 2.6) * vA;
    gl_FragColor = vec4(uSnowTint * a, a);
  }
`;

/* 施法期从圣诞老人手里向左上方蔓延的五彩粒子：CPU 池，位置/透明度/色相每帧写回 */
const CAST_SPARK_V = /* glsl */ `
  attribute float aA;
  attribute float aSize;
  attribute float aHue;
  uniform float uProj;
  varying float vA;
  varying float vHue;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = min(aSize * uProj / max(-mv.z, 0.2), 64.0);
    gl_Position = projectionMatrix * mv;
    vA = aA;
    vHue = aHue;
  }
`;

const CAST_SPARK_F = /* glsl */ `
  precision highp float;
  varying float vA;
  varying float vHue;
  vec3 hue2rgb(float h) {
    vec3 k = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return k;
  }
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r = length(d);
    if (r > 0.5) discard;
    float core = pow(1.0 - smoothstep(0.0, 0.5, r), 2.4);
    float a = core * vA;
    vec3 c = mix(hue2rgb(vHue), vec3(1.0, 0.96, 0.9), core * 0.35) * 1.75;
    gl_FragColor = vec4(c * a, a);
  }
`;

/* 圣诞老人落地后脚下的暖金光池 */
const SANTA_POOL_F = /* glsl */ `
  precision highp float;
  uniform float uI;
  varying vec2 vUv;
  void main() {
    float d = length(vUv - 0.5) * 2.0;
    float a = pow(max(0.0, 1.0 - d), 3.0) * uI;
    gl_FragColor = vec4(vec3(1.0, 0.75, 0.42) * a * 0.5, a);
  }
`;

const PLANE_V = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// 星冠实体：从出场第一帧就挂在树顶，灯珠爬到顶端才被点亮，星爆后交给粒子星辉。
// 尖角五角星 SDF 和一个小圆盘做平滑并集，星尖和星凹都被抹圆，边缘也给宽一档柔化。
const STAR_F = /* glsl */ `
  precision highp float;
  uniform float uGain;
  uniform float uIgnite;
  uniform vec2 uSweepDir;
  uniform float uSweepI;
  uniform float uRf;
  varying vec2 vUv;
  float sdStar5(vec2 p, float r, float rf) {
    const vec2 k1 = vec2(0.809016994375, -0.587785252292);
    const vec2 k2 = vec2(-k1.x, k1.y);
    p.x = abs(p.x);
    p -= 2.0 * max(dot(k1, p), 0.0) * k1;
    p -= 2.0 * max(dot(k2, p), 0.0) * k2;
    p.x = abs(p.x);
    p.y -= r;
    vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0.0, 1.0);
    float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
    return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
  }
  float smin(float a, float b, float k) {
    float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
  }
  void main() {
    vec2 q = vUv * 2.0 - 1.0;
    // 粒子五角星的第一个星尖在局部 +X，这里把 SDF 的尖也对到 +X，两者同向才接得上
    q = vec2(-q.y, q.x) * 1.34;
    float d = smin(sdStar5(q, 1.0, uRf), length(q) - 0.42, 0.26);
    float body = smoothstep(0.06, -0.05, d);

    // 卡通体积：贴边一道偏深的金色描边，往里过渡到暖黄，再叠柔和高光。
    // 平涂单色会读成 2D 贴纸，这几层叠在一起才有充气的鼓包感。
    float dm = -d;
    float edge = smoothstep(0.0, 0.09, dm);
    float dome = smoothstep(0.17, 0.44, dm);
    vec3 plump = mix(vec3(0.58, 0.32, 0.07), vec3(0.98, 0.66, 0.17), edge);
    plump = mix(plump, vec3(1.0, 0.87, 0.48), dome * 0.7);

    // 灯珠是绕着树一圈圈转上来的：uSweepDir 是星面上指向当前灯珠的方向。
    // 被扫到的一侧更亮、灯转走后暗回去，高光也贴着灯绕，而不是钉死在一个角上。
    // 亮暗用沿该方向的线性投影，不用星面角度：角度在星心附近变化快得多，
    // 过渡带会被压进星中心读成一条硬分界线；线性投影的过渡带整个星面等宽
    float fq = dot(q, uSweepDir);
    float sweep = smoothstep(-0.6, 1.0, fq);
    float dirI = sweep * uSweepI;
    vec2 hq = q - uSweepDir * 0.3;
    plump *= 1.0 - 0.32 * uSweepI + 0.5 * dirI;
    plump += vec3(1.0, 0.92, 0.66) * exp(-dot(hq, hq) * 15.0) * (0.14 + 0.5 * dirI);

    // 整体亮度仍随灯珠爬升抬升，但暖区不按高度排队，而是灯扫到哪就亮到哪
    float warm = clamp(uIgnite * 1.25 - 0.18 + dirI * 0.55, 0.0, 1.0);
    vec3 col = mix(vec3(0.30, 0.44, 0.42) * 0.022, plump, warm);

    // 未点亮时只留一层很薄的贴身暗边，点亮后光晕才铺开，并且偏向灯所在的一侧
    float halo = exp(-max(d, 0.0) * mix(9.0, 6.0, uIgnite)) * (1.0 - body);
    vec3 lit = col * body + vec3(1.0, 0.72, 0.26) * halo * 0.45 * uIgnite * (0.45 + 0.55 * sweep);
    float a = clamp(body + halo * 0.35 * uIgnite, 0.0, 1.0);
    gl_FragColor = vec4(lit * uGain, a);
  }
`;

// 星爆的局部光晕：以星心为中心向外扩一圈暖光，先照亮树顶再漫下来，不做纯白遮屏
const STARFLASH_F = /* glsl */ `
  precision highp float;
  uniform float uBurstT;
  varying vec2 vUv;
  void main() {
    float k = clamp(uBurstT / 0.8, 0.0, 1.0);
    float e = 1.0 - pow(1.0 - k, 2.6);
    vec2 q = vUv * 2.0 - 1.0;
    float r = length(q) / mix(0.12, 1.0, e);
    float core = exp(-r * r * 5.0);
    float a = core * (1.0 - k) * (1.0 - k) * 0.9;
    gl_FragColor = vec4(vec3(1.0, 0.92, 0.80) * a, a);
  }
`;
const SNOW_V = /* glsl */ `
  attribute vec3 aSeed;
  attribute float aSize;
  uniform float uTime;
  uniform float uProj;
  uniform float uMotion;
  uniform float uFall;
  uniform vec3 uSpotW;
  uniform float uSpotI;
  uniform float uReveal;
  uniform float uWave;
  uniform float uLit;
  varying float vA;
  varying float vSoft;
  varying float vWarm;
  const float STAR_Y = ${STAR_Y.toFixed(4)};
  void main() {
    vec3 p = position;
    float fall = mod(p.y - uTime * aSeed.y * 1.35 * uMotion, uFall);
    p.y = fall - 4.2;
    p.x += sin(uTime * 0.55 * uMotion + aSeed.x * 6.283 + p.y * 0.35) * aSeed.z;
    p.z += cos(uTime * 0.43 * uMotion + aSeed.x * 5.112 + p.y * 0.28) * aSeed.z * 0.85;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float dist = -mv.z;
    gl_PointSize = min(aSize * (1.0 + 0.3 * uLit) * uProj / max(dist, 0.3), 150.0);
    gl_Position = projectionMatrix * mv;

    float edge = smoothstep(0.0, 1.8, fall) * (1.0 - smoothstep(uFall - 2.6, uFall, fall));
    float near = 1.0 - smoothstep(-1.6, 0.4, mv.z);
    // 雪一直在下：点灯阶段有一层很淡的底光能看见飘雪，灯珠附近一小圈被照得更亮更暖，
    // 星爆的波前推过来才整体亮起
    vec3 ds = p - uSpotW;
    float d2 = dot(ds, ds);
    float core = exp(-d2 * 3.4) * uSpotI;
    float halo = exp(-d2 * 0.6) * uSpotI;
    float rev = 1.0 - smoothstep(uWave, uWave + 7.0, distance(p, vec3(0.0, STAR_Y, 0.0)));
    float amb = uLit * 0.26;
    vA = edge * near * clamp(1.0 - (dist - 8.0) / 26.0, 0.25, 1.0) * (amb + rev * uReveal * 0.95 + core * 2.6 + halo * 1.0);
    vWarm = clamp(core * 1.6 + halo * 0.3, 0.0, 1.0);
    vSoft = aSeed.z;
  }
`;

/* 甩雪：被旋转甩出的积雪，CPU 粒子池每帧写回位置和剩余寿命 */
const SHED_V = /* glsl */ `
  attribute float aSize;
  attribute float aLife;
  uniform float uProj;
  varying float vA;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float dist = -mv.z;
    vA = aLife * aLife;
    gl_PointSize = min(aSize * (0.55 + 0.45 * aLife) * uProj / max(dist, 0.3), 90.0);
    gl_Position = projectionMatrix * mv;
  }
`;
const SHED_F = /* glsl */ `
  precision highp float;
  uniform vec3 uSnowTint;
  varying float vA;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r = length(d);
    if (r > 0.5 || vA <= 0.004) discard;
    float a = smoothstep(0.5, 0.06, r) * vA;
    gl_FragColor = vec4(uSnowTint * a * 0.95, a * 0.95);
  }
`;

interface Attrs {
  pos: Float32Array;
  col: Float32Array;
  siz: Float32Array;
  pha: Float32Array;
  twk: Float32Array;
  cond?: Float32Array;
  condGain?: Float32Array;
  condFill?: Float32Array;
  needle?: Float32Array;
  snowBase?: Float32Array;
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
  g.setAttribute('aCondense', new THREE.Float32BufferAttribute(a.cond ?? new Float32Array(a.pos.length), 3));
  g.setAttribute('aCondGain', new THREE.Float32BufferAttribute(a.condGain ?? new Float32Array(a.siz.length), 1));
  g.setAttribute('aCondFill', new THREE.Float32BufferAttribute(a.condFill ?? new Float32Array(a.siz.length), 1));
  g.setAttribute('aNeedle', new THREE.Float32BufferAttribute(a.needle ?? new Float32Array(a.siz.length), 1));
  g.setAttribute('aSnowBase', new THREE.Float32BufferAttribute(a.snowBase ?? new Float32Array(a.siz.length), 1));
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
const BULBS = ['#fff6e2', '#ffe0a8', '#ff6b7a', '#7fd6ff', '#c8ff9e'].map((h) => new THREE.Color(h));

function buildCanopy(n: number): THREE.BufferGeometry {
  const a = attrs(n);
  const needle = new Float32Array(n);
  a.needle = needle;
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
      needle[i] = 1;
    } else {
      c.copy(PAL.mid).lerp(PAL.deep, (u - 0.45) / 0.55);
      needle[i] = 1;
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

const STAR_TIP = 0.78;
const STAR_NOTCH = STAR_TIP * 0.4;
const STAR_SECTOR = (Math.PI * 2) / 5;
function starShapeR(ang: number): number {
  let d = ((ang % STAR_SECTOR) + STAR_SECTOR) % STAR_SECTOR;
  d = Math.min(d, STAR_SECTOR - d);
  return STAR_TIP - (STAR_TIP - STAR_NOTCH) * Math.pow(d / (STAR_SECTOR / 2), 0.9);
}
/** 凝实态统一收拢到星形的这个比例，射线也折进星体内部补密度 */
const STAR_COND_R = 0.5;

function buildStar(n: number, sizeMul: number): THREE.BufferGeometry {
  const a = attrs(n);
  a.cond = new Float32Array(n * 3);
  a.condGain = new Float32Array(n);
  const warm = new THREE.Color('#fff3cf');
  const gold = new THREE.Color('#ffc45e');
  const c = new THREE.Color();
  const TIP = STAR_TIP;
  const COND = STAR_COND_R;
  for (let i = 0; i < n; i++) {
    let x: number, y: number, b: number, size: number;
    let cx: number, cy: number, cg: number;
    const z = (rnd() - 0.5) * 0.05;
    const roll = rnd();
    if (i < 8) {
      x = (rnd() - 0.5) * 0.07;
      y = (rnd() - 0.5) * 0.07;
      cx = x * 0.72;
      cy = y * 0.72;
      cg = 0;
      b = range(3.2, 4.6);
      size = range(0.045, 0.062);
    } else if (roll < 0.55) {
      const ang = rnd() * Math.PI * 2;
      const sr = starShapeR(ang);
      const rr = sr * range(0.9, 1.03);
      x = Math.cos(ang) * rr;
      y = Math.sin(ang) * rr;
      const cr = sr * (COND + range(-0.012, 0.012));
      cx = Math.cos(ang) * cr;
      cy = Math.sin(ang) * cr;
      cg = 0;
      b = range(2.8, 4.6);
      size = range(0.02, 0.036);
    } else if (roll < 0.86) {
      const ang = rnd() * Math.PI * 2;
      const sr = starShapeR(ang);
      const rr = Math.sqrt(rnd()) * sr * 0.85;
      x = Math.cos(ang) * rr;
      y = Math.sin(ang) * rr;
      const cr = Math.sqrt(rnd()) * sr * 0.85 * COND;
      cx = Math.cos(ang) * cr;
      cy = Math.sin(ang) * cr;
      cg = 1.2;
      b = range(0.7, 1.5);
      size = range(0.016, 0.028);
    } else {
      const k = Math.floor(rnd() * 4);
      const ang = (k * Math.PI) / 2 + Math.PI / 4;
      const d = Math.pow(rnd(), 0.65) * TIP * 1.45;
      const perp = (rnd() - 0.5) * 0.04 * (1 + d * 3);
      x = Math.cos(ang) * d + Math.cos(ang + Math.PI / 2) * perp;
      y = Math.sin(ang) * d + Math.sin(ang + Math.PI / 2) * perp;
      const cr = Math.sqrt(rnd()) * starShapeR(ang) * 0.85 * COND;
      cx = Math.cos(ang) * cr;
      cy = Math.sin(ang) * cr;
      cg = 2.2;
      b = range(0.7, 1.4) * Math.max(0.15, 1 - d / (TIP * 1.5));
      size = range(0.014, 0.026);
    }
    a.pos[i * 3] = x;
    a.pos[i * 3 + 1] = y;
    a.pos[i * 3 + 2] = z;
    a.cond[i * 3] = cx;
    a.cond[i * 3 + 1] = cy;
    a.cond[i * 3 + 2] = z * 0.5;
    a.condGain[i] = cg;
    c.copy(warm).lerp(gold, rnd() * 0.7);
    a.col[i * 3] = c.r * b;
    a.col[i * 3 + 1] = c.g * b;
    a.col[i * 3 + 2] = c.b * b;
    a.siz[i] = size * sizeMul;
    a.pha[i] = rnd();
    a.twk[i] = range(0.25, 0.6);
  }
  return sparkGeometry(a);
}

/** 凝实时才出现的填充粒子：收缩阶段直接在缩小后的五角星内部均匀淡入（aCondFill=0 不可见），
    不从星体外围聚拢，避免出现先收缩、外围再冒粒子二次收缩的观感 */
function buildStarFill(n: number): THREE.BufferGeometry {
  const a = attrs(n);
  a.cond = new Float32Array(n * 3);
  a.condGain = new Float32Array(n);
  a.condFill = new Float32Array(n);
  const warm = new THREE.Color('#ffe6ad');
  const gold = new THREE.Color('#ffb93e');
  const deep = new THREE.Color('#ff9f28');
  const c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const ang = rnd() * Math.PI * 2;
    const sr = starShapeR(ang);
    // sqrt 采样保证实心星面内密度均匀；直接落在最终缩小星形内部
    const cr = Math.sqrt(rnd()) * sr * STAR_COND_R * 0.97;
    const px = Math.cos(ang) * cr;
    const py = Math.sin(ang) * cr;
    const pz = (rnd() - 0.5) * 0.02;
    a.pos[i * 3] = px;
    a.pos[i * 3 + 1] = py;
    a.pos[i * 3 + 2] = pz;
    a.cond[i * 3] = px;
    a.cond[i * 3 + 1] = py;
    a.cond[i * 3 + 2] = pz;
    c.copy(warm).lerp(gold, range(0.45, 1));
    if (rnd() < 0.35) c.lerp(deep, range(0.2, 0.5));
    const b = range(0.6, 1.2);
    a.col[i * 3] = c.r * b;
    a.col[i * 3 + 1] = c.g * b;
    a.col[i * 3 + 2] = c.b * b;
    a.siz[i] = range(0.016, 0.03);
    a.pha[i] = rnd();
    a.twk[i] = range(0.1, 0.35);
    a.condGain[i] = 1.2;
    a.condFill[i] = 1;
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
  a.snowBase = new Float32Array(n).fill(1);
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

/** 灯串螺旋上的第 f(0 底 → 1 顶) 颗灯珠的位置，点灯光斑也走这条线 */
function bulbAt(f: number, out: THREE.Vector3): THREE.Vector3 {
  const u = 0.985 - 0.955 * f;
  const ang = f * Math.PI * 2 * HELIX_TURNS;
  const R = surfaceRadius(u) * 1.1 + 0.13;
  return out.set(Math.cos(ang) * R, yFromU(u), Math.sin(ang) * R);
}

function buildBulbs(n: number): THREE.BufferGeometry {
  const pos = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  const siz = new Float32Array(n);
  const pha = new Float32Array(n);
  const ord = new Float32Array(n);
  const c = new THREE.Color();
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const f = n === 1 ? 0 : i / (n - 1);
    bulbAt(f, v);
    pos[i * 3] = v.x;
    pos[i * 3 + 1] = v.y;
    pos[i * 3 + 2] = v.z;
    c.copy(i % 5 === 2 ? BULBS[2 + Math.floor(rnd() * 3)] : BULBS[Math.floor(rnd() * 2)]);
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
    siz[i] = range(0.15, 0.22);
    pha[i] = rnd();
    ord[i] = f;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aColor', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aSize', new THREE.Float32BufferAttribute(siz, 1));
  g.setAttribute('aPhase', new THREE.Float32BufferAttribute(pha, 1));
  g.setAttribute('aOrder', new THREE.Float32BufferAttribute(ord, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 40);
  return g;
}

function buildBurst(n: number): THREE.BufferGeometry {
  const pos = new Float32Array(n * 3);
  const dir = new Float32Array(n * 3);
  const siz = new Float32Array(n);
  const spd = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const th = rnd() * Math.PI * 2;
    const ph = Math.acos(range(-1, 1));
    dir[i * 3] = Math.sin(ph) * Math.cos(th);
    dir[i * 3 + 1] = Math.cos(ph);
    dir[i * 3 + 2] = Math.sin(ph) * Math.sin(th);
    siz[i] = range(0.05, 0.17);
    spd[i] = range(0.55, 1.15);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aDir', new THREE.Float32BufferAttribute(dir, 3));
  g.setAttribute('aSize', new THREE.Float32BufferAttribute(siz, 1));
  g.setAttribute('aSpd', new THREE.Float32BufferAttribute(spd, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 14);
  return g;
}

/* ---------------- 阶段三：圣诞老人出场 ---------------- */
const POOF_POOL = 160;
// 施法期五彩粒子池：从左下角圣诞老人手部喷出，向左上方（树/夜空方向）蔓延并逐渐淡出
const CAST_SPARK_POOL = 320;
// 施法手「手心」（棕手套中心）在 santaGroup 局部 px 的位置（锚点 SANTA_AX/AY，y 向上），
// 与 SANTA_CAST_T 各帧一一对应（取自 2-2 抠图帧手套中心，不是白袖口）
const CAST_HAND_PX: Array<[number, number]> = [
  [-224, 78],
  [-310, 91],
  [-347, 142],
  [-348, 179],
  [-336, 220],
  [-340, 222],
  [-346, 166],
  [-310, 90],
];
const SANTA_Z = 0.9;       // 队形所在的世界深度（树中心略靠前）
// 源片 31 帧的时间戳（帧文件名里带的秒数， uneven 间隔原样保留），整帧硬切按它排队
const SANTA_FRAME_T = [
  0, 0.2, 0.45, 0.65, 0.8, 1.0, 1.15, 1.3, 1.45, 1.6, 1.75, 1.95, 2.05, 2.2,
  2.25, 2.4, 2.5, 2.6, 2.75, 2.85, 2.9, 2.95, 3.0, 3.05, 3.1, 3.2, 3.25, 3.4, 3.5, 3.6, 3.75,
];
const SANTA_CLIP = 3.75;   // 末帧时间戳 = clip 总长，播完停在站定姿
const SANTA_TOUCH = 3.25;  // 触地时刻（源片 27 帧起跑刀贴地）：扬雪与光池从这里淡入
// 画布锚点（末帧站定姿的接地线中心，canvas px）：帧内粒子坐标减去它得到队形坐标，
// 锚点正好落在地面接触线上，整条clip的下沉天然收在触地那一帧
const SANTA_AX = 720;
const SANTA_AY = 604;
const SANTA_PX2W = 0.0068; // 基准比例：世界单位/画布px（站定姿全宽 ~6.2，留出避开树冠的落点余量）
const SANTA_GLIDE_T = 2.2; // 滑入结束的帧时刻：此后源片自带的降落位移从原生位续跑，整组平移必须在此之前归位
const SANTA_FLIGHT_RATE = 0.65; // 飞行段（帧 0~1.8s）时钟速率：<1 放慢飞入
const SANTA_LAND_RATE = 1.3;   // 降落段（帧 2.2s~末尾）时钟速率：>1 稍快下落（用户要求），交棒点仍在 fc=2.2
const SANTA_GLIDE_END = SANTA_GLIDE_T / SANTA_FLIGHT_RATE; // 飞行段线性钟到达交棒帧 2.2 的真实时刻
const SANTA_RAMP_A = 0.6;      // 飞行→降落速率 Hermite 过渡窗：交棒点前的部分（秒）
const SANTA_RAMP_B = 0.3;      // 同上，交棒点后的部分；窗内速率 0.65→1.3 严格单调
const SANTA_GLIDE_TAIL = 0.1;  // 滑入末段斜率初值/兜底：实际值由 launchSanta 按质心轨迹初速动态匹配，钳位 [0.04, 0.3]
const TREE_EDGE_X = 2.95;  // 落点下限：队形左缘离树基（半径 2.55）的安全距离；窄屏宁可鹿出屏也不回拉撞树
const SANTA_SCALE = 0.8;   // 队形缩放恒定（用户要求）：与树的相对比例不随画面宽窄变化；站定姿橇体前缘 ~5.1，正常宽度视口完整，很窄时允许出右缘
// 点径（canvas px）= 2×网格距：乘积 tent 的支撑半径恰为一格，叠加场均匀；
// 平坦块网格距 2、细节点 1
const SANTA_SIZE_FLAT = 4.0;
const SANTA_SIZE_FINE = 2.0;

// —— 抛礼物衔接段（2026-12-14）——
// 旧出场动画滑行停稳后再静止 SANTA_REST_GAP 秒，接播 51 帧抛礼物关键帧（santa-throw-points.bin）。
// 两段是同一场景的两次生成：构图与元素比例一致（bbox 逐像素级吻合），但鹿头/帽子姿态有微差，
// 衔接用 SANTA_XFADE 交叉淡化（旧末帧淡出、新首帧淡入）避免硬切的姿态小跳。
// 礼盒不再用源片位移：源片里举盒/抛散/淡出/重出现的过渡段已被生成器从人物层挖掉。
// 最初 9 只礼盒从圣诞老人手袋口（脱手点）按顺序逐只放出手，立刻沿自定义贝塞尔弧线（起手
// 即朝左上、末段平缓减速）飞向左上树冠，飞满 SANTA_GIFT_FLY 秒后钉在树冠 3D 表面随树旋转；
// 其余礼盒不再占用飞行动画，直接在各自树冠落点缓慢淡入随树旋转，不再消失。画风沿用源片
// 9 个编号的独立帧（缺帧时取最近可用帧，绝不闪烁），落点按分层树冠表面最远点采样铺满整棵树。
// 每次进场另按高度分层+方位分扇区均衡随机挑 6 只互动礼盒，挂金色呼吸光环，悬停提亮+手型光标。
const SANTA_THROW_T = [
  0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.25, 1.75, 1.95, 2.05, 2.15,
  2.25, 2.35, 2.45, 2.55, 2.65, 2.75, 2.85, 2.95, 3.05, 3.15, 3.25, 3.35, 3.45, 3.55, 3.65,
  3.75, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 5.0, 5.1, 5.25, 5.35, 5.45, 5.55, 5.65, 5.75,
  5.85, 5.95,
];
const SANTA_THROW_CLIP = 5.95; // 新动画末帧时间戳 = 总长，按源片 1× 时间戳硬切
// 阶段六退场动画（撤退/圣诞老人退场/1，tree8 专用 18 帧点集，0~2.60s；源片 2.90/3.00 的
// 「抬手抬缰绳」两帧删去，共用 20 帧 bin 保持不动给 tree7）：抛礼物结束接播，播到 0.55s
// 停在「圣诞老人站在雪橇旁」关键帧弹出两句台词（两次点击逐句推进），点击完继续播到 2.6s
// 停在圣诞老人坐进雪橇、双手放低的末帧
const SANTA_RETREAT_T = [
  0, 0.1, 0.25, 0.4, 0.55, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.75, 1.85, 1.95, 2.15, 2.5, 2.6,
];
const SANTA_RETREAT_HOLD_T = 0.55; // 关键帧 frame_005：暂停等用户点完气泡
const SANTA_RETREAT_CLIP = 2.6;    // 末帧时间戳 = 总长
// 退场末帧停稳后追加的「驯鹿转身」（参考 驯鹿转身 关键帧，剔除 0.90s 重影帧；只动驯鹿，圣诞老人保持静止）：
// 自动播一次，末帧两鹿朝左站定后停驻
const SANTA_TURN_T = [0, 0.4, 0.5, 0.6, 0.7, 0.9, 1.0, 1.1, 1.2, 1.35];
const SANTA_TURN_CLIP = 1.35;      // 末帧时间戳 = 总长
const SANTA_TURN_DELAY = 0.35;     // 末帧停稳后静一拍再起步
// 起飞撤离（参考 撤退/起飞撤离 42 帧整帧，源片 2.10~6.40s → 相对 0~4.30s；整帧已含圣诞老人/雪橇/
// 双鹿/缰绳）：转身末帧站定后静一拍自动接播并整帧接管旧层（0.2s 交叉淡化）；雪橇翻转完成
// （0.65s）后整组开始缓入加速、先微平后逐渐上扬地朝屏幕左上角飞出，源片升空帧照常播放，
// 末帧后沿弧线续飞并在接近左上角时淡出
const SANTA_TAKEOFF_T = [
  0, 0.15, 0.25, 0.35, 0.55, 0.65, 0.75, 0.85, 0.95, 1.05, 1.15, 1.25, 1.35, 1.45,
  1.6, 1.7, 1.8, 1.9, 2.0, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 3.0, 3.1,
  3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 4.0, 4.1, 4.2, 4.3,
];
const SANTA_TAKEOFF_CLIP = 4.3;      // 末帧时间戳 = 总长（源片 6.40s）
const SANTA_TAKEOFF_DELAY = 0.35;    // 转身末帧站定后静一拍再起飞
const SANTA_TAKEOFF_XFADE = 0.2;     // 起飞整帧层接管退场+转身旧层的交叉淡化时长
const SANTA_TAKEOFF_MOVE_T0 = 0.65;   // 雪橇翻转完成帧起开始平移（之前原地起跑）
const SANTA_TAKEOFF_MOVE_T = 4.6;     // 起移→完全飞出屏幕左上角的总时长（s）
const SANTA_TAKEOFF_MOVE_X = -2850;   // 全程水平位移（画布 px，向左；约 15.5 世界单位，确保出画）
const SANTA_TAKEOFF_MOVE_Y = 1480;    // 全程竖直位移（画布 px，向上）
const SANTA_TAKEOFF_MOVE_CURVE = 1.35; // 竖直分量幂次 >1：轨迹先近水平后逐渐上扬指向左上角
// 「拜拜」气泡：雪橇掉头完成（takeoffT≥0.65s）即弹出，锚在当帧圣诞老人帽顶随雪橇飞行，
// 不拦截指针、不需点击，透明度与雪橇淡出同步（淡出窗 u∈[0.64,0.9]）渐隐
const SANTA_TAKEOFF_BYE_T = SANTA_TAKEOFF_MOVE_T0;
const SANTA_TAKEOFF_BYE_IN = 0.18;    // 弹出淡入时长（s）
const SANTA_TAKEOFF_BYE_TEXT = '拜拜~~~~~~~~~~~~~~~~~';
// 回归气泡：6 只互动礼盒全部打开后圣诞老人再次从左上角出场，复用出场动画与头部锚点；
// 气泡随出场滑入弹出，停稳后再停留片刻淡出
const SANTA_RETURN_TEXT = '我回来啦~~~~~~~';
const SANTA_RETURN_IN = 0.22;          // 气泡淡入时长（s）
const SANTA_RETURN_HOLD_T = 4.0;       // 停稳后气泡保持时长（s）
const SANTA_RETURN_FADE = 0.6;         // 气泡淡出时长（s）
// 返场气泡收尾后追加动画（圣诞老人玩游戏 45 帧，源抠图已去除雪橇后背礼物口袋；
// 源片第 46 帧 7.60s 面部残缺，未纳入）：
// 双鹿拉雪橇载圣诞老人重新驶入停稳 → 下车 → 向左走远 → 站定挥手（首帧与旧出场末帧同构图同锚点）
const SANTA_GAME_T = [
  0, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.95, 1.05, 1.15, 1.25, 1.4, 1.5, 1.65, 1.95,
  2.05, 2.15, 2.25, 2.4, 2.5, 2.6, 2.75, 2.85, 2.95, 3.05, 3.15, 3.25, 3.35, 3.45, 3.55, 3.65,
  3.75, 3.85, 3.95, 4.05, 4.2, 4.3, 5.15, 5.75, 5.85, 5.95, 6.25, 6.55, 7.1,
];
const SANTA_GAME_CLIP = 7.1;           // 末帧时间戳 = 总长，播完后末两帧循环做挥手游戏动画
const SANTA_GAME_LOOP_DT = 0.55;       // 末两帧交替间隔（s，取源片 44→45 帧时间差）
const SANTA_GAME_XFADE = 0.5;          // 返场站定末帧 → 游戏动画首帧交叉淡化时长（s），盖过两套源片色差
// 42 帧每帧圣诞老人帽顶（画布 px，起飞帧自身坐标；由点集红袍像素顶部算出）
const SANTA_TAKEOFF_ANCHOR: Array<[number, number]> = [
  [442, 345], [441, 344], [441, 344], [441, 344], [477, 346], [750, 349], [808, 346], [907, 346],
  [940, 346], [944, 346], [944, 344], [944, 344], [944, 346], [945, 346], [944, 344], [945, 344],
  [944, 346], [944, 344], [944, 344], [945, 344], [944, 344], [950, 344], [957, 342], [961, 338],
  [968, 338], [977, 330], [980, 330], [986, 326], [991, 322], [992, 320], [995, 314], [996, 307],
  [997, 300], [997, 288], [996, 284], [992, 266], [989, 256], [982, 240], [976, 224], [968, 216],
  [954, 200], [942, 186],
];
// 退场末帧（2.60s）画布坐标里旧驯鹿/旧缰绳的裁剪判据：驯鹿本体 x≥711 整片隐藏；旧缰绳是手套
// 出口（~597,474）向右下垂到驯鹿尾的一条弧带，x≥606 起沿表中心 ±11px 整带隐藏（金卷纹的被压段
// 一并让出，由转身层新缰绳盖过）；手套本体（x<606）与雪橇卷纹其余部分保留
const TURN_CUT_X = [606, 614, 622, 630, 638, 646, 654, 662, 670, 682, 694, 706, 711];
const TURN_CUT_Y = [477.5, 481, 484, 487, 489.5, 491.5, 493, 494.5, 496, 498, 499.5, 500.5, 500.5];
function tableY(tx: readonly number[], ty: readonly number[], x: number): number {
  if (x <= tx[0]) return ty[0];
  for (let i = 0; i < tx.length - 1; i++) {
    if (x < tx[i + 1]) {
      const u = (x - tx[i]) / (tx[i + 1] - tx[i]);
      return ty[i] + (ty[i + 1] - ty[i]) * u;
    }
  }
  return ty[ty.length - 1];
}
function hideOldRig(sx: number, sy: number): boolean {
  if (sx >= 711) return true;
  if (sx >= 606 && Math.abs(sy - tableY(TURN_CUT_X, TURN_CUT_Y, sx)) <= 11) return true;
  return false;
}
const SANTA_RETREAT_LINES = [
  '为了感谢你刚刚帮我照看圣诞树，我给你留了6个神秘礼物，',
  '试试看把他们找出来吧！我要去忙点其他事，等会回来找你哦。',
];
// 每帧圣诞老人帽顶锚点（画布 x,y）：退场气泡跟随圣诞老人实时位置（行走/跳上车/坐定）
const SANTA_RETREAT_ANCHOR: ReadonlyArray<readonly [number, number]> = [
  [273.3, 352], [270.6, 355], [263, 357], [251.7, 357], [233.8, 356],
  [231.9, 357], [244.1, 359], [257.5, 363], [294.5, 370], [311.1, 371],
  [400.3, 303], [427.6, 280], [429.7, 305], [428.8, 332], [430, 341],
  [430.9, 336], [441, 335], [444.9, 335],
];
// 其余对话层的圣诞老人头部锚点（画布 x,y，白胡子/帽檐最大连通块顶心）：出场站定帧、
// 施法层 8 帧（对应 SANTA_CAST_T）、抛礼物层全部 51 帧（保持原样气泡停留期间圣诞老人边
// 抛礼物边移动，气泡需逐帧跟随其头部位置）
const SANTA_ARRIVE_ANCHOR: readonly [number, number] = [476.8, 318];
const SANTA_CAST_ANCHOR: ReadonlyArray<readonly [number, number]> = [
  [472.7, 361], [471.7, 363], [474.7, 361], [477.9, 359],
  [480.6, 358], [479.6, 359], [476.2, 358], [472, 363],
];
const SANTA_THROW_ANCHOR: ReadonlyArray<readonly [number, number]> = [
  [481.4, 323], [501.3, 328], [509.8, 330], [529.2, 325], [533.9, 314],
  [534.6, 303], [529.5, 316], [525.6, 328], [500.2, 376], [497.3, 380],
  [490.9, 379], [475, 367], [465.9, 356],
  [468.5, 355], [459.1, 362], [447.4, 362], [431.4, 362], [409.8, 365],
  [397, 358], [382.5, 357], [371.9, 361], [351.6, 358], [333.4, 365],
  [321.9, 361], [306.9, 361], [291.9, 360], [272.6, 357], [255, 366],
  [247, 365], [229.3, 362], [216.6, 360], [207.2, 362], [202.9, 371],
  [208.8, 369], [226.1, 354], [239.3, 348], [242.2, 350], [242.2, 350],
  [245.9, 348], [242, 351], [244.5, 348], [242.5, 349], [241.8, 351],
  [243.5, 348], [242.2, 350], [243.9, 348], [242.5, 349], [242.7, 349],
  [242.3, 349], [242.3, 349], [242.2, 349],
];
// 第二段动画三段拆分（综合视频 2-1 / 2-2 / 2-3）：
// 第一部分 = 旧帧 001~011（0~1.0s 下车转身）；第二部分 = 施法帧（santa-cast-points.bin，
// 0~3.20s，选择紫色/粉色后在施法积雪阶段拉伸铺满）；第三部分 = 旧帧 012~051（旧时间轴
// 1.10~5.95s 取袋+抛礼物）。保持原样（keep）仍走旧单段时间轴，不经过第二部分。
const SANTA_CAST_T = [0, 0.1, 0.45, 0.65, 1.0, 2.45, 2.75, 3.2]; // 2-2 帧时间戳（源片秒）
const SANTA_PART1_CLIP = 1.0;  // 第一部分末帧（旧 frame_011 时间戳）：播完停在正面站姿
const SANTA_PART2_CLIP = 3.2;  // 第二部分末帧（2-2 frame_008 时间戳）：手回到礼物袋口
const SANTA_PART3_START_T = 1.1; // 第三部分首帧（旧 frame_012 时间戳）：气泡消失后从这里接播
const SANTA_STOP_T = SANTA_GLIDE_END + (SANTA_CLIP - SANTA_GLIDE_T) / SANTA_LAND_RATE; // 旧动画滑行停稳的真实时刻
const SANTA_REST_GAP = 2.0;    // 滑行停稳后静止多久再开播新动画（用户指定 2s）
const SANTA_THROW_START = SANTA_STOP_T + SANTA_REST_GAP;
const SANTA_XFADE = 0.3;       // 旧末帧 ↔ 新首帧交叉淡化时长（秒）
// 保持原样选择（keep）沿用旧逻辑：施法期间预播第二段动画到 frame_013（1.25s）处钳住等待
// （紫/粉选择改走三段拆分：第一部分 0~1.0s 下车转身，第二部分施法层拉伸铺满施法时长）
const SANTA_THROW_CAST_HOLD_T = 1.25;
const SANTA_GIFT_FLY = 0.9;    // 每个礼盒脱手后的飞行时长（秒），满期钉到树上
// 礼盒脱手调度：源片人物从手袋举盒起势在 4.3s（f34）；仅最初 9 只（原 9 个落点/画风）
// 从袋口逐只飞出象征性抛洒，其余礼盒直接在树冠对应落点缓慢淡入出现；末尾几只落树发生在
// 源片末帧之后（人物保持末帧呼吸）
const SANTA_GIFT_ORDER = [2, 9, 4, 6, 1, 5, 7, 3, 8];
const SANTA_GIFT_RELEASE_T = 4.3;
const SANTA_GIFT_STAGGER = 0.09;
const SANTA_GIFT_COUNT = 84;
// 树面直接出现的礼盒：出现起始窗 + 单只淡入时长（前快后缓，见 appear 曲线）
const SANTA_TREE_APPEAR_T = 4.5;
const SANTA_TREE_APPEAR_STAGGER = 0.02;
const SANTA_TREE_FADE = 0.8;
// 脱手点：源片手袋口/举盒处 (135, 395) 换算成 santaGroup 局部 px（锚点 SANTA_AX/AY 为原点、y 向上）
const SANTA_GIFT_REL_X = 135 - SANTA_AX;
const SANTA_GIFT_REL_Y = SANTA_AY - 395;
// 选择主题后的「魔法过渡」：挡板保留禁止操作，脚本强制补雪 5s；紫色先白覆盖后雪下换色，
// 粉色先让天空雪花 1.5s 渐粉再用 5s 粉雪覆盖（已有雪同步渐粉）；满雪后圣诞老人停在
// 施法末帧并弹出合并台词，点击气泡才继续后续动画（阶段五关闭时点击后保持定格）
const MAGIC_SNOW_T = 5;
const MAGIC_PINK_SKY_T = 1.5;
const MAGIC_FINAL_HOLD_T = 1;
// 保持原样选择后气泡停留时长：留够读完「好嘞，那就保持原样，我们继续吧！」再消失并续播
const MAGIC_KEEP_HOLD_T = 3.0;
const MAGIC_FINAL_LINE = '久等啦！效果很不错呢！但是还有最关键的一步没有完成。';
const MAGIC_FINAL_LINE_PURPLE = '久等啦！虽然现在被积雪挡住了，但是效果很不错呢！你等下就知道啦！现在还有最关键的一步没有完成。';
const MAGIC_SCRIPTS: Record<SantaDialogChoice, { lines: Array<{ at: number; text: string }>; hold: number }> = {
  purple: {
    lines: [
      { at: 0, text: '感谢你的建议，这需要一点时间。' },
      { at: 1.35, text: '你先不要动哦，马上就好了。' },
      { at: 2.9, text: '再等一下下，魔法正在生效～' },
    ],
    hold: MAGIC_FINAL_HOLD_T,
  },
  pink: {
    lines: [
      { at: 0, text: '感谢你的建议，请见证magic时刻！' },
      { at: 1.9, text: '你先不要动哦，马上就好了。' },
      { at: 3.7, text: '再等一下下，魔法正在生效～' },
    ],
    hold: MAGIC_FINAL_HOLD_T,
  },
  keep: {
    lines: [{ at: 0, text: '好嘞，那就保持原样，我们继续吧！' }],
    hold: MAGIC_KEEP_HOLD_T,
  },
};
const SNOW_TINT_DEFAULT = new THREE.Vector3(0.84, 0.91, 1.0);
const SNOW_TINT_PINK = new THREE.Vector3(1.0, 0.26, 0.56);
const SNOW_WARM_DEFAULT = new THREE.Vector3(1.0, 0.92, 0.82);
const SNOW_WARM_PINK = new THREE.Vector3(1.0, 0.48, 0.72);
const CANOPY_SNOW_DEFAULT = new THREE.Vector3(0.74, 0.82, 0.93);
const CANOPY_SNOW_PINK = new THREE.Vector3(1.0, 0.30, 0.62);
// 礼盒落树目标表（gen_throw_points.py 把每个独立礼盒按编号 1..9 写入点集 cls bit3..6）：
//   y  = 树上世界高度（树梢 TIP_Y=3.35、树基 BASE_Y=-3.1）
//   az = 落地时刻相对镜头的树面方位角（0=正对镜头，正=画面右侧），半径按树冠锥面外形现算
// 礼盒互相交叠/被手遮挡的源帧（键=礼盒编号，值=bin 帧下标）：被压住的盒子缺角（如 f50 红金盒
// 左上角被红绿盒压掉），压在上面的盒子会被切界带进对方碎片或被截边（如红绿盒 f43~f47 粘连青盒、
// 青盒 f43~f45 截角）。建画风帧时整帧剔除，选帧取最近可用帧，不会闪到缺陷帧。
// 青盒 f46 源帧被红绿盒压住左边缘（点集缺左下一竖条，落树后像被切一刀）；
// f47 另因源帧丝带抠图 alpha 偏低（半透明），点色经预乘+勾线压暗后整条丝带近黑，
// 落树自转切到该帧时丝带像消失一瞬再出现，同样跳过。
const THROW_GIFT_BAD_FRAMES: Record<number, ReadonlySet<number>> = {
  1: new Set([41, 43, 44, 45, 46, 47]),
  2: new Set([42, 43, 44, 45, 46, 47, 49, 50]),
  3: new Set([50]),
  4: new Set([41]),
  7: new Set([45, 46, 47]),
};
// 编号对照（括号内为源片末帧质心，画布 px）：
//   1 顶部青色 (349,96)      2 红绿丝带 (222,128)   3 红金丝带 (263,193)
//   4 绿色 (125,196)         5 黄色暗棕蝴蝶结 (361,236)  6 青色右侧 (459,174)
//   7 紫色 (88,305)          8 黄色左下 (184,303)   9 红色最右 (581,164)
const THROW_GIFT_LAND: Record<number, { y: number; az: number }> = {
  1: { y: 2.164, az: 0.0 },     // 树梢下
  2: { y: 1.484, az: -0.528 },  // 树冠左上
  3: { y: 0.07, az: 0.511 },    // 树冠右下
  4: { y: 0.804, az: -0.609 },  // 树冠左侧
  5: { y: 0.723, az: -0.042 },  // 树冠中部
  6: { y: 0.859, az: 0.569 },   // 树冠右侧
  7: { y: -0.012, az: -0.539 }, // 树冠左下
  8: { y: -0.093, az: 0.001 },  // 树冠中下
  9: { y: 1.484, az: 0.531 },   // 树冠右上
};
const TREE_GIFT_R = 0.96;      // 礼盒锚点贴在树冠外形半径的比例（略小于外层包络）
// 互动礼盒：每次进场随机挑 6 个，但用 3D 表面最远点采样约束，使它们在高
// 度/方位/正背面尽量均衡分散；同一次进场内固定不变（重进场景重新随机）
const SANTA_INTERACTIVE_N = 6;
// 可点击礼盒的点击阈值：1.5s 内累计 4 次触发掉落打开，前 3 次逐级加大摇晃
const GIFT_CLICK_WINDOW = 1.5;
const GIFT_CLICK_NEED = 4;
const GIFT_CLICK_MAX_MS = 450;
const GIFT_CLICK_MAX_DIST = 8;
// 快转摔落礼盒：必须同方向持续以超过阈值的角速度（rad/s）旋转满 GIFT_SPEED_HOLD 秒；
// 中途换向或速度回落即清零计时，避免左右来回甩时和「左右反复甩落」礼盒一起被甩掉
const GIFT_SPEED_DROP_W = 5;
const GIFT_SPEED_HOLD = 0.5;
// 左右反复甩落礼盒：单向累计转角达到 GIFT_SWING_MIN 弧度才算一次有效摆动，
// 反向累计超过 GIFT_SWING_FLIP 弧度才确认换向（防手抖误判），累计 GIFT_SWING_NEED 次换向后甩落；
// 必须连续甩动，超过 GIFT_SWING_IDLE 秒没有主动拖拽位移就重置全部进度
const GIFT_SWING_MIN = 0.85;
const GIFT_SWING_FLIP = 0.12;
const GIFT_SWING_NEED = 3;
const GIFT_SWING_IDLE = 0.55;
// 上下反复摇晃礼盒：单向累计竖直拖拽达到 GIFT_VERT_MIN 像素才算一次有效摆动，
// 反向累计超过 GIFT_VERT_FLIP 像素才确认换向（防手抖误判），累计 GIFT_VERT_NEED 次换向后甩落；
// 必须连续上下拖拽，超过 GIFT_VERT_IDLE 秒没有竖直拖拽位移就重置全部进度
const GIFT_VERT_MIN = 150;
const GIFT_VERT_FLIP = 90;
const GIFT_VERT_NEED = 3;
const GIFT_VERT_IDLE = 0.55;
// 横竖手势互斥：只统计主轴位移大于副轴 GIFT_AXIS_DOM 倍的帧；
// 副轴占优且位移达到 GIFT_AXIS_RESET_PX 像素时立即重置另一手势进度，
// 避免左右反复甩动时的竖向抖动把上下摇晃礼盒也甩落（反之亦然）
const GIFT_AXIS_DOM = 1.15;
const GIFT_AXIS_RESET_PX = 4;
// 积雪压落礼盒：树上雪量跌到积满过程的三分之一以下后再重新积回时才激活压落进度；
// 进度随雪量从阈值到满雪线性增长（0..1），满雪时礼盒被压落
const GIFT_SNOW_ARM = 1 / 3;
const GIFT_SNOW_SAG = 32;   // 满雪时向下滑落的局部 px 偏移
const GIFT_SNOW_TILT = 0.16; // 满雪时倾斜弧度
const GIFT_OPEN_S = 0.9;
// 奖励弹窗描述：按礼盒的获取方式说明达成条件
const GIFT_REWARD_DESC = {
  click: '我戳戳戳！！！',
  speed: '大风车~吱呀吱悠悠滴转~今天滴婷婷呀真好看~',
  snow: '婷婷要有耐心哦~就让这大雪全都落下~~~',
  vertical: '再不下来圣诞树给你瘸断！',
  swing: '向佐~向佑~',
  star: '你挺会藏啊？你个糟圣诞老头子坏得很。',
} as const;
// 六个互动礼盒的道具：道具库/艺术字 的六幅单字挂饰图，按互动角色随机分配、每次各出一幅
const ART_GIFTS = [
  { id: 'art-zhou', name: '周', tag: '冰雪艺术字', image: artZhouUrl },
  { id: 'art-ting', name: '婷', tag: '圣诞艺术字', image: artTingUrl },
  { id: 'art-yi', name: '怡', tag: '冰雪艺术字', image: artYiUrl },
  { id: 'art-wen', name: '文', tag: '圣诞艺术字', image: artWenUrl },
  { id: 'art-tao', name: '涛', tag: '圣诞艺术字', image: artTaoUrl },
  { id: 'art-yan', name: '闫', tag: '圣诞艺术字', image: artYanUrl },
];
const ART_GIFT_IDS = ART_GIFTS.map((a) => a.id);
for (const a of ART_GIFTS) {
  GIFT_ITEMS[a.id] = { id: a.id, name: a.name, desc: `${a.tag} · ${a.name}`, tag: a.tag, image: a.image };
}

interface ThrowGiftDef {
  key: number; // 实例编号（独立状态/材质键）
  art: number; // 画风源编号 1..9
  y: number;   // 落点高度
  az: number;  // 落点方位角
  fly: boolean; // true=从袋口飞出；false=直接在树上淡入
  t0: number;  // flyer=脱手时刻；树面礼盒=开始淡入时刻（相对抛礼物段起点）
  jx: number;  // 脱手点确定性错位（局部 px 系数）
  jy: number;
}

interface ThrowGiftInst {
  def: ThrowGiftDef;
  pts: THREE.Points;
  pivot: THREE.Group;
  mat: THREE.ShaderMaterial;
  fx?: { group: THREE.Group; beamMat: THREE.ShaderMaterial };
  hover: number;
  baseGlow: number;
  shown: boolean;
  hoverDist: number;
  ndcX: number;
  ndcY: number;
  ndcR: number;
  hitOk: boolean;
  // —— 礼盒获得/打开公共状态：任意互动方式调用 openGift() 都走同一套动画 ——
  phase: 'idle' | 'falling' | 'opening' | 'gone';
  home: THREE.Vector3;
  fallFrom: THREE.Vector3;
  fallGround: number;
  fallDur: number;
  fallDriftX: number;
  fallDriftZ: number;
  fallSpin: number;
  animT: number;
  shakeAge: number;
  shakeLevel: number;
  rewardItem: string;
  rewardDesc: string;
  rewardShown: boolean;
}

// 树冠锥面 3D 点（与运行时落点公式同源；半径按分层树裙的真实外形算，避免侧缘悬空）
function treeGiftSurface(y: number, az: number): { x: number; y: number; z: number } {
  const uH = clamp01((TIP_Y - y) / HEIGHT);
  const r = surfaceRadius(uH) * TREE_GIFT_R;
  return { x: r * Math.sin(az), y, z: r * Math.cos(az) };
}

// 整树礼盒落点：先用最初 9 个落点做种子，再在树冠表面（含背面整圈 360°）做最远点采样
// 补齐到 SANTA_GIFT_COUNT 个——间距近似均匀，随树旋转时各面都有礼盒；画风按序循环复用
function buildThrowGiftDefs(): ThrowGiftDef[] {
  const seedIds = Object.keys(THROW_GIFT_LAND)
    .map(Number)
    .sort((a, b) => a - b);
  const defs: Array<{
    key: number;
    art: number;
    y: number;
    az: number;
    fly: boolean;
    t0: number;
  }> = [];
  const seeds: Array<{ x: number; y: number; z: number }> = [];
  const flyT0 = new Map(SANTA_GIFT_ORDER.map((id, i) => [id, SANTA_GIFT_RELEASE_T + i * SANTA_GIFT_STAGGER]));
  for (const id of seedIds) {
    const land = THROW_GIFT_LAND[id];
    defs.push({ key: id, art: id, y: land.y, az: land.az, fly: true, t0: flyT0.get(id) ?? SANTA_GIFT_RELEASE_T });
    seeds.push(treeGiftSurface(land.y, land.az));
  }
  const cand: Array<{ x: number; y: number; z: number; y0: number; az: number }> = [];
  const Y0 = BASE_Y + 0.25;
  const Y1 = TIP_Y - 0.8;
  const AZ_N = 120;
  for (let y = Y0; y <= Y1 + 1e-6; y += 0.055) {
    for (let j = 0; j < AZ_N; j++) {
      const az = -Math.PI + ((j + 0.5) * Math.PI * 2) / AZ_N;
      const p = treeGiftSurface(y, az);
      cand.push({ x: p.x, y: p.y, z: p.z, y0: y, az });
    }
  }
  const d2 = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    const dz = a.z - b.z;
    return dx * dx + dy * dy + dz * dz;
  };
  const dmin = new Float32Array(cand.length);
  for (let i = 0; i < cand.length; i++) {
    let m = Infinity;
    for (const s of seeds) {
      const d = d2(cand[i], s);
      if (d < m) m = d;
    }
    dmin[i] = m;
  }
  const extraCount = SANTA_GIFT_COUNT - seedIds.length;
  for (let k = seedIds.length; k < SANTA_GIFT_COUNT; k++) {
    let bi = 0;
    for (let i = 1; i < cand.length; i++) if (dmin[i] > dmin[bi]) bi = i;
    const c = cand[bi];
    const j = k - seedIds.length;
    // 37 与 75 互质：把出现时刻顺序打散，避免自上而下/成圈扫过的机械感
    const slot = extraCount > 0 ? (j * 37) % extraCount : 0;
    defs.push({
      key: k + 1,
      art: SANTA_GIFT_ORDER[j % SANTA_GIFT_ORDER.length],
      y: c.y0,
      az: c.az,
      fly: false,
      t0: SANTA_TREE_APPEAR_T + slot * SANTA_TREE_APPEAR_STAGGER,
    });
    for (let i = 0; i < cand.length; i++) {
      const d = d2(cand[i], c);
      if (d < dmin[i]) dmin[i] = d;
    }
  }
  return defs.map((d) => ({
    ...d,
    jx: ((d.key * 7) % 13) - 6,
    jy: ((d.key * 5) % 11) - 5,
  }));
}
const THROW_GIFT_DEFS = buildThrowGiftDefs();

function pickInteractiveKeys(defs: ThrowGiftDef[]): Set<number> {
  const n = Math.min(SANTA_INTERACTIVE_N, defs.length);
  const Y0 = BASE_Y + 0.25;
  const Y1 = TIP_Y - 0.8;
  // 分层均衡随机：高度均分 n 层、方位均分 n 扇区（每层各占一个，扇区随机置换），
  // 每层/扇区内再抖动取离目标最近的礼盒——保证高度、四周各面都覆盖，又每次进场不同
  const sectors = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [sectors[i], sectors[j]] = [sectors[j], sectors[i]];
  }
  const az0 = Math.random() * Math.PI * 2;
  const pts = defs.map((d) => treeGiftSurface(d.y, d.az));
  const used = new Set<number>();
  const keys = new Set<number>();
  const artCount = new Map<number, number>();
  const dist2 = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    const dz = a.z - b.z;
    return dx * dx + dy * dy + dz * dz;
  };
  for (let k = 0; k < n; k++) {
    const yT = Y0 + ((Y1 - Y0) * (k + 0.2 + Math.random() * 0.6)) / n;
    const azT = az0 + (sectors[k] + (Math.random() - 0.5) * 0.5) * ((Math.PI * 2) / n);
    const target = treeGiftSurface(yT, azT);
    let best = -1;
    let bd = Infinity;
    for (let i = 0; i < defs.length; i++) {
      if (used.has(i)) continue;
      // 同色（画风）互动礼盒最多 2 只
      if ((artCount.get(defs[i].art) ?? 0) >= 2) continue;
      const d = dist2(pts[i], target);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    if (best < 0) break;
    used.add(best);
    keys.add(defs[best].key);
    artCount.set(defs[best].art, (artCount.get(defs[best].art) ?? 0) + 1);
  }
  return keys;
}

function pickGiftRoles(keys: Set<number>): {
  clickable: number;
  speed: number;
  swing: number;
  snow: number;
  vertical: number;
  star: number;
} {
  const arr = [...keys];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return {
    clickable: arr[0] ?? 0,
    speed: arr[1] ?? 0,
    swing: arr[2] ?? 0,
    snow: arr[3] ?? 0,
    vertical: arr[4] ?? 0,
    star: arr[5] ?? 0,
  };
}

const RAYS_RADIUS = 128;

const SANTA_GIFT_END_T = Math.max(
  SANTA_GIFT_RELEASE_T + (SANTA_GIFT_ORDER.length - 1) * SANTA_GIFT_STAGGER + SANTA_GIFT_FLY,
  extraAppearEnd(),
);
function extraAppearEnd(): number {
  const extraCount = SANTA_GIFT_COUNT - SANTA_GIFT_ORDER.length;
  return SANTA_TREE_APPEAR_T + Math.max(0, extraCount - 1) * SANTA_TREE_APPEAR_STAGGER + SANTA_TREE_FADE;
}

/** 抛礼物动画里的礼盒点组：id=0 为未编号的礼物点，1..9 为各独立礼盒 */
interface SantaGiftGroup {
  id: number;
  fade: boolean; // cls bit2：末帧礼物标记
  pos: Float32Array;
  col: Float32Array;
  siz: Float32Array;
  cx: number; // 该帧礼盒在队形局部 px 坐标的质心（对齐飞行轨迹用）
  cy: number;
}

/** 一帧的全部粒子（画布坐标已换算成以锚点为原点、y 向上的队形坐标） */
interface SantaFrameData {
  pos: Float32Array;
  col: Float32Array;
  siz: Float32Array;
  cx: number; // 帧内容质心（锚点相对 px，y 向上）：平坦大点按 4px 面积加权，
  cy: number; // 逼近 alpha 像素质心，对缰绳/碎元素等细长杂点稳健（bbox 中心会被它们甩偏）
  gifts?: SantaGiftGroup[]; // 抛礼物段：按礼盒编号/淡出标记拆出的独立点组（其余帧无）
}

/** 解析 gen_points.py / gen_throw_points.py 产出的点集 bin（little-endian，见脚本头注释） */
function parseSantaBin(buf: ArrayBuffer): SantaFrameData[] {
  const dv = new DataView(buf);
  if (dv.byteLength < 12 || dv.getUint32(0, true) !== 0x41544e53) {
    // 'SNTA' 小端读出 0x41544e53
    throw new Error('santa 点集 bin 头不对');
  }
  const nFrames = dv.getUint32(8, true);
  const frames: SantaFrameData[] = [];
  let off = 12;
  for (let f = 0; f < nFrames; f++) {
    const n = dv.getUint32(off, true);
    off += 4;
    // cls: bit0 大小点；bit2(4)=末帧礼物淡出层；bit3..6=礼盒编号（0=普通人物点或未编号）
    const cnt = new Array<number>(20).fill(0); // 下标 = id*2 + fade
    let nb = 0;
    for (let i = 0; i < n; i++) {
      const raw = dv.getUint8(off + i * 8 + 7);
      const id = (raw >> 3) & 0x0f;
      const fade = raw & 4;
      if (id === 0 && !fade) nb++;
      else cnt[id * 2 + (fade ? 1 : 0)]++;
    }
    const pos = new Float32Array(nb * 3);
    const col = new Float32Array(nb * 3);
    const siz = new Float32Array(nb);
    const groupKeys: number[] = [];
    const gpos: Float32Array[] = [];
    const gcol: Float32Array[] = [];
    const gsiz: Float32Array[] = [];
    const gfill: number[] = [];
    const gsx: number[] = [];
    const gsy: number[] = [];
    for (let k = 0; k < cnt.length; k++) {
      if (!cnt[k]) continue;
      groupKeys.push(k);
      gpos.push(new Float32Array(cnt[k] * 3));
      gcol.push(new Float32Array(cnt[k] * 3));
      gsiz.push(new Float32Array(cnt[k]));
      gfill.push(0);
      gsx.push(0);
      gsy.push(0);
    }
    const gidx = new Map<number, number>();
    groupKeys.forEach((k, i) => gidx.set(k, i));
    let wsum = 0;
    let sx = 0;
    let sy = 0;
    let bi = 0;
    for (let i = 0; i < n; i++) {
      const x = dv.getUint16(off, true) / 8;
      const y = dv.getUint16(off + 2, true) / 8;
      const ax = x - SANTA_AX;
      const ay = SANTA_AY - y;
      const raw = dv.getUint8(off + 7);
      const flat = (raw & 1) === 0;
      const cr = dv.getUint8(off + 4) / 255;
      const cg = dv.getUint8(off + 5) / 255;
      const cb = dv.getUint8(off + 6) / 255;
      const sz = flat ? SANTA_SIZE_FLAT : SANTA_SIZE_FINE;
      const w = flat ? 4 : 1;
      wsum += w;
      sx += ax * w;
      sy += ay * w;
      const id = (raw >> 3) & 0x0f;
      const fade = raw & 4;
      if (id === 0 && !fade) {
        pos[bi * 3] = ax;
        pos[bi * 3 + 1] = ay;
        col[bi * 3] = cr;
        col[bi * 3 + 1] = cg;
        col[bi * 3 + 2] = cb;
        siz[bi] = sz;
        bi++;
      } else {
        const gi = gidx.get(id * 2 + (fade ? 1 : 0))!;
        const j = gfill[gi]++;
        gpos[gi][j * 3] = ax;
        gpos[gi][j * 3 + 1] = ay;
        gcol[gi][j * 3] = cr;
        gcol[gi][j * 3 + 1] = cg;
        gcol[gi][j * 3 + 2] = cb;
        gsiz[gi][j] = sz;
        gsx[gi] += ax;
        gsy[gi] += ay;
      }
      off += 8;
    }
    const gifts: SantaGiftGroup[] | undefined = groupKeys.length
      ? groupKeys.map((k, i) => ({
          id: k >> 1,
          fade: (k & 1) === 1,
          pos: gpos[i],
          col: gcol[i],
          siz: gsiz[i],
          cx: gsx[i] / (gpos[i].length / 3),
          cy: gsy[i] / (gpos[i].length / 3),
        }))
      : undefined;
    frames.push({
      pos, col, siz, cx: sx / wsum, cy: sy / wsum,
      gifts,
    });
  }
  return frames;
}

// 返场层去礼物口袋：每帧在源抠图（1280×720 canvas px）上分割出棕色礼物袋+红蝴蝶结，
// 外扩 2px 罩住黑色描边后提取简化轮廓；仅在返场建层时按轮廓剔除粒子，不改共享 bin 与首次出场层
const SANTA_SACK_FRAMES: number[][][] = [
  [[253,183,253,187,254,188,267,188,268,189,267,190,261,190,261,194,267,194,269,196,275,196,277,198,282,198,283,197,283,194,285,193,286,191,286,187,284,186,274,185,273,183,267,183,263,181,255,181], [167,53,166,57,164,60,160,62,158,62,155,64,155,71,166,79,166,82,165,83,157,84,156,85,148,87,144,90,141,94,135,98,134,100,134,105,144,105,145,106,155,108,162,112,164,112,174,117,183,123,198,137,198,138,207,148,216,164,217,169,220,169,221,170,221,173,222,174,222,181,226,181,228,184,234,185,239,188,244,188,244,184,243,183,245,182,246,175,245,174,238,173,236,171,230,170,227,167,223,167,222,166,222,163,225,160,225,155,227,153,227,151,229,149,230,145,232,144,234,138,241,129,244,128,243,120,240,116,239,111,236,108,233,102,232,102,224,94,225,93,225,79,224,78,224,76,223,75,215,75,214,76,209,76,208,77,206,77,205,76,209,71,209,66,211,63,211,59,209,57,202,56,200,53,189,53,188,54,185,54,182,56,177,53]], // 0
  [[266,186,266,191,267,192,267,194,270,197,272,198,278,198,280,196,281,197,281,201,287,201,289,202,290,204,296,204,297,198,299,197,299,192,298,191,292,191,291,190,287,190,286,189,281,189,278,187], [181,58,179,61,179,64,178,65,172,66,168,69,168,76,174,81,178,82,179,83,179,87,178,88,169,89,158,94,148,103,146,106,146,111,161,111,162,112,169,113,189,123,193,127,204,135,218,151,219,154,224,160,226,164,226,166,229,169,230,174,234,181,235,186,240,186,241,188,244,188,246,190,250,190,252,188,252,186,253,185,258,184,258,179,254,179,253,178,251,178,247,175,242,174,240,172,236,172,235,171,235,167,237,165,237,163,241,159,241,156,247,144,256,134,256,125,253,121,252,116,248,112,245,107,236,99,239,96,238,82,234,80,229,80,228,81,223,81,222,82,219,82,218,81,223,75,223,70,224,69,224,63,223,62,215,61,213,59,211,59,210,58,200,58,196,61,191,58]], // 1
  [[268,189,268,195,271,195,272,196,272,200,277,202,279,204,287,205,288,204,290,204,292,202,303,201,303,197,297,194,290,193,284,190,276,190,274,191,272,189], [202,66,200,68,200,70,198,73,196,73,189,76,189,84,190,86,198,90,200,92,200,95,195,97,191,97,179,102,178,104,170,111,168,114,168,118,179,118,180,119,183,119,184,120,187,120,188,121,193,122,204,128,206,130,208,130,211,133,219,138,235,155,242,165,253,187,254,191,256,193,261,193,261,188,255,180,255,174,258,171,263,161,265,154,276,141,276,131,273,124,264,114,264,113,260,113,259,112,259,109,258,108,258,106,259,105,259,95,258,94,258,90,254,88,246,88,239,91,237,90,239,87,246,81,246,74,245,72,242,70,236,70,231,66,219,67,217,69,211,66]], // 2
  [[216,72,214,75,214,77,212,79,209,79,203,83,203,89,204,91,210,96,213,97,214,98,214,101,209,103,204,103,194,107,188,113,187,113,181,120,181,124,193,124,197,126,200,126,201,127,206,128,209,130,211,130,213,132,218,134,227,140,235,147,236,147,237,149,239,150,249,161,259,176,261,181,263,183,263,185,265,187,265,189,270,189,269,182,275,171,277,164,280,162,281,159,285,155,285,153,287,150,289,149,291,146,291,139,288,136,286,129,283,127,282,124,277,118,274,116,272,116,270,114,271,111,273,110,273,99,271,95,269,95,268,94,257,95,254,97,252,96,260,87,260,79,258,77,251,76,248,73,244,71,238,71,232,74,230,74,223,71]], // 3
  [[228,77,225,80,225,82,223,84,215,87,214,89,214,94,225,103,225,106,223,108,221,108,217,110,212,110,203,114,196,120,192,126,192,130,205,130,206,131,209,131,210,132,218,134,228,139,234,144,240,147,256,162,256,163,266,175,270,181,274,190,276,192,276,194,280,204,283,204,286,206,289,206,290,207,294,207,295,206,295,200,294,198,292,198,286,194,283,194,281,192,280,186,284,182,284,180,288,170,293,163,296,161,297,158,300,155,302,151,302,145,299,142,297,138,297,136,293,130,282,118,283,113,284,112,284,105,282,100,269,100,268,101,266,101,265,100,271,92,271,84,267,81,262,81,257,77,248,77,242,80,241,79,239,79,237,77]], // 4
  [[327,214,328,223,330,225,340,225,342,223,346,227,348,227,349,228,349,230,351,230,355,232,364,232,367,230,367,222,366,221,361,221,359,218,349,218,348,217,343,217,339,215,335,215,333,213,329,213], [240,83,237,86,237,88,235,91,230,91,226,94,226,96,225,97,225,101,226,103,229,104,230,106,235,109,237,113,235,115,226,116,225,117,220,118,213,122,208,126,207,129,204,133,204,137,216,137,217,138,220,138,221,139,224,139,225,140,230,141,236,145,245,149,254,156,258,158,259,160,260,160,261,162,270,170,270,171,275,176,280,183,281,187,285,192,290,202,290,204,293,209,293,211,298,211,299,209,299,205,297,203,297,200,295,200,294,199,293,195,294,194,294,192,297,188,297,186,299,184,300,180,304,176,305,172,314,159,314,152,312,150,312,147,306,138,305,135,297,128,296,128,294,125,297,123,297,112,296,111,296,108,294,106,286,106,278,109,276,108,285,96,285,91,284,89,281,87,275,87,270,83,261,83,256,86,252,86,250,84,247,84,246,83]], // 5
  [[249,88,247,90,245,95,237,96,235,97,234,99,234,106,245,115,245,119,244,120,240,120,239,121,228,123,226,125,220,128,216,131,211,138,211,142,224,142,225,143,230,143,237,146,240,146,246,149,248,151,253,153,256,156,267,163,268,165,269,165,283,180,293,195,294,199,298,206,298,208,302,218,309,217,313,219,322,219,321,212,316,212,313,208,308,207,302,202,302,199,305,194,305,191,308,188,309,184,312,181,318,169,322,164,322,156,320,153,319,149,313,140,302,130,303,128,306,127,306,118,305,117,305,113,304,112,292,112,291,113,285,114,284,113,287,110,287,108,291,103,291,95,288,93,283,93,278,88,269,88,263,91,257,88]], // 6
  [[259,94,256,96,254,100,251,100,248,102,246,102,244,105,244,111,246,114,255,120,255,124,251,126,241,128,230,134,223,141,223,142,221,143,221,147,233,147,234,148,238,148,239,149,242,149,243,150,248,151,252,154,264,160,274,167,281,174,282,174,283,176,292,185,302,200,307,210,307,213,310,218,312,225,316,225,318,223,318,219,317,218,317,216,315,214,315,211,314,211,312,208,311,204,314,200,315,196,320,191,323,185,323,183,332,170,333,163,331,161,327,152,323,146,312,136,315,134,315,119,313,116,304,116,294,120,293,119,293,118,297,115,302,109,302,100,299,98,293,98,286,93,280,93,277,95,274,95,273,96,271,96,268,94]], // 7
  [[266,99,264,101,262,106,257,106,256,107,254,107,252,109,252,116,254,118,254,120,258,123,262,124,263,125,263,129,261,131,257,131,256,132,252,132,251,133,246,134,239,139,236,140,229,148,229,152,241,152,242,153,249,154,252,156,255,156,267,162,272,166,275,167,280,172,284,174,303,195,308,204,310,206,315,216,315,219,318,224,320,231,324,231,326,228,326,224,324,222,324,216,320,213,319,210,322,205,322,202,328,196,329,192,340,175,340,166,338,164,337,158,336,158,332,154,331,151,328,148,324,146,321,143,323,140,323,128,322,127,322,124,318,122,311,122,306,124,304,124,303,123,309,114,309,106,306,104,299,103,295,99,286,99,281,102,277,101,274,99]], // 8
  [[274,105,272,107,272,109,270,112,265,112,264,113,262,113,260,115,260,123,271,132,271,136,266,138,258,139,250,143,246,146,239,154,237,155,237,159,251,159,252,160,255,160,256,161,261,162,268,166,270,166,276,169,281,173,287,176,293,182,294,182,310,199,323,220,323,222,326,228,329,238,333,238,335,234,335,229,333,227,333,224,331,223,328,218,329,217,330,212,335,207,337,200,341,192,347,185,350,179,350,173,346,169,345,165,343,162,340,160,340,158,330,149,330,147,332,145,332,131,330,128,321,128,311,132,310,131,310,130,314,127,314,126,318,122,318,112,317,111,317,109,315,108,308,108,304,105,297,105,296,106,292,106,289,108,287,108,281,105]], // 9
  [[281,113,277,120,272,120,270,121,268,124,268,128,270,132,276,137,280,139,280,143,276,145,267,146,264,148,262,148,255,152,246,162,245,162,245,166,258,166,259,167,263,167,264,168,272,170,292,181,299,187,303,189,304,191,305,191,316,203,317,206,320,209,325,218,327,220,329,224,329,226,333,232,337,245,341,245,341,243,342,242,352,241,352,237,347,236,345,233,343,233,337,227,337,222,339,220,339,218,341,214,345,211,345,208,349,203,349,201,355,194,357,190,358,181,356,179,352,171,349,168,348,165,337,155,340,151,340,143,337,136,336,135,330,135,329,136,323,137,320,139,319,138,319,136,323,133,323,131,326,126,326,118,323,116,316,115,313,112,311,112,310,111,304,111,296,115,294,115,288,112]], // 10
  [[276,130,275,132,276,139,285,145,286,150,285,151,282,151,281,152,278,152,277,153,269,155,267,157,264,158,259,163,258,163,253,169,252,169,252,174,264,174,265,175,271,175,272,176,277,177,284,181,286,181,292,184,309,196,319,206,319,207,329,219,340,239,341,245,343,247,343,249,345,253,349,253,351,250,354,250,356,255,358,255,362,257,374,256,382,262,385,262,390,264,395,264,396,265,402,265,406,268,417,267,417,259,411,258,407,256,393,256,385,252,376,251,375,250,370,250,368,246,365,246,364,245,359,244,357,242,352,241,351,239,349,239,344,234,344,230,347,227,350,221,351,216,357,208,358,205,361,202,364,196,365,189,362,186,359,178,357,177,356,174,353,170,345,163,345,161,347,158,347,154,346,153,346,144,345,143,335,143,328,146,326,146,325,145,325,144,332,137,334,133,334,125,331,123,323,123,316,119,309,119,303,123,302,122,298,122,297,121,289,121,286,124,286,126,284,128,280,128]], // 11
  [[292,126,288,132,284,132,281,134,280,136,280,143,291,151,291,155,290,156,287,156,282,158,278,158,269,163,265,167,261,169,259,172,258,172,257,174,257,178,267,178,272,180,276,180,277,181,282,182,289,186,291,186,303,193,311,200,312,200,325,213,327,217,335,226,342,239,345,249,349,257,353,257,353,255,355,254,357,256,357,258,361,259,364,261,369,261,371,257,371,251,369,249,365,249,364,248,361,248,360,247,355,246,354,244,351,243,348,239,348,235,352,230,355,224,356,219,359,216,363,209,367,206,368,199,369,198,369,192,367,188,364,185,358,175,357,175,349,168,349,164,351,161,351,152,350,151,350,149,348,147,342,147,331,151,329,150,330,148,337,142,337,140,338,139,338,131,337,129,327,128,322,125,313,125,307,128,302,126]], // 12
  [[283,143,283,147,292,155,295,156,296,157,296,160,289,163,285,163,284,164,279,165,269,172,262,180,262,184,276,185,277,186,280,186,281,187,289,189,301,195,318,207,335,225,341,234,343,239,347,245,348,249,350,251,354,264,358,264,359,263,362,265,364,265,368,267,376,268,377,269,377,272,384,272,385,274,393,274,394,273,396,273,398,275,412,276,414,279,422,279,423,278,425,278,425,269,423,269,422,268,411,268,405,265,399,264,396,262,392,262,391,261,387,261,386,260,378,260,377,259,377,257,375,255,362,253,360,251,357,251,354,249,354,247,353,246,353,241,359,233,360,227,365,221,367,216,371,211,371,209,373,206,373,197,369,189,366,186,365,183,360,178,359,178,354,172,357,168,357,164,356,163,355,155,352,153,343,154,339,156,337,156,336,155,336,152,342,145,342,136,339,134,332,134,330,132,328,132,327,131,318,131,316,133,314,133,313,134,310,134,305,132,297,132,295,137,293,139,288,139]], // 13
  [[302,137,298,140,298,142,297,143,291,144,288,147,288,154,293,159,296,159,298,162,300,163,300,165,297,167,288,169,279,175,277,175,273,179,272,179,269,182,268,185,266,186,266,190,280,190,281,191,285,191,286,192,291,193,309,202,333,223,346,241,353,255,356,265,361,265,361,261,360,260,359,253,357,249,358,248,358,246,360,244,361,240,363,238,365,231,377,214,377,202,374,198,373,194,367,186,358,178,358,177,360,176,360,173,361,172,360,160,357,158,345,159,341,161,339,160,339,158,346,150,346,142,344,140,336,140,333,137,329,135,323,135,321,137,319,137,316,140,312,139,310,137]], // 14
  [[295,149,292,152,293,159,296,163,299,163,303,167,303,171,302,172,298,172,297,173,292,174,280,181,279,184,272,190,272,194,278,194,279,195,289,196,311,206,315,210,324,216,340,232,348,244,351,247,356,258,356,260,358,263,358,265,363,275,367,275,367,272,369,270,370,271,370,274,372,275,377,275,379,273,382,273,383,272,383,265,378,265,377,264,374,264,371,262,369,262,365,260,362,256,362,252,365,248,365,246,372,232,372,230,377,225,378,225,378,224,382,220,382,218,383,217,383,210,381,208,381,206,378,202,377,199,375,196,361,183,364,181,364,179,365,178,364,165,361,163,354,163,353,164,349,164,344,166,343,165,344,163,350,156,350,146,348,144,340,144,338,142,336,142,333,140,327,140,325,142,322,142,320,144,316,144,315,143,306,143,302,148]], // 15
  [[296,158,296,165,298,166,300,169,303,169,305,171,307,171,308,172,308,176,306,178,301,178,300,179,294,180,292,182,284,186,282,188,282,190,279,193,277,193,275,196,275,200,282,200,283,201,287,201,288,202,293,202,294,203,302,205,304,207,309,208,311,210,314,211,323,217,336,229,337,229,345,238,351,248,354,251,355,254,358,257,358,259,360,262,361,266,363,268,363,270,367,280,379,280,380,281,388,280,390,282,391,288,400,289,401,284,407,281,407,277,405,276,393,275,391,272,389,271,382,271,378,268,374,268,371,270,370,269,370,265,366,260,366,258,368,256,369,252,375,242,377,235,380,233,384,227,386,226,388,221,388,216,385,212,384,207,381,204,380,201,378,200,377,197,373,196,368,191,366,191,365,190,366,188,369,187,369,185,370,184,368,170,367,169,356,169,355,170,352,170,349,172,348,171,348,168,355,161,355,154,354,153,354,151,352,150,345,150,339,146,332,146,330,148,326,148,325,149,311,148,307,151,307,153,306,154,301,154]], // 16
  [[422,289,422,298,427,298,429,300,431,300,432,302,435,302,436,303,440,303,443,301,443,292,441,292,437,290,434,290,433,289], [314,152,312,154,312,157,311,158,306,159,301,163,301,169,302,171,307,174,309,174,311,177,313,178,313,181,311,183,307,183,306,184,299,185,294,188,290,189,277,201,277,205,286,205,287,206,293,206,294,207,301,208,304,210,306,210,308,212,310,212,318,216,327,222,341,235,342,235,353,248,363,264,363,266,366,271,366,273,368,276,368,278,370,281,371,285,375,285,375,281,376,280,377,281,377,284,379,284,381,286,384,287,385,289,387,289,389,291,391,291,392,292,401,292,401,286,400,285,399,280,396,280,391,276,384,276,383,275,375,274,373,272,373,270,370,264,373,258,375,256,376,252,378,250,378,248,390,230,390,226,392,224,392,220,388,215,385,208,372,194,374,190,374,180,373,179,372,174,362,174,361,175,358,175,355,177,353,176,356,173,357,170,361,165,361,157,360,156,350,155,343,150,337,150,330,154,328,154,322,151]], // 17
  [[311,167,308,170,308,178,319,186,319,190,318,191,315,191,312,193,305,194,303,196,292,201,290,203,290,205,287,207,285,210,284,210,284,214,295,214,300,216,306,216,311,219,316,220,324,224,327,227,330,228,341,236,352,247,352,248,361,258,365,264,366,267,368,269,368,271,371,276,371,278,375,285,375,287,379,295,383,295,385,294,389,296,393,296,395,300,397,301,401,301,401,299,403,297,406,299,417,299,418,297,418,293,416,293,414,291,406,290,400,286,395,285,389,282,383,282,377,275,377,271,379,269,383,259,387,254,388,251,394,245,396,241,399,239,399,232,397,229,396,225,394,223,393,220,387,211,378,203,378,202,381,200,381,189,380,188,380,184,378,182,370,182,362,185,360,184,363,181,368,173,368,166,366,164,356,163,354,161,352,161,349,159,345,159,344,160,341,160,337,163,333,163,328,161,321,161,319,162,316,166]], // 18
  [[310,173,310,181,321,190,321,193,320,194,317,194,314,196,307,197,305,199,297,202,294,206,286,213,286,217,298,217,303,219,308,219,313,222,318,223,326,227,342,238,355,251,355,252,357,253,357,254,367,266,369,271,372,275,372,277,376,284,376,286,379,291,379,293,381,297,385,297,389,299,393,299,396,303,401,303,401,301,403,299,406,301,413,301,415,303,423,303,424,302,424,298,423,296,417,295,415,293,406,292,402,289,393,285,388,285,387,284,385,284,381,280,379,276,379,274,382,271,386,261,392,253,393,250,397,247,398,244,401,241,401,234,399,231,399,229,397,225,394,222,392,217,380,205,383,203,383,190,381,185,372,185,371,186,368,186,363,189,361,188,364,184,367,182,367,180,370,176,370,168,367,166,359,166,357,164,352,163,351,162,346,162,339,166,337,166,330,163,323,163,320,166,320,169,319,170,314,170]], // 19
  [[325,167,321,173,317,173,313,176,313,182,314,184,324,191,324,195,322,197,317,197,316,198,309,199,305,202,302,203,298,206,295,210,291,212,290,214,288,215,288,219,302,219,303,220,310,221,313,223,321,225,323,227,328,229,333,233,339,236,348,244,349,244,367,264,375,279,375,281,377,284,377,286,381,293,381,295,383,299,387,299,388,298,391,300,399,300,400,299,402,299,402,298,404,297,404,293,401,290,396,288,394,286,391,286,386,284,383,281,381,276,385,273,385,270,389,264,391,259,395,255,396,252,400,249,403,245,403,243,404,242,404,237,401,233,401,231,395,223,393,218,386,211,386,210,383,208,386,203,385,191,383,188,372,188,368,190,366,190,365,189,367,187,369,183,369,181,372,177,372,170,371,169,361,169,355,165,348,165,343,168,340,168,336,166,327,166]], // 20
  [[329,169,326,172,326,174,325,175,319,176,316,179,316,187,317,187,319,190,321,190,323,192,326,193,327,194,327,198,325,200,319,200,318,201,315,201,314,202,309,203,306,205,304,205,304,206,301,208,298,212,294,214,291,217,291,221,300,221,301,222,312,223,317,226,324,228,335,234,338,237,346,242,351,247,352,247,354,250,355,250,360,255,372,271,376,279,376,281,378,283,378,285,383,295,385,302,389,302,390,300,395,304,399,304,400,303,404,303,407,300,410,300,410,296,404,292,402,292,397,289,394,289,387,286,384,282,384,279,387,276,387,274,393,265,395,260,399,256,406,246,406,236,404,234,402,229,398,226,395,220,390,215,389,215,386,211,389,209,390,207,390,198,389,197,389,194,385,191,375,191,371,193,369,193,368,192,371,189,373,185,373,183,375,181,375,173,374,172,364,172,359,168,350,168,346,171,343,171,341,169,339,169,338,168,331,168]], // 21
  [[436,307,437,318,444,318,446,320,448,320,449,322,460,322,460,311,452,310,450,308,448,308,447,307], [321,179,318,182,318,188,320,191,323,192,325,194,327,194,328,196,330,197,330,200,328,202,320,203,305,209,301,214,294,219,294,223,307,224,308,225,312,225,313,226,318,227,321,229,323,229,325,231,327,231,337,236,340,239,348,244,362,257,362,258,371,268,376,277,378,279,379,284,381,287,381,289,385,296,385,298,387,302,391,302,391,300,392,299,394,302,396,303,396,306,401,306,404,310,408,310,409,308,411,307,419,311,429,311,430,309,430,305,429,304,424,303,423,302,417,302,407,295,402,294,394,290,391,290,387,285,387,281,390,277,391,273,397,265,399,260,404,256,405,253,409,249,410,241,401,228,400,225,397,223,397,222,389,213,392,209,392,199,391,198,391,195,389,193,380,193,373,196,371,195,375,190,376,187,378,186,380,182,380,178,379,176,376,174,366,174,362,171,354,171,348,174,341,170,336,170,335,171,332,171,329,174,329,176,328,177,325,177]], // 22
  [[337,179,334,181,333,184,331,186,326,187,322,190,322,195,324,198,329,199,331,202,334,204,334,210,333,211,322,212,308,218,307,219,306,224,300,229,300,233,311,233,315,235,320,235,325,238,328,238,330,240,332,240,334,242,337,243,351,253,353,256,360,261,361,263,362,263,369,270,369,272,372,276,374,277,379,287,382,290,383,294,388,304,388,306,392,306,392,297,390,293,395,287,397,280,399,278,399,276,401,274,402,271,413,256,413,251,411,246,406,240,404,235,393,223,394,221,394,210,393,209,393,204,392,203,390,203,389,201,383,201,379,203,377,203,376,202,379,198,379,192,375,190,375,183,374,182,368,182,364,179,356,179,352,182,349,182,344,179]], // 23
  [[340,191,336,194,336,196,333,199,329,199,324,202,324,210,336,218,336,224,335,225,323,226,322,227,317,228,315,230,313,230,309,234,309,235,307,236,306,239,301,242,301,246,311,246,312,247,316,247,322,250,332,253,336,256,341,258,344,261,347,262,360,271,368,279,376,290,378,291,380,294,380,296,385,303,391,315,391,317,395,317,395,307,394,306,399,300,399,298,403,290,404,285,411,277,416,269,416,261,405,244,401,240,399,240,396,237,393,237,392,236,393,235,396,235,398,233,398,222,397,221,396,216,394,215,386,215,385,216,381,216,380,217,378,216,381,211,384,209,385,207,385,198,383,196,373,196,369,191,361,191,355,195,353,195,351,193,346,191]], // 24
  [[325,215,325,222,327,224,331,225,337,230,337,235,332,237,324,238,315,242,310,248,304,252,303,259,323,261,324,262,329,263,332,265,334,265,342,269,345,272,352,275,364,284,367,288,368,288,374,294,374,295,384,307,384,309,388,314,389,318,393,324,393,326,397,333,397,336,401,336,402,334,405,338,409,339,413,343,419,343,421,341,423,342,425,345,429,345,431,347,438,348,438,343,433,341,434,339,437,339,437,334,435,334,434,333,429,333,427,331,422,330,419,327,412,326,410,324,408,324,407,323,402,323,400,322,397,318,397,315,401,312,404,302,407,299,413,288,413,286,419,278,419,273,417,268,411,260,410,257,404,251,403,251,399,246,399,244,400,243,400,232,399,231,398,226,391,225,390,226,387,226,382,228,380,228,379,227,379,226,381,225,383,222,385,217,385,208,383,208,382,207,374,207,370,203,362,203,356,206,352,206,349,204,340,204,337,206,337,210,336,211,330,211]], // 25
  [[409,350,409,356,410,357,410,359,414,362,421,363,422,364,424,364,426,366,430,366,431,364,436,364,440,362,443,362,443,357,439,357,434,353,431,353,429,351,424,351,423,350], [344,228,342,230,342,232,340,236,337,236,336,237,331,238,328,241,328,247,329,249,335,254,341,255,342,256,342,259,339,262,336,262,331,264,327,264,320,267,315,273,315,275,313,276,312,279,311,280,308,280,308,285,319,285,320,286,330,287,331,288,336,289,339,291,344,292,350,295,352,297,357,299,365,306,369,308,384,324,396,342,398,347,400,349,404,349,403,338,407,333,407,329,411,321,411,319,414,316,417,310,422,304,423,294,417,286,417,284,404,271,402,270,402,268,403,267,403,260,402,259,401,250,399,250,398,249,393,249,392,250,389,250,384,252,382,251,391,241,391,231,389,229,381,229,380,230,378,230,376,227,374,227,373,226,368,226,367,227,365,227,362,230,356,230,351,228]], // 26
  [[306,398,303,396,290,396,288,400,282,401,275,409,275,422,284,422,285,417,290,412,295,411,295,406,297,403,306,402], [302,333,302,343,303,344,302,345,302,349,314,349,318,346,320,341,320,336,318,336,317,335,310,335,309,337,307,337,306,336,306,333], [345,253,343,258,341,259,341,261,336,264,332,264,331,266,331,271,334,274,339,276,343,280,343,283,329,289,322,294,315,302,315,304,313,306,311,306,308,308,308,313,309,315,311,315,312,316,312,320,318,320,320,318,322,318,323,317,325,318,331,318,336,323,340,323,341,324,343,324,345,326,359,326,359,322,360,321,362,323,368,326,369,328,370,328,378,336,379,336,382,340,385,340,386,341,387,344,390,347,392,351,393,351,397,356,397,359,399,360,400,365,404,367,407,374,411,374,411,363,410,362,410,358,412,355,412,350,413,349,413,347,415,345,415,343,417,339,427,326,427,323,428,322,428,316,427,314,420,306,417,305,415,303,415,301,409,294,404,294,403,292,400,290,402,288,404,288,404,277,402,274,400,274,399,273,393,273,389,275,386,275,383,277,381,276,381,275,386,270,388,265,390,263,390,256,385,255,384,254,380,254,375,250,368,250,361,255,357,255,356,254,352,254,351,253]], // 27
  [[423,403,423,407,426,409,434,409,437,407,445,408,447,412,454,413,456,416,467,416,467,411,470,409,474,409,474,403,472,402,453,401,451,399,447,399,445,401,442,401,441,399,436,398,435,397,430,397,430,400,429,401,426,401], [345,283,342,291,331,295,331,303,333,305,335,305,338,307,342,308,345,311,345,314,343,316,336,317,330,321,323,324,322,325,322,327,320,329,318,336,314,339,314,343,319,343,320,342,337,342,338,343,342,343,343,344,346,344,347,345,352,346,357,349,362,350,363,352,365,353,368,353,370,355,378,359,381,362,383,362,384,364,401,380,403,384,404,384,407,388,408,391,414,400,423,399,423,394,419,394,416,391,416,389,415,388,417,385,418,376,421,371,421,368,424,363,424,360,429,354,429,352,432,345,432,341,430,340,429,337,418,326,414,324,413,322,407,318,408,316,408,306,407,305,407,301,405,298,399,298,398,299,392,300,385,304,383,303,384,301,388,298,390,294,390,292,393,287,393,282,392,281,367,280,365,282,363,282,361,285,356,285,351,282,347,282]], // 28
  [[341,309,340,311,340,316,338,318,334,319,333,321,328,322,327,324,327,332,336,337,338,337,341,339,343,342,342,343,337,343,336,344,334,344,329,347,327,350,318,358,317,361,312,367,312,372,317,372,320,370,336,370,337,371,346,371,354,374,359,374,360,375,362,375,364,377,366,377,369,380,381,386,384,389,387,390,391,394,392,394,397,399,398,402,400,403,409,413,414,421,418,424,423,434,427,434,427,428,424,425,422,420,422,417,418,411,419,410,419,402,421,398,423,388,426,383,426,379,431,370,431,365,429,361,421,353,417,351,414,347,407,342,409,339,409,335,407,331,407,328,401,323,397,323,396,324,393,324,388,326,386,326,385,325,389,315,389,306,383,306,382,305,375,306,373,304,365,304,363,307,361,307,357,310,352,310,350,308,343,308]], // 29
  [[326,355,323,358,322,364,318,368,315,368,311,370,310,372,310,376,312,380,322,382,323,383,330,383,331,384,331,388,329,390,326,390,321,393,319,395,319,397,318,398,314,399,310,403,310,405,308,407,305,415,300,420,300,425,304,425,306,422,310,421,311,419,342,418,343,419,353,420,356,422,359,422,369,428,371,428,375,431,377,431,383,435,388,437,397,445,398,448,400,448,403,452,405,453,415,463,419,463,419,457,416,455,412,451,412,450,413,449,413,439,414,438,416,428,417,427,417,422,419,418,419,413,421,410,421,403,415,398,415,396,409,390,406,389,404,387,401,387,395,384,395,382,393,381,393,372,391,367,389,365,387,365,386,364,379,364,376,366,374,366,369,371,368,371,367,370,370,364,371,355,373,353,373,348,370,348,369,347,360,347,356,350,352,348,346,348,342,351,338,356]], // 30
];

/** 点 (px, py) 是否在口袋多边形内（奇偶规则；多边形为扁平 [x0,y0,x1,y1,...] 列表） */
function santaSackInside(flat: number[], px: number, py: number): boolean {
  let inside = false;
  for (let i = 0, j = flat.length - 2; i < flat.length; j = i, i += 2) {
    const xi = flat[i];
    const yi = flat[i + 1];
    const xj = flat[j];
    const yj = flat[j + 1];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** 返场层各帧几何：剔除落在该帧礼物口袋轮廓内的粒子（颜色/大小沿用源帧，只删点） */
function buildSacklessGeometries(
  data: SantaFrameData[],
  owned: Array<{ dispose: () => void }>,
): THREE.BufferGeometry[] {
  return data.map((f, fi) => {
    const polys = (SANTA_SACK_FRAMES[fi] ?? []).map((flat) => {
      let minx = Infinity;
      let miny = Infinity;
      let maxx = -Infinity;
      let maxy = -Infinity;
      for (let i = 0; i < flat.length; i += 2) {
        if (flat[i] < minx) minx = flat[i];
        if (flat[i] > maxx) maxx = flat[i];
        if (flat[i + 1] < miny) miny = flat[i + 1];
        if (flat[i + 1] > maxy) maxy = flat[i + 1];
      }
      return { flat, minx, miny, maxx, maxy };
    });
    const n = f.siz.length;
    const pos = new Float32Array(f.pos.length);
    const col = new Float32Array(f.col.length);
    const siz = new Float32Array(n);
    let m = 0;
    for (let i = 0; i < n; i++) {
      const ax = f.pos[i * 3];
      const ay = f.pos[i * 3 + 1];
      const px = ax + SANTA_AX;
      const py = SANTA_AY - ay;
      let hit = false;
      for (const b of polys) {
        if (px < b.minx || px > b.maxx || py < b.miny || py > b.maxy) continue;
        if (santaSackInside(b.flat, px, py)) {
          hit = true;
          break;
        }
      }
      if (hit) continue;
      pos[m * 3] = ax;
      pos[m * 3 + 1] = ay;
      pos[m * 3 + 2] = f.pos[i * 3 + 2];
      col[m * 3] = f.col[i * 3];
      col[m * 3 + 1] = f.col[i * 3 + 1];
      col[m * 3 + 2] = f.col[i * 3 + 2];
      siz[m] = f.siz[i];
      m++;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, m * 3), 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(col.subarray(0, m * 3), 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(siz.subarray(0, m), 1));
    owned.push(geo);
    return geo;
  });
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
  private uBeam = { value: 1.6 };
  private uSpot = { value: new THREE.Vector3() };
  private uSpotW = { value: new THREE.Vector3() };
  private uSpotUv = { value: new THREE.Vector2(0.5, 0.5) };
  private spotNdc = new THREE.Vector3();
  private uSpotI = { value: 0 };
  private uReveal = { value: 1 };
  private uLit = { value: 1 };
  private uWave = { value: 99 };
  private uStarI = { value: 1 };
  private uSolid = { value: 0 };
  private uIgnite = { value: 0 };
  private starBoost = 1.75;
  private uBurstT = { value: 99 };
  private uFlash = { value: 0 };
  private uBulbBoost = { value: 2 };
  private starMat!: THREE.ShaderMaterial;
  private thumb = false;
  private starCondT = 0;
  private starCond = 0;
  private starCondDone = false;
  // 圣诞老人抛礼盒触发的快速凝实：绕过 30s 等待直接从离散态收拢
  private starCondForced = false;
  private starThrowTriggered = false;
  // 圣诞老人出场后到抛礼盒前封存自动聚合：星冠保持离散，避免重复聚合
  private starHoldScattered = false;
  // 出场瞬间星冠正在聚合：按原速播完后立即自动炸开
  private starArriveBurstPending = false;
  private starGiftPos = new THREE.Vector3();
  private starBurstT = -1;
  private starSolidGain = { value: 0 };
  private starSolidIgnite = { value: 1 };
  private starSolidSweepDir = { value: new THREE.Vector2(0.35, 0.94).normalize() };
  private starSolidSweepI = { value: 0 };
  private starSolid?: THREE.Mesh;
  private starNdc = new THREE.Vector3();
  private starNdcR = 0.08;
  private introOn = false;
  // 构造时从 phaseState 拍下的快照：面板改的是 phaseState，本实例只认快照，重进才生效
  private ph = { ceremony: true, snow: true, arrive: true, talk: true, throwGifts: true, retreat: true };
  private introT = 0;
  private spinGate = 1;
  private spotLocal = new THREE.Vector3();
  private sweepD = new THREE.Vector3();
  private sweepQ = new THREE.Quaternion();
  private uSweepDir = { value: new THREE.Vector2(0, -1) };
  private uSweepI = { value: 0 };
  private chargeA = 0;
  private chargePhase = 0;
  private uSnow = { value: 0 };
  private snowOn = false;
  // 主题换色：紫色树只染针叶（aNeedle），粉色雪统一改所有雪材质（uSnow / uSnowWarm / uCanopySnow）
  private uTreePurple = { value: 0 };
  private uPinkSnow = { value: 0 };
  private uPurpleCol = { value: new THREE.Vector3(0.52, 0.13, 1.0) };
  private uPinkCol = { value: new THREE.Vector3(1.0, 0.22, 0.58) };
  private uSnowTint = { value: SNOW_TINT_DEFAULT.clone() };
  private uSnowWarm = { value: SNOW_WARM_DEFAULT.clone() };
  private uCanopySnow = { value: CANOPY_SNOW_DEFAULT.clone() };
  private dialogHandle?: SantaDialogHandle;
  private dialogAnchor = new THREE.Vector3();
  private magic: {
    choice: SantaDialogChoice;
    t: number;
    startSnow: number;
    line: number;
    stage: 'transform' | 'final';
  } | null = null;
  // 积雪闸门：引爆时盖章一次、转速超过甩雪门槛期间每帧刷新，距盖章超过 delay 才允许积雪
  private snowGateT = 0;
  // 可调参数（详情页调参面板实时修改，初始化时读取浏览器本地保存值）
  private snowParams: Tree8SnowParams = loadSnowParams();
  private panel?: HTMLDivElement;
  private panelRead?: HTMLDivElement;
  private panelTip?: HTMLDivElement;
  private panelTick = 0;
  // 甩雪：本帧的有效旋转角速度（dragW 取其绝对值，spinW 保留方向给切向抛速）+ CPU 粒子池
  private dragW = 0;
  private spinW = 0;
  private canopyPos: Float32Array = new Float32Array(0);
  private canopyOuter: Uint32Array | null = null;
  private shedPos = new Float32Array(SHED_POOL * 3);
  private shedVel = new Float32Array(SHED_POOL * 3);
  private shedLife = new Float32Array(SHED_POOL);
  private shedSpan = new Float32Array(SHED_POOL);
  private shedHead = 0;
  private shedAccum = 0;
  private shedLive = 0;
  private shedPosAttr?: THREE.BufferAttribute;
  private shedLifeAttr?: THREE.BufferAttribute;
  private shedScratch = new THREE.Vector3();

  // ---- 阶段三/四/五：圣诞老人出场 → 对话 → 下车抛礼物 ----
  // santaT >= 0 表示出场流程在播；触发是实例级一次性锁（重进场景重建实例 → 每次进入可重新达成）
  private santaT = -1;
  private santaStage: 'idle' | 'arrive' | 'talk' | 'rest' | 'throw' | 'stay' = 'idle';
  private santaShown = false;
  private snowMaxHit = false;
  private santaLanded = false;
  // 帧数据在构造时后台拉取解析；几何体等首次触发才建。没就绪就触发了 → 记 pending，就绪即播
  private santaData?: SantaFrameData[];
  private santaReady = false;
  private santaFailed = false;
  private santaPending = false;
  // 阶段一/二关闭且三/四/五至少一项开启时，资产就绪后自动开始整段流程
  private autoEntry = false;
  private autoLaunched = false;
  private throwFailed = false;
  private santaGroup?: THREE.Group;
  private santaMat?: THREE.ShaderMaterial;
  private santaPts?: THREE.Points[];
  private santaLand?: { x: number; y: number };
  private glideDx = 0;
  private glideDy = 0;
  // 滑入末段斜率（launchSanta 按质心轨迹初速动态匹配，见其注释）；santaTrack = 交棒后
  // 各帧质心的 Catmull-Rom 轨迹（ts/c/m 均从帧 13 起的切片）
  private santaTail = SANTA_GLIDE_TAIL;
  private santaTrack?: {
    ts: number[];
    cxs: number[];
    cys: number[];
    mxs: number[];
    mys: number[];
  };
  private santaPoolMat?: THREE.ShaderMaterial;
  private santaPool?: THREE.Mesh;
  private poofGeo?: THREE.BufferGeometry;
  private poofMat?: THREE.ShaderMaterial;
  private poofA?: THREE.BufferAttribute;
  private poofPos = new Float32Array(POOF_POOL * 3);
  private poofVel = new Float32Array(POOF_POOL * 3);
  private poofLife = new Float32Array(POOF_POOL);
  private poofSpan = new Float32Array(POOF_POOL);
  private poofHead = 0;
  // 施法期五彩粒子（世界坐标系，锚点取施法手世界位置）
  private castSparkGeo?: THREE.BufferGeometry;
  private castSparkMat?: THREE.ShaderMaterial;
  private castSparkA?: THREE.BufferAttribute;
  private castSparkHue?: THREE.BufferAttribute;
  private castSparkPos = new Float32Array(CAST_SPARK_POOL * 3);
  private castSparkVel = new Float32Array(CAST_SPARK_POOL * 3);
  private castSparkLife = new Float32Array(CAST_SPARK_POOL);
  private castSparkSpan = new Float32Array(CAST_SPARK_POOL);
  private castSparkHead = 0;
  private castSparkAccum = 0;
  // 抛礼物衔接段：独立数据/几何体/材质（新层要单独控制 uGlow 做交叉淡化；
  // 礼盒点单独成组并各用一份材质，落树后可按各自朝向单独做背面淡出）
  private throwData?: SantaFrameData[];
  private throwPts?: THREE.Points[];
  private throwMat?: THREE.ShaderMaterial;
  // 施法段（2-2）：castState 控制施法层显示——'cast' 施法阶段（第一部分直播旧层，
  // 之后由施法层拉伸铺满积雪时长）；'stay' 阶段五关闭停在末帧；'fade' 交棒第三部分交叉淡出
  private castData?: SantaFrameData[];
  private castPts?: THREE.Points[];
  private castMat?: THREE.ShaderMaterial;
  private castState: 'none' | 'cast' | 'stay' | 'fade' = 'none';
  private castFadeT = 0;
  // 阶段六退场段：抛礼物末帧后接管圣诞老人层；retreatT<0 表示未开始，
  // retreatPaused=true 表示停在 0.55s 关键帧等用户点完两句气泡
  private retreatData?: SantaFrameData[];
  private retreatPts?: THREE.Points[];
  private retreatMat?: THREE.ShaderMaterial;
  private retreatT = -1;
  private retreatPaused = false;
  private retreatHoldDone = false;
  private retreatSettledT = 0;
  // 驯鹿转身段：退场末帧停稳后自动播一次；turnT<0 表示未开始，播到 CLIP 停驻
  private turnData?: SantaFrameData[];
  private turnPts?: THREE.Points[];
  private turnMat?: THREE.ShaderMaterial;
  private turnT = -1;
  // 起飞撤离段：转身末帧停稳后静 0.35s 自动接播整帧层（含圣诞老人/雪橇/双鹿/缰绳），
  // takeoffT<0 未开始；末帧后程序续接升空飞出并淡出（takeoffGroup 平移 + uGlow 淡出）
  private takeoffData?: SantaFrameData[];
  private takeoffPts?: THREE.Points[];
  private takeoffMat?: THREE.ShaderMaterial;
  private takeoffGroup?: THREE.Group;
  private takeoffT = -1;
  private takeoffWaitT = 0;
  private farewellHandle?: SantaFarewellHandle;
  // 回归段：6 只互动礼盒全部打开后圣诞老人再次从左上角出场，独立 overlay 复用出场帧几何体，
  // 不打断抛礼物时间线（树上剩余礼盒继续跟随树旋转）；santaReturned 为实例级一次性锁
  private returnGroup?: THREE.Group;
  private returnPts?: THREE.Points[];
  private returnMat?: THREE.ShaderMaterial;
  private returnT = -1;
  private returnLanded = false;
  private returnPool = 1;
  private santaReturned = false;
  private returnBubbleOn = false;
  private returnBubbleT = 0;
  private returnHoldT = 0;
  // 返场追加动画层（santa-game-points.bin）：挂 santaGroup 同锚点/缩放，气泡淡出完立刻接管返场层；
  // gameT<0 表示未开始，播完停在末帧随 breathe 呼吸停驻
  private gameData?: SantaFrameData[];
  private gamePts?: THREE.Points[];
  private gameMat?: THREE.ShaderMaterial;
  private gameT = -1;
  private gameFadeT = 1;
  private throwGiftArts?: Map<number, Array<{
    frame: number;
    id: number;
    cx: number;
    cy: number;
    geo: THREE.BufferGeometry;
  }>>;
  private throwGifts?: ThrowGiftInst[];
  // 每次进场随机（均衡分散）的互动礼盒 key 集合，整个实例生命周期固定
  private interactiveKeys = pickInteractiveKeys(THROW_GIFT_DEFS);
  // 6 只互动礼盒里随机挑五只挂树：可点击触发（外观完全一致，靠尝试）、快转摔落、
  // 左右反复甩落、积雪压落、上下反复摇晃摔落；五者互不重复；预演重放时重抽。
  // 剩下一只作为「最后一个可交互礼盒」藏进凝实五角星，点击炸星时掉出
  private clickableKey = 0;
  private speedDropKey = 0;
  private swingDropKey = 0;
  private snowDropKey = 0;
  private verticalDropKey = 0;
  private starGiftKey = 0;
  // 互动礼盒 key → 艺术字道具 id，重抽互动角色时一起洗牌分配
  private giftArtByKey = new Map<number, string>();
  private snowGiftArmed = false;
  private snowGiftLoad = 0;
  private giftClickTimes: number[] = [];
  // 左右反复甩落：当前累计方向、当前方向累计转角、反向确认累计转角、已完成有效换向次数、停手时长
  private swingDir = 0;
  private swingTravel = 0;
  private swingReverse = 0;
  private swingCount = 0;
  private swingIdle = 0;
  // 上下反复摇晃：当前累计方向、当前方向累计竖直拖拽像素、反向确认像素、已完成有效换向次数、停手时长
  private vertDir = 0;
  private vertTravel = 0;
  private vertReverse = 0;
  private vertCount = 0;
  private vertIdle = 0;
  // 快转摔落：持续同方向高速旋转的当前方向与已坚持时长
  private speedDir = 0;
  private speedHold = 0;
  private rewardHandle?: GiftRewardHandle;
  // 奖励弹窗排队：短时间连开多个礼盒时按打开完成先后逐个弹出，前一张关闭后才显示下一张
  private rewardQueue: Array<{ itemId: string; desc: string }> = [];
  private isActive = false;
  private press?: { id: number; x: number; y: number; t: number };
  private pointerOn = false;
  private pointerNdcX = 0;
  private pointerNdcY = 0;
  private cursorOn = false;
  private cursorEl?: HTMLElement | null;
  private giftCursorOn = false;
  private starCursorOn = false;
  private giftNdc = new THREE.Vector3();
  // 礼盒飞行/落树状态：p0=脱手世界坐标；anchor=落树后冻结在 spin 局部坐标的锚点
  private giftAnim = new Map<number, { p0: THREE.Vector3; anchor: THREE.Vector3 | null }>();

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
  private wasDown = false;

  constructor(q: Quality) {
    this.motion = motionOf(q);
    this.uMotion.value = this.motion;
    this.rerollGiftKeys();
    const s = q.particleScale;
    const thumb = q.name === 'thumb';
    this.thumb = thumb;
    // 卡片是横向窗口，树按高度构图会偏小，缩略图拉近一点让它占满画面
    this.frame = thumb ? 0.94 : 1;
    // 缩略图和「减少动效」不放出场仪式，直接是稳定态；阶段一关闭时同样直接进稳定态
    this.ph = {
      ceremony: phaseState.ceremony,
      snow: phaseState.snow,
      arrive: phaseState.arrive,
      talk: phaseState.talk,
      throwGifts: phaseState.throwGifts,
      retreat: phaseState.retreat,
    };
    this.introOn = !thumb && !reducedMotion && this.ph.ceremony;
    // 阶段一/二关闭且三/四/五至少一项开启：资产就绪后自动依次播放（出场→对话→抛礼物），不再直达终态
    this.autoEntry =
      !thumb && !this.ph.ceremony && !this.ph.snow && (this.ph.arrive || this.ph.talk || this.ph.throwGifts);
    // 缩略图只有几百像素宽，粒子星辉在那里要加亮一档、放大一点才读得出五角星
    this.starBoost = thumb ? 2.8 : 1.75;
    if (this.introOn) {
      this.uBeam.value = 0;
      this.uReveal.value = 0;
      this.uLit.value = 0;
      this.uWave.value = -6;
      this.uStarI.value = 0;
      this.uSolid.value = 1;
      this.uIgnite.value = 0;
      this.uSweepI.value = 0;
      this.chargeA = 0;
      this.uSpotI.value = 0;
      this.spinGate = 0;
    } else if (!thumb) {
      // 跳过仪式的稳定态：uniform 默认值全是终值，只差星体点亮和积雪开闸
      // （树已点亮、雪从 0 开始按阶段二开关积累、自转直接可用）
      this.uIgnite.value = 1;
      this.snowOn = true;
      this.snowGateT = 0;
    }
    if (!this.ph.snow && !this.autoEntry) {
      // 阶段二跳过且不自动进入阶段三流程：树直接以满雪状态出现；
      // 快转仍可甩落积雪（后期按积雪节奏回补），snowMaxHit 直接置位让阶段三彩蛋甩净即触发。
      // 自动阶段三流程则保持无雪开场，直到用户完成主题选择、圣诞老人施法才开始积雪
      this.uSnow.value = 1;
      this.snowMaxHit = true;
    }

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 90);
    this.camera.position.set(0, this.camY, this.dist);
    this.camera.lookAt(0, 0.12, 0);
    this.world.add(this.spin);
    this.scene.add(this.world);

    // dark: 0 自带开关(gain) / 1 随灯珠逐步点亮 / 2 整体随星爆波前淡入
    // worldSpot: 粒子挂在 scene 而不是 spin 时，光斑要用世界坐标
    const spark = (
      boost: number,
      dark = 0,
      gain: { value: number } = { value: 1 },
      worldSpot = false,
    ): THREE.ShaderMaterial => {
      const m = new THREE.ShaderMaterial({
        uniforms: {
          uTime: this.uTime,
          uProj: this.uProj,
          uMotion: this.uMotion,
          uRef: this.uRef,
          uBeam: this.uBeam,
          uSpot: worldSpot ? this.uSpotW : this.uSpot,
          uSpotI: this.uSpotI,
          uReveal: this.uReveal,
          uLit: this.uLit,
          uWave: this.uWave,
          uGain: gain,
          uDark: { value: dark },
          uBoost: { value: boost },
          uSnow: { value: 0 },
          uCondense: { value: 0 },
          uStarBurst: { value: 0 },
          uBurstProg: { value: 0 },
          uTreePurple: this.uTreePurple,
          uPinkSnow: this.uPinkSnow,
          uPurpleCol: this.uPurpleCol,
          uPinkCol: this.uPinkCol,
          uSnowTint: this.uCanopySnow,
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

    // 积雪只盖树冠：树冠材质换上共享的 uSnow，灯串和树干保持出厂的 0
    const canopyMat = spark(1, 1);
    canopyMat.uniforms.uSnow = this.uSnow;
    const canopyGeo = buildCanopy(Math.max(900, Math.round(26000 * s)));
    add(canopyGeo, canopyMat, this.spin);
    // 甩雪粒子要从树冠表面随机起飞，留一份本地坐标；
    // 只挑外层表面（水平半径靠外）的点，从内部起飞的会被亮树冠吞掉看不见
    const canopyAttr = canopyGeo.getAttribute('position') as THREE.BufferAttribute;
    this.canopyPos = canopyAttr.array as Float32Array;
    const outer: number[] = [];
    for (let i = 0; i < canopyAttr.count; i++) {
      const x = this.canopyPos[i * 3];
      const z = this.canopyPos[i * 3 + 2];
      if (x * x + z * z > 1.7) outer.push(i);
    }
    if (outer.length > 50) this.canopyOuter = new Uint32Array(outer);
    add(buildGarland(Math.max(120, Math.round(1250 * Math.min(1, s * 2.2)))), spark(1.6, 1), this.spin);
    add(buildTrunk(Math.max(60, Math.round(420 * s))), spark(1, 1), this.spin);
    this.starMat = spark(this.starBoost, 0, this.uStarI);
    add(buildStar(thumb ? 300 : 540, thumb ? 1.7 : 1), this.starMat, this.star);
    if (!thumb) add(buildStarFill(2000), this.starMat, this.star);
    this.star.position.set(0, TIP_Y + 0.46, 0);
    this.scene.add(this.star);

    /* 星冠实体（SDF 五角星）：凝实态与阶段一星核共用同一颗实心凝实五角星 */
    if (!thumb) {
      const solidGeo = new THREE.PlaneGeometry(2.1, 2.1);
      const solidMat = new THREE.ShaderMaterial({
        uniforms: {
          uGain: this.starSolidGain,
          uIgnite: this.starSolidIgnite,
          uSweepDir: this.starSolidSweepDir,
          uSweepI: this.starSolidSweepI,
          uRf: { value: 0.46 },
        },
        vertexShader: PLANE_V,
        fragmentShader: STAR_F,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const solid = new THREE.Mesh(solidGeo, solidMat);
      solid.scale.setScalar(STAR_COND_R);
      solid.renderOrder = 9;
      solid.visible = false;
      this.starSolid = solid;
      this.owned.push(solidGeo, solidMat);
      this.star.add(solid);
    }

    const starFlashGeo = new THREE.PlaneGeometry(6.4, 6.4);
    const starFlashMat = new THREE.ShaderMaterial({
      uniforms: { uBurstT: this.uBurstT },
      vertexShader: PLANE_V,
      fragmentShader: STARFLASH_F,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const starFlash = new THREE.Mesh(starFlashGeo, starFlashMat);
    starFlash.renderOrder = 4000;
    this.owned.push(starFlashGeo, starFlashMat);
    this.star.add(starFlash);

    /* 灯珠：暖光珠本体 + 一圈范围更大的柔光，照亮附近那一片 */
    const bulbMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: this.uTime,
        uProj: this.uProj,
        uRef: this.uRef,
        uBeam: this.uBeam,
        uLit: this.uLit,
        uBoost: this.uBulbBoost,
      },
      vertexShader: BULB_V,
      fragmentShader: BULB_F,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.owned.push(bulbMat);
    add(buildBulbs(76), bulbMat, this.spin);

    /* 星爆碎片 */
    const burstMat = new THREE.ShaderMaterial({
      uniforms: { uProj: this.uProj, uBurstT: this.uBurstT },
      vertexShader: BURST_V,
      fragmentShader: BURST_F,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.owned.push(burstMat);
    const burst = new THREE.Points(buildBurst(thumb ? 80 : 380), burstMat);
    burst.position.set(0, TIP_Y + 0.46, 0);
    burst.frustumCulled = false;
    this.owned.push(burst.geometry);
    this.scene.add(burst);

    /* 全屏闪光 */
    const flashMat = new THREE.ShaderMaterial({
      uniforms: { uFlash: this.uFlash },
      vertexShader: FULLSCREEN_V,
      fragmentShader: FLASH_F,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const flashGeo = new THREE.PlaneGeometry(2, 2);
    const flash = new THREE.Mesh(flashGeo, flashMat);
    flash.frustumCulled = false;
    flash.renderOrder = 5000;
    this.owned.push(flashGeo, flashMat);
    this.scene.add(flash);

    add(buildDrift(Math.max(120, Math.round(1100 * s))), spark(1, 1, { value: 1 }, true), this.scene);
    add(buildBokeh(thumb ? 80 : 240), spark(1, 2, { value: 1 }, true), this.scene);

    /* 飘雪 */
    const snow = buildSnow(Math.max(400, Math.round(3400 * Math.min(1, s * 1.6))));
    this.uFall.value = snow.fall;
    const snowMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: this.uTime,
        uProj: this.uProj,
        uMotion: this.uMotion,
        uFall: this.uFall,
        uSpotW: this.uSpotW,
        uSpotI: this.uSpotI,
        uReveal: this.uReveal,
        uWave: this.uWave,
        uLit: this.uLit,
        uSnowTint: this.uSnowTint,
        uSnowWarm: this.uSnowWarm,
      },
      vertexShader: SNOW_V,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform vec3 uSnowTint;
        uniform vec3 uSnowWarm;
        varying float vA;
        varying float vSoft;
        varying float vWarm;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float r = length(d);
          if (r > 0.5) discard;
          float core = smoothstep(0.5, 0.1, r);
          float ring = smoothstep(0.5, 0.38, r) * smoothstep(0.2, 0.42, r) * vSoft * 0.6;
          float a = (core * 0.88 + ring) * vA;
          vec3 col = mix(uSnowTint, uSnowWarm, vWarm);
          gl_FragColor = vec4(col * a, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.owned.push(snow.geo, snowMat);
    this.scene.add(new THREE.Points(snow.geo, snowMat));

    /* 甩雪粒子池：拖拽甩动时积雪从这里抛出，世界坐标每帧写回 */
    const shedGeo = new THREE.BufferGeometry();
    const shedSize = new Float32Array(SHED_POOL);
    for (let i = 0; i < SHED_POOL; i++) {
      shedSize[i] = range(0.03, 0.08);
      this.shedPos[i * 3 + 1] = -999;
    }
    shedGeo.setAttribute('position', new THREE.BufferAttribute(this.shedPos, 3).setUsage(THREE.DynamicDrawUsage));
    shedGeo.setAttribute('aLife', new THREE.BufferAttribute(new Float32Array(SHED_POOL), 1).setUsage(THREE.DynamicDrawUsage));
    shedGeo.setAttribute('aSize', new THREE.BufferAttribute(shedSize, 1));
    shedGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 50);
    this.shedPosAttr = shedGeo.getAttribute('position') as THREE.BufferAttribute;
    this.shedLifeAttr = shedGeo.getAttribute('aLife') as THREE.BufferAttribute;
    const shedMat = new THREE.ShaderMaterial({
      uniforms: { uProj: this.uProj, uSnowTint: this.uSnowTint },
      vertexShader: SHED_V,
      fragmentShader: SHED_F,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.owned.push(shedGeo, shedMat);
    this.scene.add(new THREE.Points(shedGeo, shedMat));

    /* 上升余烬 */
    const emberMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: this.uTime,
        uProj: this.uProj,
        uMotion: this.uMotion,
        uReveal: this.uReveal,
        uTint: { value: new THREE.Color('#ffcf87') },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aSeed;
        attribute float aSize;
        uniform float uTime;
        uniform float uProj;
        uniform float uMotion;
        uniform float uReveal;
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
          vA = sin(life * 3.14159) * 0.9 * uReveal;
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
      uniforms: { uTime: this.uTime, uReveal: this.uReveal },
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
        uniform float uReveal;
        varying vec2 vUv;
        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float d = length(p);
          float pool = pow(max(0.0, 1.0 - d), 4.0);
          float pulse = 0.88 + 0.12 * sin(uTime * 0.8);
          // 光池跟着整场点亮一起出现
          float gi = uReveal;
          vec3 col = mix(vec3(0.14, 0.50, 0.34), vec3(1.0, 0.72, 0.38), 0.30) * pool * 0.075 * pulse * gi;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    // 半径要跟树底齐平：地面几乎是被平视的，光池一大就摊成横贯屏幕的雾带
    const groundGeo = new THREE.PlaneGeometry(8, 8);
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = BASE_Y - 0.14;
    ground.renderOrder = -2;
    this.owned.push(groundGeo, groundMat);
    this.scene.add(ground);

    /* 夜空背景：填满整个 slot，保证 RT 不透明 */
    const bgMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: this.uTime,
        uRes: this.uRes,
        uReveal: this.uReveal,
        uSpotUv: this.uSpotUv,
        uSpotI: this.uSpotI,
      },
      vertexShader: FULLSCREEN_V,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform float uTime;
        uniform vec2 uRes;
        uniform float uReveal;
        uniform vec2 uSpotUv;
        uniform float uSpotI;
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
          // 灯珠把紧挨着它的那一小片夜空照亮，范围要收住，否则整屏像起雾。
          // 这层只是背景底光，照亮树身和雪花的是雪花/针叶自己的 uSpot 项，收紧它不影响照明范围
          vec2 sg = (uv - uSpotUv) * vec2(uRes.x / max(uRes.y, 1.0), 1.0);
          float pool = exp(-dot(sg, sg) * 100.0);
          gl_FragColor = vec4(c * uReveal + vec3(0.048, 0.040, 0.030) * pool * uSpotI, 1.0);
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

    // 详情页（非缩略图）挂一个调参面板，缩略图不建；帧数据也只在详情页后台预取
    if (!thumb) {
      this.buildPanel();
      this.loadSanta();
      window.addEventListener('pointerdown', this.onGiftPointerDown);
      window.addEventListener('pointerup', this.onGiftPointerUp);
      window.addEventListener('pointercancel', this.onGiftPointerCancel);
    }
  }

  /** 详情页右下角的调参面板：积雪/甩雪参数实时可改，dispose 时移除 */
  private buildPanel(): void {
    const P = this.snowParams;
    const panel = document.createElement('div');
    panel.style.cssText =
      'position:fixed;right:12px;bottom:12px;z-index:60;width:224px;padding:10px 12px 9px;' +
      'border-radius:10px;background:rgba(8,12,10,.84);border:1px solid rgba(95,227,161,.3);' +
      'color:#cfe8da;font:11px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;' +
      'user-select:none;-webkit-user-select:none;backdrop-filter:blur(6px);';
    // 挡掉冒泡到 window 的指针事件，调滑块时树不跟着视差/旋转
    panel.addEventListener('pointermove', (e) => e.stopPropagation());
    panel.addEventListener('pointerdown', (e) => e.stopPropagation());

    // 标题栏可点击折叠：面板常驻右下角会挡住画面。右侧用带文字的胶囊按钮提示，
    // 光一个小箭头太隐蔽，用户发现不了还能收起
    const headRow = document.createElement('div');
    headRow.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;' +
      'margin-bottom:2px;letter-spacing:.08em;';
    const title = document.createElement('div');
    title.textContent = '积雪 · 甩雪 调参';
    title.style.cssText = 'color:#5fe3a1;';
    const foldBtn = document.createElement('span');
    foldBtn.textContent = '收起 ▴';
    foldBtn.style.cssText =
      'flex:none;color:#9fd8bd;font-size:10px;line-height:1.4;padding:2px 9px;' +
      'border:1px solid rgba(95,227,161,.5);border-radius:999px;cursor:pointer;' +
      'transition:color .2s ease,border-color .2s ease;';
    foldBtn.addEventListener('pointerenter', () => {
      foldBtn.style.color = '#5fe3a1';
      foldBtn.style.borderColor = 'rgba(95,227,161,.85)';
    });
    foldBtn.addEventListener('pointerleave', () => {
      foldBtn.style.color = '';
      foldBtn.style.borderColor = '';
    });
    headRow.append(title, foldBtn);
    panel.appendChild(headRow);
    const content = document.createElement('div');
    panel.appendChild(content);
    // 默认收起：面板常驻右下角，起手就挡画面；胶囊上「展开 ▾」提示怎么打开
    content.style.display = 'none';
    foldBtn.textContent = '展开 ▾';
    headRow.addEventListener('click', () => {
      const open = content.style.display === 'none';
      content.style.display = open ? 'block' : 'none';
      foldBtn.textContent = open ? '收起 ▴' : '展开 ▾';
      // 收起时行都消失，行上的 pointerleave 不再触发，悬着的浮层要手动关掉
      if (!open) hideTip();
    });
    // 触屏没有悬停（点参数名展开行内说明），桌面悬停出快速浮层
    const tip = document.createElement('div');
    tip.textContent = '悬停或点参数名看说明';
    tip.style.cssText = 'color:#7fae98;font-size:10px;margin-bottom:6px;letter-spacing:.04em;';
    content.appendChild(tip);

    // 自定义悬停提示：原生 title 要等约 1s 且浏览器不可配；这里 150ms 即出。
    // 仅鼠标触发（触屏点参数名展开行内说明），pointer-events:none 防止提示本身挡住悬停
    const tooltip = document.createElement('div');
    tooltip.style.cssText =
      'position:fixed;z-index:70;display:none;pointer-events:none;max-width:232px;padding:7px 10px;' +
      'border-radius:8px;background:rgba(8,12,10,.96);border:1px solid rgba(95,227,161,.4);' +
      'color:#cfe8da;font:10.5px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;' +
      'box-shadow:0 4px 14px rgba(0,0,0,.5);';
    // 必须挂在 body 上：面板的 backdrop-filter 会成为 fixed 后代的包含块，
    // 挂在面板里坐标就变成面板相对坐标，浮层会飞出视口
    document.body.appendChild(tooltip);
    let tipTimer = 0;
    const showTip = (rowEl: HTMLElement, text: string) => {
      window.clearTimeout(tipTimer);
      tipTimer = window.setTimeout(() => {
        tooltip.textContent = text;
        tooltip.style.display = 'block';
        const rect = rowEl.getBoundingClientRect();
        const w = tooltip.offsetWidth;
        const h = tooltip.offsetHeight;
        tooltip.style.left = Math.min(Math.max(rect.left, 8), innerWidth - w - 8) + 'px';
        let top = rect.top - h - 6;
        if (top < 8) top = rect.bottom + 6;
        tooltip.style.top = top + 'px';
      }, 150);
    };
    const hideTip = () => {
      window.clearTimeout(tipTimer);
      tooltip.style.display = 'none';
    };

    // 阶段开关行：写的是模块级 phaseState，当前实例只认构造时的快照，所以重进场景才生效
    const phaseRows: Array<{
      label: string;
      key: 'ceremony' | 'snow' | 'arrive' | 'talk' | 'throwGifts' | 'retreat';
      desc: string;
    }> = [
      {
        label: '阶段一 · 出场仪式',
        key: 'ceremony',
        desc: '灯珠自下而上点亮 → 星核引爆 → 全屏亮起的开场流程。08 默认关闭：进入场景树已点亮。开启后重进场景先播仪式，再按后续阶段衔接。重进场景后生效。',
      },
      {
        label: '阶段二 · 逐渐积雪',
        key: 'snow',
        desc: '雪从 0 按积满耗时匀速积到满。关闭后不做开场逐渐积雪；阶段三/四/五开启时树以无雪开场，对话选主题圣诞老人施法才积雪，全部关闭时直接以满雪状态出现。之后甩落的雪仍会按延时/耗时重新积回。重进场景后生效。',
      },
      {
        label: '阶段三 · 圣诞老人出场动画',
        key: 'arrive',
        desc: '圣诞老人乘雪橇滑入降落并停稳，树保持无雪，直到阶段四对话选完主题、圣诞老人开始施法才积雪。默认开启：阶段一/二关闭时进场自动按顺序播放整段流程（出场→对话→下车抛礼物）。关闭后跳过出场动画，圣诞老人直接停在雪橇上进入对话或下车阶段。重进场景后生效。',
      },
      {
        label: '阶段四 · 圣诞老人对话',
        key: 'talk',
        desc: '停稳后立刻从圣诞老人身上弹出三句对话气泡，第三句给三个选项（圣诞树变紫 / 雪花变粉 / 保持原样），选完立刻进入下车抛礼物。关闭后跳过对话，停稳 2 秒直接进入下车抛礼物。重进场景后生效。',
      },
      {
        label: '阶段五 · 圣诞老人下车抛礼物',
        key: 'throwGifts',
        desc: '圣诞老人下车抛礼物，礼盒全部落树并可开始互动，抛礼时星冠会凝实一次。默认开启。关闭后跳过下车抛礼物，圣诞老人留在雪橇上，树上没有抛下的礼盒。重进场景后生效。',
      },
      {
        label: '阶段六 · 圣诞老人退场',
        key: 'retreat',
        desc: '抛礼物结束后圣诞老人转身走回雪橇，播到 0.55s 暂停并弹出两句对话（逐句点击推进），点完后继续坐进雪橇停在 2.60s 坐定帧；随后驯鹿转身调头停一拍，自动接播起飞撤离（整组调头、向左奔跑，雪橇掉头完成后加速朝屏幕左上角飞离并淡出，掉头完成起跑时即冒出「拜拜」气泡并随雪橇淡出）。默认开启，依赖阶段五：关闭阶段五时不播退场（转身与起飞一并跳过）。重进场景后生效。',
      },
    ];
    const phasePaints: Array<() => void> = [];
    const sliderSyncs: Array<() => void> = [];
    for (const pr of phaseRows) {
      const row = document.createElement('div');
      row.style.cssText = 'margin-bottom:5px;';
      const head = document.createElement('div');
      head.style.cssText = 'display:flex;justify-content:space-between;gap:8px;align-items:center;';
      const name = document.createElement('span');
      name.textContent = pr.label;
      name.style.cssText = 'cursor:help;border-bottom:1px dotted rgba(95,227,161,.45);';
      const sw = document.createElement('span');
      sw.style.cssText =
        'flex:none;cursor:pointer;font-size:10px;line-height:1.5;padding:0 9px;' +
        'border:1px solid rgba(95,227,161,.35);border-radius:999px;';
      const paint = () => {
        sw.textContent = phaseState[pr.key] ? '开' : '关';
        sw.style.color = phaseState[pr.key] ? '#5fe3a1' : '#6d857c';
      };
      paint();
      phasePaints.push(paint);
      sw.addEventListener('click', () => {
        phaseState[pr.key] = !phaseState[pr.key];
        paint();
        savePanelState(this.snowParams, phaseState);
      });
      const desc = document.createElement('div');
      desc.textContent = pr.desc;
      desc.style.cssText =
        'display:none;color:#7fae98;font-size:10px;line-height:1.5;margin-top:3px;padding-right:2px;';
      name.addEventListener('click', () => {
        const open = desc.style.display === 'none';
        desc.style.display = open ? 'block' : 'none';
        name.style.color = open ? '#5fe3a1' : '';
      });
      row.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'mouse') showTip(row, pr.desc);
      });
      row.addEventListener('pointerleave', (e) => {
        if (e.pointerType === 'mouse') hideTip();
      });
      if (pr.key === 'arrive') {
        // 预演：不等真实触发条件，立刻按当前阶段开关重放整段流程（方便验收）
        const pv = document.createElement('span');
        pv.textContent = '预演';
        pv.style.cssText =
          'flex:none;cursor:pointer;font-size:10px;line-height:1.5;padding:0 9px;' +
          'border:1px solid rgba(95,227,161,.25);border-radius:999px;color:#8fb8a4;';
        pv.addEventListener('click', () => this.previewSanta());
        head.append(name, pv, sw);
      } else {
        head.append(name, sw);
      }
      row.append(head, desc);
      content.appendChild(row);
    }

    const rows: Array<{
      key: keyof typeof P;
      label: string;
      /** 悬停整行时显示的参数含义说明 */
      title: string;
      min: number;
      max: number;
      step: number;
      digits: number;
      unit: string;
    }> = [
      {
        key: 'delay',
        label: '积雪延迟',
        title: '星核引爆后等多久开始积雪；甩雪停下后也等同样久才恢复积雪（两处共用）',
        min: 0,
        max: 8,
        step: 0.1,
        digits: 1,
        unit: 's',
      },
      {
        key: 'span',
        label: '积满耗时',
        title: '积雪从 0% 匀速积满到 100% 需要的秒数',
        min: 5,
        max: 60,
        step: 1,
        digits: 0,
        unit: 's',
      },
      {
        key: 'shedW0',
        label: '甩雪阈值',
        title: '转速超过多少 rad/s 才触发甩雪；慢拖和正常自转都不会打断积雪',
        min: 1,
        max: 10,
        step: 0.1,
        digits: 1,
        unit: 'rad/s',
      },
      {
        key: 'shedRate',
        label: '甩落速率',
        title: '超过阈值后每多转 1 rad/s，每秒多甩掉多少比例的积雪',
        min: 0.1,
        max: 1.2,
        step: 0.02,
        digits: 2,
        unit: '/(rad/s)',
      },
      {
        key: 'shedEmit',
        label: '甩雪密度',
        title: '每单位积雪量抛出的雪粒数量，数值越大甩雪时飞出的雪越多',
        min: 4000,
        max: 15000,
        step: 100,
        digits: 0,
        unit: '颗',
      },
    ];
    for (const r of rows) {
      const row = document.createElement('div');
      row.style.cssText = 'margin-bottom:5px;';
      const head = document.createElement('div');
      head.style.cssText = 'display:flex;justify-content:space-between;gap:8px;';
      const name = document.createElement('span');
      name.textContent = r.label;
      // 点按展开行内说明：触屏上没有 hover，这是看含义的唯一入口；点开的名字变亮作状态反馈
      name.style.cssText = 'cursor:help;border-bottom:1px dotted rgba(95,227,161,.45);';
      const val = document.createElement('span');
      val.textContent = P[r.key].toFixed(r.digits) + ' ' + r.unit;
      val.style.cssText = 'color:#8fb8a4;';
      head.append(name, val);
      const desc = document.createElement('div');
      desc.textContent = r.title;
      desc.style.cssText =
        'display:none;color:#7fae98;font-size:10px;line-height:1.5;margin-top:3px;padding-right:2px;';
      name.addEventListener('click', () => {
        const open = desc.style.display === 'none';
        desc.style.display = open ? 'block' : 'none';
        name.style.color = open ? '#5fe3a1' : '';
      });
      row.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'mouse') showTip(row, r.title);
      });
      row.addEventListener('pointerleave', (e) => {
        if (e.pointerType === 'mouse') hideTip();
      });
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(r.min);
      input.max = String(r.max);
      input.step = String(r.step);
      input.value = String(P[r.key]);
      input.style.cssText = 'width:100%;margin:2px 0 0;accent-color:#5fe3a1;height:14px;cursor:pointer;';
      const sync = () => {
        const v = P[r.key];
        input.value = String(v);
        val.textContent = v.toFixed(r.digits) + ' ' + r.unit;
      };
      sliderSyncs.push(sync);
      input.addEventListener('input', () => {
        const v = Number(input.value);
        if (!Number.isFinite(v)) return;
        P[r.key] = v;
        val.textContent = v.toFixed(r.digits) + ' ' + r.unit;
        savePanelState(this.snowParams, phaseState);
      });
      row.append(head, input, desc);
      content.appendChild(row);
    }

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.textContent = '恢复默认';
    resetBtn.style.cssText =
      'display:block;width:100%;margin:7px 0 0;padding:4px 0;border-radius:999px;' +
      'border:1px solid rgba(95,227,161,.35);background:rgba(95,227,161,.06);color:#9fd8bd;' +
      'font:inherit;font-size:10px;line-height:1.5;letter-spacing:.08em;cursor:pointer;';
    resetBtn.addEventListener('pointerenter', (e) => {
      resetBtn.style.color = '#5fe3a1';
      resetBtn.style.borderColor = 'rgba(95,227,161,.75)';
      if (e.pointerType === 'mouse') showTip(resetBtn, '把积雪/甩雪参数和阶段开关恢复为默认值；阶段开关重进场景后生效');
    });
    resetBtn.addEventListener('pointerleave', (e) => {
      resetBtn.style.color = '';
      resetBtn.style.borderColor = '';
      if (e.pointerType === 'mouse') hideTip();
    });
    resetBtn.addEventListener('click', () => {
      Object.assign(this.snowParams, SNOW_DEFAULTS);
      Object.assign(phaseState, PHASE_DEFAULTS);
      clearPanelState();
      for (const sync of sliderSyncs) sync();
      for (const paint of phasePaints) paint();
      hideTip();
    });
    content.appendChild(resetBtn);
    const read = document.createElement('div');
    read.style.cssText =
      'margin-top:2px;color:#8fb8a4;border-top:1px solid rgba(95,227,161,.18);padding-top:5px;';
    content.appendChild(read);
    document.body.appendChild(panel);
    this.panel = panel;
    this.panelRead = read;
    this.panelTip = tooltip;
  }

  update(ctx: FrameCtx): void {
    this.isActive = ctx.active;
    this.t += ctx.dt * this.motion;
    this.uTime.value = this.t;
    // 积雪：星核引爆后就开始（调试期提前了起点），匀速积到 1。
    // 小幅度拖拽完全不影响；转速超过甩雪阈值才算打断——甩雪进行中不积，
    // 闸门被持续刷新，停下后还要再过 delay 才恢复，已积的雪不重来。
    // 阶段二关闭只跳过开场逐渐积雪；进入阶段三/礼盒互动（santaShown）后甩落的雪仍会回补
    // 但圣诞老人出场/对话/魔法过渡期间暂停回补：甩净后树保持无雪直到用户完成选择
    const P = this.snowParams;
    if (
      this.snowOn &&
      (this.ph.snow || this.santaShown) &&
      !this.snowRefillPaused() &&
      this.dragW <= P.shedW0 &&
      this.t - this.snowGateT >= P.delay
    ) {
      this.uSnow.value = Math.min(1, this.uSnow.value + ctx.dt / P.span);
      if (this.uSnow.value >= 0.999) this.snowMaxHit = true;
    }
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
        // 惯性取最近约 70ms 的平均角速度而不是松手前最后一帧：
        // 最后一次 pointermove 和 pointerup 之间常隔着一帧 dx=0，只看最后一帧会直接停死
        const inst = dyaw / Math.max(ctx.dt, 1 / 240) * 0.45;
        this.yawVel += (inst - this.yawVel) * Math.min(1, ctx.dt * 14);
        this.spinW = dyaw / Math.max(ctx.dt, 1 / 240);
        this.dragW = Math.abs(this.spinW);
        // 上下的幅度收小一点：俯仰只是临时观察视角，不需要那么大的行程
        this.pitchTarget = Math.max(-0.42, Math.min(0.5, this.pitchTarget + inp.dy * 0.003));
      } else {
        this.yaw += this.yawVel * ctx.dt * 3.2;
        this.yawVel *= Math.pow(0.05, ctx.dt);
        this.spinW = this.yawVel * 3.2;
        this.dragW = Math.abs(this.spinW);
        // 自转和卡片同档，否则从卡片点进全屏会像是停了
        this.yaw += ctx.dt * 0.125 * this.motion * this.spinGate;
        // 松手后俯仰缓慢回正：拖出的俯视/仰视只是临时视角，不留在原地
        this.pitchTarget += (0 - this.pitchTarget) * Math.min(1, ctx.dt * 1.5);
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
      this.pointerNdcX = inp.px;
      this.pointerNdcY = -inp.py;
      let overCanvas = false;
      if (!inp.down) {
        // 调参面板/浮层会拦截指针，用命中测试确认指针下确实是画布容器（canvas 本身
        // pointer-events:none，命中到的是包着它的舞台容器）才算悬停
        const cx = (inp.px * 0.5 + 0.5) * window.innerWidth;
        const cy = (inp.py * 0.5 + 0.5) * window.innerHeight;
        overCanvas = this.canvasHitAt(cx, cy) !== null;
      }
      this.pointerOn = overCanvas;
    } else {
      // 缩略图：固定小俯角 + 缓慢自转，不做交互
      this.pointerOn = false;
      this.dragW = 0;
      this.yaw += ctx.dt * 0.12 * this.motion * this.spinGate;
      this.pitch += (-0.05 - this.pitch) * Math.min(1, ctx.dt * 3);
      this.world.rotation.x = this.pitch;
      this.camX += (0 - this.camX) * Math.min(1, ctx.dt * 2);
      this.camY += (0.95 - this.camY) * Math.min(1, ctx.dt * 2);
      this.camera.position.x = this.camX;
      this.camera.position.y = this.camY;
      this.camera.lookAt(0, 0.12, 0);
    }

    // 星冠屏幕投影：凝实后点击命中判定与悬停手型光标共用
    if (!this.thumb) {
      this.camera.updateMatrixWorld();
      this.starNdc.copy(this.star.position).project(this.camera);
      const starDist = Math.max(
        0.5,
        Math.hypot(
          this.star.position.x - this.camera.position.x,
          this.star.position.y - this.camera.position.y,
          this.star.position.z - this.camera.position.z,
        ),
      );
      const starTanHalf = Math.tan(((this.camera.fov * 0.5) * Math.PI) / 180);
      this.starNdcR = 0.78 / (starTanHalf * starDist);
    }

    this.spin.rotation.y = this.yaw;

    // 甩雪：只有甩得够快积雪才离心脱落；甩掉的雪量按剩余雪量折算成飞出的雪粒，
    // 所以雪快甩光时只剩零星几颗，不会凭空喷雪。魔法过渡期间锁死积雪，不允许甩落
    if (!this.magic && this.dragW > P.shedW0 && this.uSnow.value > 0.001) {
      const rate = Math.min(1.15, (this.dragW - P.shedW0) * P.shedRate);
      const before = this.uSnow.value;
      this.uSnow.value = Math.max(0, before - rate * ctx.dt);
      this.shedAccum += rate * before * P.shedEmit * ctx.dt;
      const n = Math.floor(this.shedAccum);
      if (n > 0) {
        this.shedAccum -= n;
        this.spawnShed(n);
      }
      // 阶段三触发：积雪到过满之后又完全甩净。判定放在甩雪进行中——
      // 若放到分支外，停下后积雪回补一帧就把 0.0008 补过阈值，会漏触发
      if (
        this.snowMaxHit &&
        this.uSnow.value <= 0.001 &&
        !this.santaShown &&
        (this.ph.arrive || this.ph.talk || this.ph.throwGifts)
      ) {
        this.santaShown = true;
        this.launchSanta();
      }
    }
    // 只要转速超过阈值就一直把闸门往后推，恢复积雪的延迟从最后一次快转算起
    if (this.dragW > P.shedW0) this.snowGateT = this.t;
    this.pumpShed(ctx.dt);
    if (this.santaT >= 0) {
      this.pumpSanta(ctx.dt);
      this.pumpPoof(ctx.dt);
      this.pumpGiftConditions(ctx);
      if (this.magic) this.pumpMagic(ctx.dt);
      this.pumpCastSpark(ctx.dt);
    }

    // 面板读数：雪量 + 当前转速，节流到约 8 帧一次
    if (this.panelRead && (this.panelTick++ & 7) === 0) {
      this.panelRead.textContent = `雪量 ${Math.round(this.uSnow.value * 100)}% · 转速 ${this.dragW.toFixed(1)} rad/s`;
    }
    this.world.position.y = Math.sin(this.t * 0.6) * 0.02;

    if (this.introOn) this.pumpIntro(ctx.dt);

    this.star.quaternion.copy(this.camera.quaternion);
    // 让一个星尖竖直朝上，再叠一点很慢的摇摆
    this.star.rotateZ(Math.PI / 2 + Math.sin(this.t * 0.45) * 0.09);
    if (this.dialogHandle?.open) this.updateDialogAnchor();

    // 顶部粒子五角星：凝实后保持到用户点击，点击才炸开回落
    const canCond = !this.introOn && !this.thumb && !reducedMotion;
    if (canCond) {
      if (this.starBurstT >= 0) {
        this.starBurstT += ctx.dt;
        this.starCond = 1 - smooth(0, STAR_COND_BURST * 0.72, this.starBurstT);
        this.uBurstT.value = this.starBurstT;
        if (this.starBurstT >= STAR_SCATTER_DUR) {
          this.starBurstT = -1;
          this.starCondT = 0;
          this.starCond = 0;
          this.uBurstT.value = 99;
        }
      } else if (!this.starCondDone) {
        if (!this.starHoldScattered || this.starArriveBurstPending) {
          this.starCondT += ctx.dt;
          if (this.starCondForced) {
            if (this.starCondT >= STAR_COND_IN) {
              this.starCondT = STAR_COND_IN;
              this.starCondDone = true;
              this.starCond = 1;
            } else {
              this.starCond = smooth(0, STAR_COND_IN, this.starCondT);
            }
          } else {
            const full = STAR_COND_GAP + STAR_COND_IN;
            if (this.starCondT >= full) {
              this.starCondT = full;
              this.starCondDone = true;
              this.starCond = 1;
            } else {
              this.starCond = smooth(STAR_COND_GAP, full, this.starCondT);
            }
          }
          if (this.starCondDone && this.starArriveBurstPending) {
            this.starArriveBurstPending = false;
            this.animateStarBurst(false);
          }
        }
      } else {
        this.starCond = 1;
      }
    } else if (this.introOn) {
      this.starCondT = 0;
      this.starCondDone = false;
      this.starCondForced = false;
      this.starHoldScattered = false;
      this.starArriveBurstPending = false;
      this.starBurstT = -1;
      // 阶段一星核就是凝实五角星：引爆后完全走点击炸开同一条时间线（0.576s 展开离散星 + 0.9s 球状散落）
      this.starCond =
        this.introT >= T_BURST
          ? 1 - smooth(0, STAR_COND_BURST * 0.72, this.introT - T_BURST)
          : 1;
    } else {
      this.starCondT = 0;
      this.starCond = 0;
      this.starCondDone = false;
      this.starCondForced = false;
      this.starHoldScattered = false;
      this.starArriveBurstPending = false;
      this.starBurstT = -1;
      if (this.uBurstT.value !== 99) this.uBurstT.value = 99;
    }
    this.starMat.uniforms.uCondense.value = this.starCond;
    if (this.introOn) {
      if (this.introT < T_BURST) {
        // 阶段一：实心星层沿用灯珠扫光/点亮/蓄力，粒子层保持凝实态直到引爆
        this.starSolidIgnite.value = this.uIgnite.value;
        this.starSolidSweepI.value = this.uSweepI.value;
        this.starSolidSweepDir.value.copy(this.uSweepDir.value);
        this.starSolidGain.value = this.uSolid.value;
        if (this.starSolid) this.starSolid.visible = this.starSolidGain.value > 0.002;
      } else {
        // 引爆瞬间与点击炸开一致：实体星层立即去掉
        this.starSolidGain.value = 0;
        if (this.starSolid) this.starSolid.visible = false;
      }
    } else {
      const solidVis = this.starBurstT >= 0 ? 0 : smooth(0.45, 0.96, this.starCond);
      this.starSolidIgnite.value = 1;
      this.starSolidSweepI.value = 0;
      this.starSolidSweepDir.value.set(0.35, 0.94).normalize();
      this.starSolidGain.value = solidVis * 1.02;
      if (this.starSolid) this.starSolid.visible = solidVis > 0.002;
    }
    const burstT = this.introOn
      ? this.introT >= T_BURST
        ? this.introT - T_BURST
        : -1
      : this.starBurstT;
    const burstK = burstT >= 0 ? clamp01(burstT / STAR_COND_BURST) : 0;
    const scatterK = burstT >= 0 ? clamp01(burstT / STAR_SCATTER_DUR) : 0;
    const starBurst = burstT >= 0 ? Math.sin(Math.PI * burstK) : 0;
    this.starMat.uniforms.uStarBurst.value = starBurst;
    this.starMat.uniforms.uBurstProg.value = scatterK;
    this.setStarCursor(this.pointerOn && this.starHoverAt(this.pointerNdcX, this.pointerNdcY));

    const settle = 1 + Math.sin(this.t * 1.15) * 0.06 * (1 - this.starCond * 0.5);
    // 星核本来就挂着，被点亮时只微微胀一下，尺寸差留给星爆去补
    const g = smooth(T_STAR, T_STAR + 0.5, this.introT);
    const spring = 1 + 1.9 * Math.pow(g - 1, 3) + 0.9 * Math.pow(g - 1, 2);
    const grow = this.introOn ? 0.94 + 0.06 * spring : 1;
    // 蓄力期星核跟着亮度脉动一鼓一鼓放，引爆后不再叠加额外鼓胀/过冲闪光，
    // 与点击炸开保持同一套 scale 脉冲和粒子亮度
    const swell =
      this.introOn && this.introT < T_BURST
        ? 1 + 0.1 * this.chargeA * (0.5 + 0.5 * Math.sin(this.chargePhase))
        : 1;
    this.star.scale.setScalar(grow * settle * swell * (1 + 0.14 * starBurst));
    this.starMat.uniforms.uBoost.value = this.starBoost;
  }

  /** 从树冠表面随机挑点抛出 n 颗雪粒：初速 = 树面在该点的真实线速度（切向）+ 向外/向上的散布 */
  private spawnShed(n: number): void {
    const attr = this.shedLifeAttr;
    if (!attr || this.canopyPos.length === 0) return;
    this.spin.updateWorldMatrix(true, false);
    const m = this.spin.matrixWorld;
    const v = this.shedScratch;
    const pos = this.shedPos;
    const vel = this.shedVel;
    const life = attr.array as Float32Array;
    const src = this.canopyPos;
    const outer = this.canopyOuter;
    const count = outer ? outer.length : src.length / 3;
    // 树随俯仰倾斜后自转轴不再是竖直的（scene→world 倾斜→spin 自转），
    // 切向抛速必须沿真实轴 (0, cosθ, sinθ) 且带旋转方向的正负号：
    // 按竖直轴+固定正方向抛，倾斜时一半树面迎着雪粒扫下来，那半边的雪会
    // 贴着亮树冠被吞掉，另一半却干净脱离——左右密度随俯仰角翻转
    const tilt = this.world.rotation.x;
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    const w = Math.min(Math.abs(this.spinW), 9) * 0.62 * (this.spinW < 0 ? -1 : 1);
    for (let k = 0; k < n; k++) {
      const i = this.shedHead;
      if (this.shedLife[i] <= 0) this.shedLive++;
      this.shedHead = (this.shedHead + 1) % SHED_POOL;
      const idx = outer ? outer[Math.floor(rnd() * count)] : Math.floor(rnd() * count);
      const p = idx * 3;
      v.set(src[p], src[p + 1], src[p + 2]).applyMatrix4(m);
      const j = i * 3;
      pos[j] = v.x;
      pos[j + 1] = v.y;
      pos[j + 2] = v.z;
      vel[j] = w * (ct * v.z - st * v.y) + v.x * range(0.12, 0.55) + range(-0.25, 0.25);
      vel[j + 1] = w * (st * v.x) + range(0.25, 1.3);
      vel[j + 2] = w * (-ct * v.x) + v.z * range(0.12, 0.55) + range(-0.25, 0.25);
      this.shedSpan[i] = range(0.8, 1.5);
      this.shedLife[i] = this.shedSpan[i];
      life[i] = 1;
    }
    this.shedPosAttr!.needsUpdate = true;
    attr.needsUpdate = true;
  }

  private pumpShed(dt: number): void {
    if (this.shedLive === 0) return;
    const pos = this.shedPos;
    const vel = this.shedVel;
    const life = this.shedLifeAttr!.array as Float32Array;
    const damp = Math.pow(0.8, dt);
    for (let i = 0; i < SHED_POOL; i++) {
      if (this.shedLife[i] <= 0) continue;
      this.shedLife[i] -= dt;
      const j = i * 3;
      if (this.shedLife[i] <= 0) {
        life[i] = 0;
        pos[j + 1] = -999;
        this.shedLive--;
        continue;
      }
      vel[j] *= damp;
      vel[j + 1] = vel[j + 1] * damp - 3.4 * dt;
      vel[j + 2] *= damp;
      pos[j] += vel[j] * dt;
      pos[j + 1] += vel[j + 1] * dt;
      pos[j + 2] += vel[j + 2] * dt;
      life[i] = Math.min(1, this.shedLife[i] / this.shedSpan[i]);
    }
    this.shedPosAttr!.needsUpdate = true;
    this.shedLifeAttr!.needsUpdate = true;
  }

  /* ---- 阶段三：圣诞老人出场 ---- */

  previewSanta(): void {
    this.autoEntry = false;
    this.santaShown = true;
    this.launchSanta();
  }

  /** 阶段一/二关闭且三/四/五至少一项开启：数据就绪后自动依次播放整段流程 */
  private maybeEnterAuto(): void {
    if (
      !this.autoEntry
      || this.autoLaunched
      || this.santaFailed
      || !this.santaReady
      || (this.ph.throwGifts && !this.throwData && !this.throwFailed)
      || this.santaShown
      || this.santaPending
    ) return;
    this.autoLaunched = true;
    this.santaShown = true;
    this.launchSanta();
  }

  private setTheme(treePurple: boolean, snowPink: boolean): void {
    this.uTreePurple.value = treePurple ? 1 : 0;
    this.uPinkSnow.value = snowPink ? 1 : 0;
    if (snowPink) {
      this.uSnowTint.value.copy(SNOW_TINT_PINK);
      this.uSnowWarm.value.copy(SNOW_WARM_PINK);
      this.uCanopySnow.value.copy(CANOPY_SNOW_PINK);
    } else {
      this.uSnowTint.value.copy(SNOW_TINT_DEFAULT);
      this.uSnowWarm.value.copy(SNOW_WARM_DEFAULT);
      this.uCanopySnow.value.copy(CANOPY_SNOW_DEFAULT);
    }
  }

  /** 出场/对话/魔法过渡期间暂停自然积雪回补：甩净触发的圣诞老人流程全程保持无雪直到选择完成 */
  private snowRefillPaused(): boolean {
    if (this.magic) return true;
    // 自动阶段三流程开场（含资产就绪前的等待）保持无雪，直到对话选完主题由施法/后续流程接管
    if (this.autoEntry && !this.santaFailed && this.santaStage === 'idle') return true;
    return this.santaStage === 'arrive' || this.santaStage === 'talk' || this.santaStage === 'rest';
  }

  private dismissSantaDialog(): void {
    this.dialogHandle?.dispose();
    this.dialogHandle = undefined;
  }

  private dismissFarewell(): void {
    this.farewellHandle?.close();
    this.farewellHandle = undefined;
  }

  private updateDialogAnchor(): void {
    const h = this.dialogHandle;
    const g = this.santaGroup;
    if (!h?.open || !g) return;
    let lx: number;
    let ly: number;
    if (this.retreatT >= 0) {
      const rt = this.retreatT;
      const n = Math.min(SANTA_RETREAT_T.length, SANTA_RETREAT_ANCHOR.length);
      let i = n - 1;
      for (let k = 0; k < n - 1; k++) {
        if (rt < SANTA_RETREAT_T[k + 1]) {
          i = k;
          break;
        }
      }
      const a = SANTA_RETREAT_ANCHOR[i];
      let ax = a[0];
      let ay = a[1];
      if (i < n - 1 && rt > SANTA_RETREAT_T[i]) {
        const b = SANTA_RETREAT_ANCHOR[i + 1];
        // 跳上车那几帧位移大，直接切到新帽顶，避免气泡在半空滑动
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 80) {
          const u = (rt - SANTA_RETREAT_T[i]) / (SANTA_RETREAT_T[i + 1] - SANTA_RETREAT_T[i]);
          ax += (b[0] - a[0]) * u;
          ay += (b[1] - a[1]) * u;
        }
      }
      lx = ax - SANTA_AX;
      ly = SANTA_AY - ay + 18;
    } else {
      const m = this.magic;
      let ax: number;
      let ay: number;
      const onCast = !!m && m.choice !== 'keep'
        && (m.stage === 'final' || m.t - SANTA_PART1_CLIP >= 0);
      if (m && onCast) {
        // 施法层（循环播放/末帧停驻）：按与渲染同一 castT 在 SANTA_CAST_T 锚点间插值
        const d2 = m.choice === 'pink' ? MAGIC_PINK_SKY_T + MAGIC_SNOW_T : MAGIC_SNOW_T;
        let castT = SANTA_PART2_CLIP;
        if (m.stage === 'transform') {
          const mt = m.t - SANTA_PART1_CLIP;
          const loops = Math.max(1, Math.round(d2 / SANTA_PART2_CLIP));
          castT = ((mt / d2) * loops * SANTA_PART2_CLIP) % SANTA_PART2_CLIP;
        }
        const n = Math.min(SANTA_CAST_T.length, SANTA_CAST_ANCHOR.length);
        let i = n - 1;
        for (let k = 0; k < n - 1; k++) {
          if (castT < SANTA_CAST_T[k + 1]) {
            i = k;
            break;
          }
        }
        let u = 0;
        if (i < n - 1 && castT > SANTA_CAST_T[i]) {
          u = (castT - SANTA_CAST_T[i]) / (SANTA_CAST_T[i + 1] - SANTA_CAST_T[i]);
        }
        const a = SANTA_CAST_ANCHOR[i];
        const b = SANTA_CAST_ANCHOR[Math.min(n - 1, i + 1)];
        ax = a[0] + (b[0] - a[0]) * u;
        ay = a[1] + (b[1] - a[1]) * u;
      } else if (m && this.santaStage === 'talk') {
        // 选完选项后、施法层接管前（下车转身/保持原样）：显示抛礼物层首段
        const tRel = this.santaT - SANTA_THROW_START;
        const n = Math.min(SANTA_THROW_T.length, SANTA_THROW_ANCHOR.length);
        let i = n - 1;
        for (let k = 0; k < n - 1; k++) {
          if (tRel < SANTA_THROW_T[k + 1]) {
            i = k;
            break;
          }
        }
        let u = 0;
        if (i < n - 1 && tRel > SANTA_THROW_T[i]) {
          u = (tRel - SANTA_THROW_T[i]) / (SANTA_THROW_T[i + 1] - SANTA_THROW_T[i]);
        }
        const a = SANTA_THROW_ANCHOR[i];
        const b = SANTA_THROW_ANCHOR[Math.min(n - 1, i + 1)];
        ax = a[0] + (b[0] - a[0]) * u;
        ay = a[1] + (b[1] - a[1]) * u;
      } else {
        // 出场站定对话：圣诞老人固定站姿
        ax = SANTA_ARRIVE_ANCHOR[0];
        ay = SANTA_ARRIVE_ANCHOR[1];
      }
      lx = ax - SANTA_AX;
      ly = SANTA_AY - ay + 14;
    }
    g.updateWorldMatrix(true, false);
    this.camera.updateMatrixWorld();
    this.dialogAnchor.set(lx, ly, 0);
    g.localToWorld(this.dialogAnchor);
    this.dialogAnchor.project(this.camera);
    h.setAnchor(
      (this.dialogAnchor.x * 0.5 + 0.5) * window.innerWidth,
      (-this.dialogAnchor.y * 0.5 + 0.5) * window.innerHeight,
    );
  }

  private openSantaDialog(): void {
    this.dismissSantaDialog();
    this.santaT = SANTA_STOP_T;
    this.santaStage = 'talk';
    this.dialogHandle = showSantaDialog({ onChoose: (c) => this.onDialogChoose(c) });
    this.updateDialogAnchor();
  }

  /** 阶段六退场播到 0.55s 关键帧：停住并弹两句台词，点两次后关闭气泡继续播放 */
  private openRetreatDialog(): void {
    this.retreatPaused = true;
    this.yawVel = 0;
    this.spinW = 0;
    this.dragW = 0;
    this.wasDown = false;
    this.dismissSantaDialog();
    const h = showSantaDialog({ tailFrac: 0.08 });
    this.dialogHandle = h;
    this.updateDialogAnchor();
    h.setLine(SANTA_RETREAT_LINES[0], () => {
      if (!this.retreatPaused) return;
      h.setLine(SANTA_RETREAT_LINES[1], () => {
        if (this.dialogHandle === h) this.dismissSantaDialog();
        this.retreatPaused = false;
      });
    });
  }

  private onArriveStopped(): void {
    this.santaLanded = true;
    if (this.ph.talk) {
      this.openSantaDialog();
      return;
    }
    this.santaStage = this.ph.throwGifts ? 'rest' : 'stay';
  }

  private onDialogChoose(choice: SantaDialogChoice): void {
    if (this.santaStage !== 'talk' || this.magic) return;
    if (reducedMotion) {
      this.setTheme(choice === 'purple', choice === 'pink');
      if (choice !== 'keep') {
        this.uSnow.value = 1;
        this.snowMaxHit = true;
      }
      this.finishMagic();
      return;
    }
    this.setTheme(false, false);
    this.yawVel = 0;
    this.spinW = 0;
    this.dragW = 0;
    this.wasDown = false;
    // 第二段动画从第一部分（旧 0s 下车转身）起播；紫色/粉色在施法阶段切到施法层
    this.santaT = SANTA_THROW_START;
    this.castState = choice === 'keep' ? 'none' : 'cast';
    this.castFadeT = 0;
    this.magic = {
      choice,
      t: 0,
      startSnow: this.uSnow.value,
      line: 0,
      stage: 'transform',
    };
    this.dialogHandle?.setLine(MAGIC_SCRIPTS[choice].lines[0].text);
  }

  private completeMagicSnow(treePurple: boolean, snowPink: boolean): void {
    const m = this.magic;
    if (!m) return;
    this.uSnow.value = 1;
    this.snowMaxHit = true;
    this.setTheme(treePurple, snowPink);
    m.stage = 'final';
    m.t = 0;
    // 施法结束后停住等用户点击气泡：点击才交棒第三部分（阶段五关闭则点击后保持定格）
    this.dialogHandle?.setLine(treePurple ? MAGIC_FINAL_LINE_PURPLE : MAGIC_FINAL_LINE, () => {
      if (this.magic?.stage === 'final') this.finishMagic();
    });
  }

  private pumpMagic(dt: number): void {
    const m = this.magic;
    if (!m) return;
    m.t += dt;
    const script = MAGIC_SCRIPTS[m.choice];
    if (m.choice === 'keep') {
      if (m.t >= script.hold) this.finishMagic();
      return;
    }
    if (m.stage === 'transform') {
      // 第一部分（下车转身 1s）期间不开始施法：积雪/台词时钟从第一部分播完后计时
      const mt = m.t - SANTA_PART1_CLIP;
      if (m.choice === 'purple') {
        // 白雪 5s 覆盖满树；满雪瞬间在雪下把针叶换紫，用户之后甩掉积雪即见紫色
        const p = clamp01(mt / MAGIC_SNOW_T);
        this.uSnow.value = m.startSnow + (1 - m.startSnow) * p;
        if (p >= 1) {
          this.completeMagicSnow(true, false);
          return;
        }
      } else {
        // 粉色：先 1.5s 天空/飘雪渐粉，再用 5s 粉雪覆盖，树上已有白雪同步渐粉
        const skyP = clamp01(mt / MAGIC_PINK_SKY_T);
        this.uSnowTint.value.copy(SNOW_TINT_DEFAULT).lerp(SNOW_TINT_PINK, skyP);
        this.uSnowWarm.value.copy(SNOW_WARM_DEFAULT).lerp(SNOW_WARM_PINK, skyP);
        if (mt > MAGIC_PINK_SKY_T) {
          const p = clamp01((mt - MAGIC_PINK_SKY_T) / MAGIC_SNOW_T);
          this.uSnow.value = m.startSnow + (1 - m.startSnow) * p;
          this.uCanopySnow.value.copy(CANOPY_SNOW_DEFAULT).lerp(CANOPY_SNOW_PINK, p);
          this.uPinkSnow.value = p;
          if (p >= 1) {
            this.completeMagicSnow(false, true);
            return;
          }
        }
      }
      let li = 0;
      for (let i = 0; i < script.lines.length; i++) {
        if (mt >= script.lines[i].at) li = i;
      }
      if (li !== m.line) {
        m.line = li;
        this.dialogHandle?.setLine(script.lines[li].text);
      }
    }
    // final 阶段：施法末帧停驻，等点击气泡回调 finishMagic，不再自动结束
  }

  private finishMagic(): void {
    const m = this.magic;
    this.magic = null;
    this.dismissSantaDialog();
    if (this.santaStage !== 'talk') return;
    if (reducedMotion) {
      if (this.ph.throwGifts) {
        this.santaT = SANTA_THROW_START + Math.max(SANTA_THROW_CLIP, SANTA_GIFT_END_T) + 0.1;
        this.santaStage = 'throw';
      } else {
        this.santaStage = 'stay';
      }
      return;
    }
    const castFlow = !!m && m.choice !== 'keep';
    if (this.ph.throwGifts) {
      if (castFlow) {
        // 第三部分从 2-3 首帧（旧时间轴 1.10s）开始；施法层在 SANTA_XFADE 内交叉淡出
        this.castState = 'fade';
        this.castFadeT = 0;
        this.santaT = SANTA_THROW_START + SANTA_PART3_START_T;
        this.santaStage = 'throw';
      } else {
        // 保持原样：保留施法阶段已播到的进度，从当前位置无缝续播
        this.santaStage = 'throw';
      }
    } else if (castFlow) {
      // 阶段五关闭：第一+第二部分演完，停在施法末帧
      this.castState = 'stay';
      this.santaStage = 'stay';
    } else {
      // 阶段五关闭（保持原样）：停在 1.25s 处，作为阶段四的延伸姿势
      this.santaT = Math.max(this.santaT, SANTA_THROW_START + SANTA_THROW_CAST_HOLD_T);
      this.santaStage = 'stay';
    }
  }

  /** 构造时后台拉取并解析帧数据，就绪后若已有挂起的触发就立刻开演 */
  private loadSanta(): void {
    fetch(santaPointsUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((buf) => {
        this.santaData = parseSantaBin(buf);
        this.santaReady = true;
        if (this.santaPending) {
          this.santaPending = false;
          this.launchSanta();
        }
        this.maybeEnterAuto();
      })
      .catch((err) => {
        console.warn('santa-points.bin 加载失败，圣诞老人出场不可用', err);
        this.santaFailed = true;
        this.santaPending = false;
      });
    // 抛礼物衔接段独立加载：失败只少一段衔接动画，出场照常
    fetch(santaThrowPointsUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((buf) => {
        this.throwData = parseSantaBin(buf);
        if (this.santaGroup && !this.throwPts) this.buildThrowStage(this.throwData);
        this.maybeEnterAuto();
      })
      .catch((err) => {
        console.warn('santa-throw-points.bin 加载失败，抛礼物衔接段不可用', err);
        this.throwFailed = true;
        this.maybeEnterAuto();
      });
    // 施法段（2-2 综合视频）独立加载：失败则施法期间停在第一部分末帧，流程照常
    fetch(santaCastPointsUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((buf) => {
        this.castData = parseSantaBin(buf);
        if (this.santaGroup && !this.castPts) this.buildCastStage(this.castData);
      })
      .catch((err) => {
        console.warn('santa-cast-points.bin 加载失败，施法动画不可用', err);
      });
    // 退场段（撤退/圣诞老人退场/1）独立加载：失败则抛礼物末帧后不再退场，流程照常
    fetch(santaRetreatPointsUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((buf) => {
        this.retreatData = parseSantaBin(buf);
        if (this.santaGroup && !this.retreatPts) this.buildRetreatStage(this.retreatData);
      })
      .catch((err) => {
        console.warn('santa-retreat-points.bin 加载失败，退场动画不可用', err);
      });
    // 驯鹿转身段独立加载：失败则退场末帧保留原样（旧驯鹿不裁），只是不转身
    fetch(santaTurnPointsUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((buf) => {
        this.turnData = parseSantaBin(buf);
        if (this.santaGroup && !this.turnPts) this.buildTurnStage(this.turnData);
      })
      .catch((err) => {
        console.warn('santa-reindeer-turn-points.bin 加载失败，驯鹿转身动画不可用', err);
      });
    // 起飞撤离段独立加载：失败则转身末帧照常停驻，不起飞
    fetch(santaTakeoffPointsUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((buf) => {
        this.takeoffData = parseSantaBin(buf);
        if (this.santaGroup && !this.takeoffPts) this.buildTakeoffStage(this.takeoffData);
      })
      .catch((err) => {
        console.warn('santa-takeoff-points.bin 加载失败，起飞撤离动画不可用', err);
      });
    // 返场追加动画段独立加载：失败则气泡淡出后保持原返场站定层
    fetch(santaGamePointsUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((buf) => {
        this.gameData = parseSantaBin(buf);
        if (this.santaGroup && !this.gamePts) this.buildGameStage(this.gameData);
      })
      .catch((err) => {
        console.warn('santa-game-points.bin 加载失败，返场追加动画不可用', err);
      });
  }

  /** 圣诞老人粒子材质（出场层/抛礼物层/礼物层各一份，uGlow 独立控制淡入淡出） */
  private newSantaMat(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      vertexShader: SANTA_V,
      fragmentShader: SANTA_F,
      uniforms: {
        uProj: this.uProj,
        uScale: { value: 1 },
        uSize: { value: 1 },
        uGlow: { value: 0 },
        uSnowCap: { value: 0 },
        uCover: { value: 1 },
        uSnowTint: this.uSnowTint,
      },
      transparent: true,
      depthWrite: false,
      // 预乘加色（ONE/ONE）：剖面 alpha 只乘一次，乘积 tent 的单位分解才成立
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
    });
  }

  private buildSantaStage(data: SantaFrameData[]): void {
    const mat = this.newSantaMat();
    const g = new THREE.Group();
    const pts: THREE.Points[] = [];
    for (const f of data) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(f.pos, 3));
      geo.setAttribute('aColor', new THREE.BufferAttribute(f.col, 3));
      geo.setAttribute('aSize', new THREE.BufferAttribute(f.siz, 1));
      const p = new THREE.Points(geo, mat);
      p.frustumCulled = false;
      p.visible = false;
      pts.push(p);
      g.add(p);
      this.owned.push(geo);
    }
    this.owned.push(mat);
    g.visible = false;
    this.scene.add(g);
    this.santaGroup = g;
    this.santaMat = mat;
    this.santaPts = pts;

    // 触地扬起的雪雾
    const pgeo = new THREE.BufferGeometry();
    pgeo.setAttribute('position', new THREE.BufferAttribute(this.poofPos, 3));
    this.poofA = new THREE.BufferAttribute(new Float32Array(POOF_POOL), 1);
    pgeo.setAttribute('aA', this.poofA);
    const psize = new Float32Array(POOF_POOL);
    for (let i = 0; i < POOF_POOL; i++) psize[i] = range(0.09, 0.2);
    pgeo.setAttribute('aSize', new THREE.Float32BufferAttribute(psize, 1));
    pgeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 40);
    this.poofMat = new THREE.ShaderMaterial({
      vertexShader: POOF_V,
      fragmentShader: POOF_F,
      uniforms: { uProj: this.uProj, uSnowTint: this.uSnowTint },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const poof = new THREE.Points(pgeo, this.poofMat);
    poof.frustumCulled = false;
    this.scene.add(poof);
    this.owned.push(pgeo, this.poofMat);
    this.poofGeo = pgeo;

    // 施法期五彩粒子：从左下角圣诞老人手部向左上方蔓延
    const sgeo = new THREE.BufferGeometry();
    sgeo.setAttribute('position', new THREE.BufferAttribute(this.castSparkPos, 3));
    this.castSparkA = new THREE.BufferAttribute(new Float32Array(CAST_SPARK_POOL), 1);
    sgeo.setAttribute('aA', this.castSparkA);
    this.castSparkHue = new THREE.BufferAttribute(new Float32Array(CAST_SPARK_POOL), 1);
    sgeo.setAttribute('aHue', this.castSparkHue);
    const ssize = new Float32Array(CAST_SPARK_POOL);
    for (let i = 0; i < CAST_SPARK_POOL; i++) {
      ssize[i] = i % 5 === 0 ? range(0.1, 0.17) : range(0.035, 0.095);
    }
    sgeo.setAttribute('aSize', new THREE.Float32BufferAttribute(ssize, 1));
    sgeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 40);
    this.castSparkMat = new THREE.ShaderMaterial({
      vertexShader: CAST_SPARK_V,
      fragmentShader: CAST_SPARK_F,
      uniforms: { uProj: this.uProj },
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
    });
    const sparks = new THREE.Points(sgeo, this.castSparkMat);
    sparks.frustumCulled = false;
    this.scene.add(sparks);
    this.owned.push(sgeo, this.castSparkMat);
    this.castSparkGeo = sgeo;

    // 落地后脚下的暖金光池
    const poolGeo = new THREE.PlaneGeometry(4.6, 3.2);
    this.santaPoolMat = new THREE.ShaderMaterial({
      vertexShader: PLANE_V,
      fragmentShader: SANTA_POOL_F,
      uniforms: { uI: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const pool = new THREE.Mesh(poolGeo, this.santaPoolMat);
    pool.rotation.x = -Math.PI / 2;
    this.scene.add(pool);
    this.owned.push(poolGeo, this.santaPoolMat);
    this.santaPool = pool;
  }

  /** 施法段（2-2，8 帧）粒子层：进同一 santaGroup（同锚点/同缩放），独立材质做施法期淡入与交棒淡出 */
  private buildCastStage(data: SantaFrameData[]): void {
    const g = this.santaGroup!;
    const k = g.scale.x;
    const mat = this.newSantaMat();
    mat.uniforms.uScale.value = k;
    this.owned.push(mat);
    const pts: THREE.Points[] = [];
    for (const f of data) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(f.pos, 3));
      geo.setAttribute('aColor', new THREE.BufferAttribute(f.col, 3));
      geo.setAttribute('aSize', new THREE.BufferAttribute(f.siz, 1));
      const p = new THREE.Points(geo, mat);
      p.frustumCulled = false;
      p.visible = false;
      pts.push(p);
      g.add(p);
      this.owned.push(geo);
    }
    this.castPts = pts;
    this.castMat = mat;
  }

  /** 退场段（18 帧）粒子层：进同一 santaGroup（同锚点/同缩放），独立材质与抛礼层交叉淡化 */
  private buildRetreatStage(data: SantaFrameData[]): void {
    const g = this.santaGroup!;
    const k = g.scale.x;
    const mat = this.newSantaMat();
    mat.uniforms.uScale.value = k;
    this.owned.push(mat);
    const pts: THREE.Points[] = [];
    for (const f of data) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(f.pos, 3));
      geo.setAttribute('aColor', new THREE.BufferAttribute(f.col, 3));
      geo.setAttribute('aSize', new THREE.BufferAttribute(f.siz, 1));
      const p = new THREE.Points(geo, mat);
      p.frustumCulled = false;
      p.visible = false;
      pts.push(p);
      g.add(p);
      this.owned.push(geo);
    }
    this.retreatPts = pts;
    this.retreatMat = mat;
    if (this.turnData) this.applyTurnCut();
  }

  /** 驯鹿转身段（10 帧）粒子层：进同一 santaGroup（同锚点/同缩放），末帧停稳后接管驯鹿 */
  private buildTurnStage(data: SantaFrameData[]): void {
    const g = this.santaGroup!;
    const k = g.scale.x;
    const mat = this.newSantaMat();
    mat.uniforms.uScale.value = k;
    this.owned.push(mat);
    const pts: THREE.Points[] = [];
    for (const f of data) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(f.pos, 3));
      geo.setAttribute('aColor', new THREE.BufferAttribute(f.col, 3));
      geo.setAttribute('aSize', new THREE.BufferAttribute(f.siz, 1));
      const p = new THREE.Points(geo, mat);
      p.frustumCulled = false;
      p.visible = false;
      pts.push(p);
      g.add(p);
      this.owned.push(geo);
    }
    this.turnPts = pts;
    this.turnMat = mat;
    this.applyTurnCut();
  }

  /** 起飞撤离段（42 帧整帧）粒子层：挂独立子组便于末帧后平移续飞，同 santaGroup 锚点/缩放 */
  private buildTakeoffStage(data: SantaFrameData[]): void {
    const g = this.santaGroup!;
    const k = g.scale.x;
    const tg = new THREE.Group();
    g.add(tg);
    this.takeoffGroup = tg;
    const mat = this.newSantaMat();
    mat.uniforms.uScale.value = k;
    this.owned.push(mat);
    const pts: THREE.Points[] = [];
    for (const f of data) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(f.pos, 3));
      geo.setAttribute('aColor', new THREE.BufferAttribute(f.col, 3));
      geo.setAttribute('aSize', new THREE.BufferAttribute(f.siz, 1));
      const p = new THREE.Points(geo, mat);
      p.frustumCulled = false;
      p.visible = false;
      pts.push(p);
      tg.add(p);
      this.owned.push(geo);
    }
    this.takeoffPts = pts;
    this.takeoffMat = mat;
  }

  /** 返场追加动画段（45 帧去袋整帧）：进同一 santaGroup（同锚点/同缩放），独立材质做呼吸与收尾停驻 */
  private buildGameStage(data: SantaFrameData[]): void {
    const g = this.santaGroup!;
    const k = g.scale.x;
    const mat = this.newSantaMat();
    mat.uniforms.uScale.value = k;
    this.owned.push(mat);
    const pts: THREE.Points[] = [];
    for (const f of data) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(f.pos, 3));
      geo.setAttribute('aColor', new THREE.BufferAttribute(f.col, 3));
      geo.setAttribute('aSize', new THREE.BufferAttribute(f.siz, 1));
      const p = new THREE.Points(geo, mat);
      p.frustumCulled = false;
      p.visible = false;
      pts.push(p);
      g.add(p);
      this.owned.push(geo);
    }
    this.gamePts = pts;
    this.gameMat = mat;
  }

  /** 转身层就绪后，把退场末帧点集里的旧驯鹿与旧缰绳滤掉（bin 不改，只在内存里过滤），只留静止的圣诞老人与雪橇 */
  private applyTurnCut(): void {
    if (!this.retreatData || !this.retreatPts) return;
    const idx = this.retreatData.length - 1;
    const src = this.retreatData[idx];
    const p = this.retreatPts[idx];
    if (!src || !p) return;
    const n = src.siz.length;
    const keep: number[] = [];
    for (let i = 0; i < n; i++) {
      const sx = src.pos[i * 3] + SANTA_AX;
      const sy = SANTA_AY - src.pos[i * 3 + 1];
      if (!hideOldRig(sx, sy)) keep.push(i);
    }
    const pos = new Float32Array(keep.length * 3);
    const col = new Float32Array(keep.length * 3);
    const siz = new Float32Array(keep.length);
    for (let j = 0; j < keep.length; j++) {
      const i = keep[j];
      pos[j * 3] = src.pos[i * 3];
      pos[j * 3 + 1] = src.pos[i * 3 + 1];
      pos[j * 3 + 2] = src.pos[i * 3 + 2];
      col[j * 3] = src.col[i * 3];
      col[j * 3 + 1] = src.col[i * 3 + 1];
      col[j * 3 + 2] = src.col[i * 3 + 2];
      siz[j] = src.siz[i];
    }
    const geo = p.geometry;
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(siz, 1));
  }

  /** 抛礼物衔接段的粒子层：51 帧进 santaGroup（同锚点/同缩放），礼盒点组挂独立材质 */
  private buildThrowStage(data: SantaFrameData[]): void {
    const g = this.santaGroup!;
    const k = g.scale.x;
    const mat = this.newSantaMat();
    mat.uniforms.uScale.value = k;
    this.owned.push(mat);
    const pts: THREE.Points[] = [];
    for (const f of data) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(f.pos, 3));
      geo.setAttribute('aColor', new THREE.BufferAttribute(f.col, 3));
      geo.setAttribute('aSize', new THREE.BufferAttribute(f.siz, 1));
      const p = new THREE.Points(geo, mat);
      p.frustumCulled = false;
      p.visible = false;
      pts.push(p);
      g.add(p);
      this.owned.push(geo);
    }
    this.throwPts = pts;
    this.throwMat = mat;
    // 礼盒画风帧：只建共享几何体（不直接建 Points），供所有复用该画风的实例切换
    const byId = new Map<number, Array<{
      frame: number;
      id: number;
      cx: number;
      cy: number;
      geo: THREE.BufferGeometry;
    }>>();
    data.forEach((f, idx) => {
      if (!f.gifts) return;
      for (const grp of f.gifts) {
        if (grp.id <= 0) continue;
        if (THROW_GIFT_BAD_FRAMES[grp.id]?.has(idx)) continue;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(grp.pos, 3));
        geo.setAttribute('aColor', new THREE.BufferAttribute(grp.col, 3));
        geo.setAttribute('aSize', new THREE.BufferAttribute(grp.siz, 1));
        let minY = Infinity;
        let maxY = -Infinity;
        for (let i = 1; i < grp.pos.length; i += 3) {
          const y = grp.pos[i];
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
        const snowH = Math.max(1e-3, maxY - minY);
        const snow = new Float32Array(grp.pos.length / 3);
        for (let i = 0, j = 0; i < grp.pos.length; i += 3, j++) {
          const x = grp.pos[i];
          const y = grp.pos[i + 1];
          const v = (y - minY) / snowH;
          const lump =
            0.5 +
            0.2 * Math.sin(x * 0.33 + y * 0.27 + grp.id * 1.3) +
            0.18 * Math.sin(x * 0.19 - y * 0.41 + grp.id * 2.1) +
            0.12 * Math.sin(x * 0.63 + y * 0.49 + grp.id * 3.7);
          snow[j] = clamp01(v * 0.72 + lump * 0.28);
        }
        geo.setAttribute('aSnow', new THREE.BufferAttribute(snow, 1));
        this.owned.push(geo);
        const entry = { frame: idx, id: grp.id, cx: grp.cx, cy: grp.cy, geo };
        const arr = byId.get(grp.id);
        if (arr) arr.push(entry);
        else byId.set(grp.id, [entry]);
      }
    });
    for (const arr of byId.values()) arr.sort((a, b) => a.frame - b.frame);
    this.throwGiftArts = byId;
    // 每个礼盒实例一份材质（独立背面淡出）+ 一个 Points（切几何体换画风帧）
    const gifts: ThrowGiftInst[] = [];
    for (const def of THROW_GIFT_DEFS) {
      const arts = byId.get(def.art);
      if (!arts || !arts.length) continue;
      const gmat = this.newSantaMat();
      gmat.uniforms.uScale.value = k;
      this.owned.push(gmat);
      const p = new THREE.Points(arts[0].geo, gmat);
      p.frustumCulled = false;
      p.visible = false;
      // 所有礼盒都排在光束特效（renderOrder=4）之后绘制，礼盒本体永远压住特效
      p.renderOrder = 6;
      // 每个礼盒挂一个以视觉中心为原点的 pivot：摇晃/掉落/打开都绕中心变换
      const pivot = new THREE.Group();
      pivot.add(p);
      g.add(pivot);
      let fx: ThrowGiftInst['fx'];
      if (this.interactiveKeys.has(def.key)) {
        // 互动礼盒：预乘 alpha 混合 + 关闭深度测试 + 最高渲染序，盖在亮白雪树前不透底、更醒目
        gmat.uniforms.uSize.value = 1.3;
        gmat.uniforms.uCover.value = 3.2;
        gmat.blending = THREE.CustomBlending;
        gmat.blendSrc = THREE.OneFactor;
        gmat.blendDst = THREE.OneMinusSrcAlphaFactor;
        gmat.depthTest = false;
        p.renderOrder = 7;
        const group = new THREE.Group();
        group.visible = false;
        const beamGeo = new THREE.PlaneGeometry(RAYS_RADIUS * 2, RAYS_RADIUS * 2);
        const beamMat = new THREE.ShaderMaterial({
          vertexShader: RAYS_BEAM_V,
          fragmentShader: RAYS_BEAM_F,
          uniforms: {
            uTime: this.uTime,
            uGlow: { value: 0 },
            uSeed: { value: def.key * 0.61 },
            uSnowCutY: { value: 1.2 },
          },
          transparent: true,
          depthWrite: false,
          depthTest: false,
          side: THREE.DoubleSide,
          blending: THREE.CustomBlending,
          blendSrc: THREE.OneFactor,
          blendDst: THREE.OneMinusSrcAlphaFactor,
        });
        const beam = new THREE.Mesh(beamGeo, beamMat);
        beam.frustumCulled = false;
        beam.renderOrder = 4;
        group.add(beam);
        g.add(group);
        this.owned.push(beamGeo, beamMat);
        fx = { group, beamMat };
      } else {
        // 普通礼盒：从纯加色改为半透明 alpha-over，比背景亮雪上更清晰，但仍保留一点透光感
        gmat.uniforms.uCover.value = 1.2;
        gmat.blending = THREE.CustomBlending;
        gmat.blendSrc = THREE.OneFactor;
        gmat.blendDst = THREE.OneMinusSrcAlphaFactor;
        gmat.depthTest = false;
      }
      gifts.push({
        def,
        pts: p,
        pivot,
        mat: gmat,
        fx,
        hover: 0,
        baseGlow: 0,
        shown: false,
        hoverDist: Infinity,
        ndcX: 0,
        ndcY: 0,
        ndcR: 0,
        hitOk: false,
        phase: 'idle',
        home: new THREE.Vector3(),
        fallFrom: new THREE.Vector3(),
        fallGround: 0,
        fallDur: 0.7,
        fallDriftX: 0,
        fallDriftZ: 0,
        fallSpin: 0,
        animT: 0,
        shakeAge: 99,
        shakeLevel: 0,
        rewardItem: 'placeholder',
        rewardDesc: '',
        rewardShown: false,
      });
    }
    this.throwGifts = gifts;
  }

  /** 指针坐标下若命中画布区域则返回可挂光标的元素（面板/控件/浮层返回 null） */
  private canvasHitAt(cx: number, cy: number): HTMLElement | null {
    const el = document.elementFromPoint(cx, cy);
    if (!el) return null;
    if (el.tagName === 'CANVAS') return el as HTMLElement;
    // 全屏舞台里无 pointer-events 的 canvas 直接铺在 body 上，命中到的是覆盖其上的
    // .detail 容器本身；面板/按钮/标题等命中的是各自具体元素，据此区分
    if (el.classList.contains('detail')) return el as HTMLElement;
    return null;
  }

  /** 互动礼盒或凝实星冠悬停时把当前画布光标切成手型；两边都离开才恢复 */
  private setGiftCursor(on: boolean): void {
    this.giftCursorOn = on;
    this.syncCursor();
  }

  private setStarCursor(on: boolean): void {
    this.starCursorOn = on;
    this.syncCursor();
  }

  private syncCursor(): void {
    const on = this.giftCursorOn || this.starCursorOn;
    if (this.cursorOn === on) return;
    this.cursorOn = on;
    if (on) {
      const cx = (this.pointerNdcX * 0.5 + 0.5) * window.innerWidth;
      const cy = (-this.pointerNdcY * 0.5 + 0.5) * window.innerHeight;
      const el = this.canvasHitAt(cx, cy);
      if (el) {
        this.cursorEl = el;
        this.cursorEl.style.cursor = 'pointer';
      }
    } else {
      if (this.cursorEl) this.cursorEl.style.cursor = '';
      this.cursorEl = null;
    }
  }

  private dismissGiftReward(): void {
    this.rewardQueue.length = 0;
    this.rewardHandle?.dispose();
    this.rewardHandle = undefined;
  }

  /** 同一时间只保留一张奖励弹窗：当前弹窗关闭后从队列弹出下一张 */
  private pumpRewardQueue(): void {
    if (this.rewardHandle?.open) return;
    const next = this.rewardQueue.shift();
    if (!next) return;
    this.rewardHandle = showGiftReward(next.itemId, next.desc ? { desc: next.desc } : undefined);
    this.styleArtReward();
  }

  /** 艺术字道具弹窗：共享弹窗按 112px 小图标展示图片，这里把图片框放大成方形主视觉 */
  private styleArtReward(): void {
    const img = document.querySelector<HTMLImageElement>('div[role="dialog"][aria-modal="true"] img');
    const box = img?.parentElement;
    if (!img || !box) return;
    box.style.width = '100%';
    box.style.maxWidth = '264px';
    box.style.height = 'auto';
    box.style.aspectRatio = '1';
    box.style.borderRadius = '20px';
    img.style.objectFit = 'cover';
    img.style.objectPosition = 'center';
  }

  /**
   * 礼盒获得并打开的公共入口：任何互动方式（点击/拖拽/碰撞……）只要拿到礼盒实例，
   * 调这里就会播放掉落/打开动画并展示对应道具弹窗。
   * 默认从树上掉落到地面打开（drop:false 可原地打开）。
   */
  openGift(inst: ThrowGiftInst, itemId = 'placeholder', opts: { drop?: boolean; desc?: string } = {}): void {
    if (!this.santaGroup || inst.phase !== 'idle' || !inst.shown) return;
    const g = this.santaGroup;
    const k = g.scale.x;
    const drop = opts.drop !== false;
    inst.phase = drop ? 'falling' : 'opening';
    inst.animT = 0;
    inst.shakeAge = 99;
    inst.shakeLevel = 0;
    inst.rewardItem = itemId;
    inst.rewardDesc = opts.desc ?? '';
    inst.rewardShown = false;
    inst.fallFrom.copy(inst.home);
    if (drop) {
      inst.fallGround = (BASE_Y + 0.12 - g.position.y) / k;
      const wy = g.position.y + inst.home.y * k;
      const wx = g.position.x + inst.home.x * k;
      const h = Math.max(0.2, wy - (BASE_Y + 0.12));
      inst.fallDur = Math.min(1.05, Math.max(0.5, Math.sqrt((2 * h) / 9.5)));
      const dir = Math.abs(wx) > 0.15 ? Math.sign(wx) : inst.def.key % 2 ? 1 : -1;
      inst.fallDriftX = (dir * (0.28 + (inst.def.key % 5) * 0.06)) / k;
      inst.fallDriftZ = (0.35 + ((inst.def.key * 3) % 4) * 0.08) / k;
      inst.fallSpin = (inst.def.key % 2 ? 1 : -1) * (4.2 + (inst.def.key % 3) * 0.8);
      inst.pivot.position.copy(inst.home);
    } else {
      inst.fallGround = inst.home.y;
      inst.fallDur = 0.001;
      inst.fallDriftX = 0;
      inst.fallDriftZ = 0;
      inst.fallSpin = 0;
    }
    this.setGiftCursor(false);
  }

  /** 掉落 → 落地打开 → 弹道具窗口的动画推进（由 pumpSanta 驱动） */
  private pumpOpeningGift(inst: ThrowGiftInst, dt: number): void {
    const g = this.santaGroup;
    if (!g) return;
    const pivot = inst.pivot;
    const fx = inst.fx;
    inst.animT += dt;
    if (inst.phase === 'falling') {
      const u = Math.min(1, inst.animT / Math.max(0.001, inst.fallDur));
      const e = u * u;
      const x = inst.fallFrom.x + inst.fallDriftX * u;
      const y = inst.fallFrom.y + (inst.fallGround - inst.fallFrom.y) * e;
      const z = inst.fallFrom.z + inst.fallDriftZ * u;
      pivot.position.set(x, y, z);
      pivot.rotation.set(0.35 * u, 0.2 * u, inst.fallSpin * u * 1.6);
      pivot.scale.setScalar(1);
      inst.pts.visible = true;
      inst.mat.uniforms.uGlow.value = 1.15;
      if (fx) {
        fx.group.position.set(x, y, z);
        fx.group.quaternion.copy(this.camera.quaternion);
        fx.group.visible = true;
        fx.group.scale.setScalar(1.15);
        fx.beamMat.uniforms.uGlow.value = 1.4;
      }
      if (u >= 1) {
        inst.phase = 'opening';
        inst.animT = 0;
      }
      return;
    }
    if (inst.phase === 'opening') {
      const o = inst.animT;
      const u = Math.min(1, o / GIFT_OPEN_S);
      const gx = inst.fallFrom.x + inst.fallDriftX;
      const gy = inst.fallGround;
      const gz = inst.fallFrom.z + inst.fallDriftZ;
      const bounce = Math.sin(Math.min(1, u * 2.2) * Math.PI) * 0.1 * (1 - u);
      pivot.position.set(gx, gy + bounce, gz);
      pivot.rotation.set(0, 0, Math.sin(o * 22) * 0.16 * (1 - u));
      const pop = Math.sin(Math.min(1, u * 1.6) * Math.PI);
      pivot.scale.set(1 + 0.45 * pop, 1 + 0.75 * pop, 1);
      const flare = o < 0.12 ? o / 0.12 : Math.max(0, 1 - (o - 0.12) / 0.62);
      const fadeOut = 1 - smooth(0.5, GIFT_OPEN_S, o);
      inst.pts.visible = fadeOut > 0.002;
      inst.mat.uniforms.uGlow.value = fadeOut * (1.35 + 1.1 * flare);
      if (fx) {
        fx.group.position.set(gx, gy + 0.15, gz);
        fx.group.quaternion.copy(this.camera.quaternion);
        fx.group.visible = fadeOut > 0.002;
        fx.group.scale.setScalar(1.1 + 1.8 * Math.min(1, o / 0.5));
        fx.beamMat.uniforms.uGlow.value = fadeOut * (1.2 + 2.8 * flare);
      }
      if (!inst.rewardShown && o >= 0.34) {
        inst.rewardShown = true;
        this.rewardQueue.push({ itemId: inst.rewardItem, desc: inst.rewardDesc });
      }
      if (u >= 1) {
        inst.phase = 'gone';
        inst.pts.visible = false;
        inst.mat.uniforms.uGlow.value = 0;
        if (fx) {
          fx.group.visible = false;
          fx.beamMat.uniforms.uGlow.value = 0;
        }
        pivot.position.set(0, 0, 0);
        pivot.rotation.set(0, 0, 0);
        pivot.scale.setScalar(1);
      }
    }
  }

  private starHoverAt(ndcX: number, ndcY: number): boolean {
    if (!this.starCondDone || this.starBurstT >= 0) return false;
    const dx = (ndcX - this.starNdc.x) * this.camera.aspect;
    const dy = ndcY - this.starNdc.y;
    return Math.hypot(dx, dy) <= this.starNdcR;
  }

  /** 圣诞老人开始出场的第一帧：按当前星冠状态决定立即/待聚合后炸开或保持离散，直到抛礼盒前封存自动聚合 */
  private beginSantaArrivalStar(): void {
    this.starThrowTriggered = false;
    this.starHoldScattered = false;
    this.starArriveBurstPending = false;
    if (this.thumb || reducedMotion || this.introOn) {
      this.starCondForced = false;
      return;
    }
    this.starHoldScattered = true;
    if (this.starBurstT >= 0) {
      // 用户点击后的炸开飞散还没播完：让当前动画自然播完，之后保持离散
      return;
    }
    if (this.starCondDone) {
      // 已聚合：出场瞬间自动炸开（不放星内隐藏礼盒，那是抛礼盒后点击才触发）
      this.animateStarBurst(false);
      return;
    }
    const condensing = this.starCondForced
      ? this.starCondT > 0
      : this.starCondT > STAR_COND_GAP;
    if (condensing) {
      // 聚合动画进行中：保留当前进度按原速播完，完成瞬间由 pump 触发自动炸开
      this.starArriveBurstPending = true;
      return;
    }
    // 离散态（含 30s 等待期）：清零计时，保持不动直到抛礼盒
    this.starCondForced = false;
    this.starCondT = 0;
    this.starCond = 0;
    this.starCondDone = false;
    this.uBurstT.value = 99;
    this.starSolidGain.value = 0;
    if (this.starSolid) this.starSolid.visible = false;
  }

  /** 圣诞老人开始抛礼盒：星冠强制再凝实一次（从离散态收拢，完成后等待点击） */
  private triggerThrowStar(): void {
    this.starThrowTriggered = true;
    this.starHoldScattered = false;
    this.starArriveBurstPending = false;
    if (this.thumb || reducedMotion || this.introOn) return;
    this.starBurstT = -1;
    this.starCondDone = false;
    this.starCondT = 0;
    this.starCond = 0;
    this.starCondForced = true;
    this.uBurstT.value = 99;
    this.starSolidGain.value = 0;
    if (this.starSolid) this.starSolid.visible = false;
    this.setStarCursor(false);
  }

  /** 星冠炸开时把藏在里面的最后一只互动礼盒从星心放出，走公共掉落/打开流程 */
  private releaseStarGift(): void {
    if (!this.starThrowTriggered || !this.santaGroup || !this.throwGifts || !this.starGiftKey) return;
    const inst = this.throwGifts.find((g) => g.def.key === this.starGiftKey);
    if (!inst || inst.phase !== 'idle') return;
    const arts = this.throwGiftArts?.get(inst.def.art);
    const q = arts?.[0];
    if (q) {
      inst.pts.geometry = q.geo;
      inst.pts.position.set(-q.cx, -q.cy, 0);
    }
    const g = this.santaGroup;
    const k = g.scale.x;
    this.star.getWorldPosition(this.starGiftPos);
    inst.home.set(
      (this.starGiftPos.x - g.position.x) / k,
      (this.starGiftPos.y - g.position.y) / k,
      (this.starGiftPos.z - g.position.z) / k,
    );
    inst.pts.visible = true;
    inst.shown = true;
    this.openGift(inst, this.artOf(inst), { desc: GIFT_REWARD_DESC.star });
  }

  /** 星冠炸开（用户点击或圣诞老人出场自动触发）：散开后重新开始下一轮聚合 */
  private animateStarBurst(releaseGift: boolean): void {
    this.starBurstT = 0;
    this.starCondDone = false;
    this.starCondT = 0;
    this.starCondForced = false;
    this.starSolidGain.value = 0;
    if (this.starSolid) this.starSolid.visible = false;
    this.setStarCursor(false);
    if (releaseGift) this.releaseStarGift();
  }

  private burstStar(): void {
    if (!this.starCondDone || this.starBurstT >= 0) return;
    this.animateStarBurst(true);
  }

  private onGiftPointerDown = (e: PointerEvent): void => {
    if (!this.isActive || e.button !== 0) {
      this.press = undefined;
      return;
    }
    if (this.canvasHitAt(e.clientX, e.clientY) === null) {
      this.press = undefined;
      return;
    }
    this.press = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() };
  };

  private onGiftPointerUp = (e: PointerEvent): void => {
    const pr = this.press;
    if (!pr || pr.id !== e.pointerId) return;
    this.press = undefined;
    if (!this.isActive) return;
    if (performance.now() - pr.t > GIFT_CLICK_MAX_MS) return;
    if (Math.hypot(e.clientX - pr.x, e.clientY - pr.y) > GIFT_CLICK_MAX_DIST) return;
    if (this.canvasHitAt(e.clientX, e.clientY) === null) return;
    const ndcX = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
    const ndcY = -((e.clientY / Math.max(1, window.innerHeight)) * 2 - 1);
    if (this.starHoverAt(ndcX, ndcY)) {
      this.burstStar();
      return;
    }
    if (!this.santaLanded) return;
    this.tryClickGift(ndcX, ndcY);
  };

  private onGiftPointerCancel = (e: PointerEvent): void => {
    if (this.press && this.press.id === e.pointerId) this.press = undefined;
  };

  private tryClickGift(ndcX: number, ndcY: number): void {
    const inst = this.throwGifts?.find((g) => g.def.key === this.clickableKey);
    if (!inst || !inst.fx || inst.phase !== 'idle' || !inst.hitOk || !inst.shown) return;
    const dx = (inst.ndcX - ndcX) * this.camera.aspect;
    const dy = inst.ndcY - ndcY;
    if (Math.hypot(dx, dy) > inst.ndcR) return;
    const now = performance.now() / 1000;
    this.giftClickTimes = this.giftClickTimes.filter((t) => now - t <= GIFT_CLICK_WINDOW);
    this.giftClickTimes.push(now);
    const n = this.giftClickTimes.length;
    if (n >= GIFT_CLICK_NEED) {
      this.giftClickTimes.length = 0;
      this.openGift(inst, this.artOf(inst), { desc: GIFT_REWARD_DESC.click });
      return;
    }
    inst.shakeLevel = Math.min(3, n);
    inst.shakeAge = 0;
  }

  private artOf(inst: ThrowGiftInst): string {
    return this.giftArtByKey.get(inst.def.key) ?? ART_GIFT_IDS[0];
  }

  private rerollGiftKeys(): void {
    const roles = pickGiftRoles(this.interactiveKeys);
    this.clickableKey = roles.clickable;
    this.speedDropKey = roles.speed;
    this.swingDropKey = roles.swing;
    this.snowDropKey = roles.snow;
    this.verticalDropKey = roles.vertical;
    this.starGiftKey = roles.star;
    const arts = [...ART_GIFT_IDS];
    for (let i = arts.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arts[i], arts[j]] = [arts[j], arts[i]];
    }
    this.giftArtByKey.clear();
    this.giftArtByKey.set(roles.clickable, arts[0]);
    this.giftArtByKey.set(roles.speed, arts[1]);
    this.giftArtByKey.set(roles.swing, arts[2]);
    this.giftArtByKey.set(roles.snow, arts[3]);
    this.giftArtByKey.set(roles.vertical, arts[4]);
    this.giftArtByKey.set(roles.star, arts[5]);
    this.speedDir = 0;
    this.speedHold = 0;
    this.resetSwingState();
    this.resetVertState();
    this.snowGiftArmed = false;
    this.snowGiftLoad = 0;
  }

  /** 快转摔落 + 积雪压落 + 左右反复甩落 + 上下反复摇晃：仅树已落定、礼盒可见时判定 */
  private pumpGiftConditions(ctx: FrameCtx): void {
    if (!ctx.active || !this.santaLanded || !this.throwGifts) return;
    const speedInst = this.throwGifts.find((g) => g.def.key === this.speedDropKey);
    if (speedInst && speedInst.phase === 'idle' && speedInst.shown) {
      if (this.dragW > GIFT_SPEED_DROP_W) {
        const dir = this.spinW >= 0 ? 1 : -1;
        if (dir === this.speedDir) {
          this.speedHold += ctx.dt;
        } else {
          this.speedDir = dir;
          this.speedHold = ctx.dt;
        }
        if (this.speedHold >= GIFT_SPEED_HOLD) {
          this.speedDir = 0;
          this.speedHold = 0;
          this.openGift(speedInst, this.artOf(speedInst), { desc: GIFT_REWARD_DESC.speed });
        }
      } else {
        this.speedDir = 0;
        this.speedHold = 0;
      }
    }
    const snowInst = this.throwGifts.find((g) => g.def.key === this.snowDropKey);
    if (snowInst && snowInst.phase === 'idle' && snowInst.shown) {
      if (!this.snowGiftArmed && this.uSnow.value <= GIFT_SNOW_ARM) this.snowGiftArmed = true;
      if (this.snowGiftArmed) {
        // 只有礼盒面向用户、实际可见时才逐渐积雪并摇晃；转到树后隐藏时进度暂停，
        // 重新露出后从原进度继续，避免在背面或刚转回正面瞬间直接掉落
        if (snowInst.pts.visible) {
          const target = clamp01((this.uSnow.value - GIFT_SNOW_ARM) / (1 - GIFT_SNOW_ARM));
          const rate = 1 / (Math.max(0.001, this.snowParams.span) * (1 - GIFT_SNOW_ARM));
          this.snowGiftLoad = Math.min(target, this.snowGiftLoad + rate * ctx.dt);
          if (this.snowGiftLoad >= 0.999 && this.uSnow.value >= 0.999) {
            this.snowGiftLoad = 1;
            this.openGift(snowInst, this.artOf(snowInst), { desc: GIFT_REWARD_DESC.snow });
          }
        }
      } else {
        this.snowGiftLoad = 0;
      }
    }
    const vertInst = this.throwGifts.find((g) => g.def.key === this.verticalDropKey);
    if (vertInst && vertInst.phase === 'idle' && vertInst.shown) {
      const inp = ctx.input;
      const adx = Math.abs(inp.dx);
      const ady = Math.abs(inp.dy);
      if (!inp.down || ady === 0 || !(ady > adx * GIFT_AXIS_DOM)) {
        if (inp.down && adx > ady * GIFT_AXIS_DOM && adx >= GIFT_AXIS_RESET_PX) {
          this.resetVertState();
        } else {
          this.vertIdle += ctx.dt;
          if (this.vertIdle >= GIFT_VERT_IDLE) this.resetVertState();
        }
      } else {
        this.vertIdle = 0;
        const dir = inp.dy > 0 ? 1 : -1;
        const travel = ady;
        if (this.vertDir === 0) {
          this.vertDir = dir;
          this.vertTravel = travel;
        } else if (dir === this.vertDir) {
          this.vertTravel += travel;
          this.vertReverse = 0;
        } else {
          this.vertReverse += travel;
          if (this.vertReverse >= GIFT_VERT_FLIP) {
            if (this.vertTravel >= GIFT_VERT_MIN) {
              this.vertCount++;
              if (this.vertCount >= GIFT_VERT_NEED) {
                this.resetVertState();
                this.openGift(vertInst, this.artOf(vertInst), { desc: GIFT_REWARD_DESC.vertical });
              } else {
                vertInst.shakeLevel = Math.min(3, this.vertCount);
                vertInst.shakeAge = 0;
              }
            }
            if (vertInst.phase === 'idle') {
              this.vertDir = dir;
              this.vertTravel = this.vertReverse;
              this.vertReverse = 0;
            }
          }
        }
      }
    }
    const swingInst = this.throwGifts.find((g) => g.def.key === this.swingDropKey);
    if (!swingInst || swingInst.phase !== 'idle' || !swingInst.shown) return;
    const inp = ctx.input;
    const adx = Math.abs(inp.dx);
    const ady = Math.abs(inp.dy);
    if (!inp.down || adx === 0 || !(adx > ady * GIFT_AXIS_DOM)) {
      if (inp.down && ady > adx * GIFT_AXIS_DOM && ady >= GIFT_AXIS_RESET_PX) {
        this.resetSwingState();
      } else {
        this.swingIdle += ctx.dt;
        if (this.swingIdle >= GIFT_SWING_IDLE) this.resetSwingState();
      }
      return;
    }
    this.swingIdle = 0;
    const dir = inp.dx > 0 ? 1 : -1;
    const travel = adx * 0.0058;
    if (this.swingDir === 0) {
      this.swingDir = dir;
      this.swingTravel = travel;
      return;
    }
    if (dir === this.swingDir) {
      this.swingTravel += travel;
      this.swingReverse = 0;
      return;
    }
    this.swingReverse += travel;
    if (this.swingReverse < GIFT_SWING_FLIP) return;
    if (this.swingTravel >= GIFT_SWING_MIN) {
      this.swingCount++;
      if (this.swingCount >= GIFT_SWING_NEED) {
        this.resetSwingState();
        this.openGift(swingInst, this.artOf(swingInst), { desc: GIFT_REWARD_DESC.swing });
        return;
      }
      swingInst.shakeLevel = Math.min(3, this.swingCount);
      swingInst.shakeAge = 0;
    }
    this.swingDir = dir;
    this.swingTravel = this.swingReverse;
    this.swingReverse = 0;
  }

  private resetSwingState(): void {
    this.swingDir = 0;
    this.swingTravel = 0;
    this.swingReverse = 0;
    this.swingCount = 0;
    this.swingIdle = 0;
  }

  private resetVertState(): void {
    this.vertDir = 0;
    this.vertTravel = 0;
    this.vertReverse = 0;
    this.vertCount = 0;
    this.vertIdle = 0;
  }

  /** 出场动画的落点、滑入起点与交棒后质心轨迹（launchSanta 与二次登场共用） */
  private computeSantaArrivalPath(): void {
    const fr = this.santaData!;
    const hh = Math.tan(((this.camera.fov * 0.5) * Math.PI) / 180) * this.camera.position.z;
    const hw = hh * this.camera.aspect;
    // 落点：队形左缘钉在 TREE_EDGE_X（树裙 2.55 + 0.4 安全边），不随画面宽窄回拉——
    // 画面装不下就让鹿出屏，横竖不能跟树重叠。比例恒定（用户要求）：与树的相对大小
    // 不随视口宽窄变化，画面装不下时按 鹿 → 橇体前缘 的顺序出右缘，圣诞老人本体
    // 在常规宽度（宽高比 ≥ ~1.0）始终可见
    const sc = SANTA_SCALE;
    const half = 3.08 * sc;
    const k = SANTA_PX2W * sc;
    const landX = TREE_EDGE_X + half;
    const landY = BASE_Y + 0.02;
    this.santaLand = { x: landX, y: landY };
    // 滑入起点：首帧内容中心送到屏幕左上角——x 在左缘内 0.65hw 处、y 顶缘略上，斜线降弧进场。
    // 首帧内容包围盒从点集现算（帧内容改版不用改常量）；底缘留在顶缘下方一条，
    // 淡入时帽尖/鹿角先从顶檐探出
    const p0 = fr[0].pos;
    let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity;
    for (let i = 0; i < p0.length; i += 3) {
      const x = p0[i];
      const y = p0[i + 1];
      if (x < bx0) bx0 = x;
      if (x > bx1) bx1 = x;
      if (y < by0) by0 = y;
      if (y > by1) by1 = y;
    }
    const cx0 = (bx0 + bx1) * 0.5 * k; // 首帧内容中心/半高（世界单位，相对锚点）
    const cy0 = (by0 + by1) * 0.5 * k;
    const chh = (by1 - by0) * 0.5 * k;
    this.glideDx = -hw * 0.65 - (landX + cx0);
    this.glideDy = hh + 0.35 * chh - (landY + cy0);

    // 交棒后的降落轨迹：过各帧内容质心的 Catmull-Rom（有限差分切向，保留源片不均匀
    // 时间间距的节奏）。源片位移是逐帧硬切的台阶，交棒前是连续平移，质感突变最伤
    // 流畅感——组偏移把当前帧内容滑到轨迹点上，位置连续、姿态硬切保留源片风格
    const i0 = SANTA_FRAME_T.indexOf(SANTA_GLIDE_T); // 帧 13 = 交棒点
    const nT = fr.length - i0;
    const ts = SANTA_FRAME_T.slice(i0);
    const cxs: number[] = [];
    const cys: number[] = [];
    for (let j = 0; j < nT; j++) {
      cxs.push(fr[i0 + j].cx);
      cys.push(fr[i0 + j].cy);
    }
    const mxs: number[] = [];
    const mys: number[] = [];
    for (let j = 0; j < nT; j++) {
      const ja = Math.max(0, j - 1);
      const jb = Math.min(nT - 1, j + 1);
      const dtj = ts[jb] - ts[ja];
      mxs.push((cxs[jb] - cxs[ja]) / dtj);
      mys.push((cys[jb] - cys[ja]) / dtj);
    }
    // 端点条件：首端用第 2 节点割线（前向差分会撞上 2.2→2.25 的 0.05s 密集间隔，
    // 初速虚高 4 倍是采样尖峰不是真实运动）；末端切向置零，队形滑入停稳帧时减速归零
    mxs[0] = mxs[1];
    mys[0] = mys[1];
    mxs[nT - 1] = 0;
    mys[nT - 1] = 0;
    this.santaTrack = { ts, cxs, cys, mxs, mys };
    // 滑入末段斜率按轨迹初速动态匹配：交棒瞬间平移速度 = 质心轨迹初速，速度零落差。
    // ge'(1)=TAIL → 平移末速 = TAIL/2.2×|glideD|，令其等于 v0 反解；钳位防异常帧间距
    const v0 = Math.hypot(mxs[0], mys[0]) * k;
    this.santaTail = Math.min(0.3, Math.max(0.04, (v0 * SANTA_GLIDE_T) / Math.hypot(this.glideDx, this.glideDy)));
  }

  private allInteractiveGiftsOpened(): boolean {
    if (!this.throwGifts || this.interactiveKeys.size === 0) return false;
    for (const key of this.interactiveKeys) {
      const inst = this.throwGifts.find((x) => x.def.key === key);
      if (!inst || inst.phase !== 'gone') return false;
    }
    return true;
  }

  /** 6 只互动礼盒全部打开：圣诞老人再次从屏幕左上角出场（复用出场动画帧与滑入轨迹），
   * 原抛礼物时间线钉到末段保留树上其余礼盒，回归层由 pumpSantaReturn 驱动 */
  private startSantaReturn(): void {
    if (this.santaReturned || !this.santaData || !this.santaGroup || !this.santaPts) return;
    this.santaReturned = true;
    this.magic = null;
    this.dismissSantaDialog();
    this.dismissFarewell();
    this.setGiftCursor(false);
    this.setStarCursor(false);
    this.castState = 'none';
    this.castFadeT = 0;
    this.retreatT = -1;
    this.retreatPaused = false;
    this.retreatHoldDone = false;
    this.retreatSettledT = 0;
    this.turnT = -1;
    this.takeoffT = -1;
    this.takeoffWaitT = 0;
    if (this.takeoffGroup) this.takeoffGroup.position.set(0, 0, 0);
    if (this.castPts) for (const p of this.castPts) p.visible = false;
    this.santaStage = 'stay';
    this.santaT = Math.max(
      this.santaT,
      SANTA_THROW_START + Math.max(SANTA_THROW_CLIP, SANTA_GIFT_END_T) + 0.1,
    );
    this.santaLanded = true;

    if (!this.returnGroup) {
      const grp = new THREE.Group();
      const mat = this.newSantaMat();
      const pts: THREE.Points[] = [];
      for (const geo of buildSacklessGeometries(this.santaData, this.owned)) {
        const p = new THREE.Points(geo, mat);
        p.frustumCulled = false;
        p.visible = false;
        pts.push(p);
        grp.add(p);
      }
      grp.visible = false;
      this.scene.add(grp);
      this.owned.push(mat);
      this.returnGroup = grp;
      this.returnMat = mat;
      this.returnPts = pts;
    }
    const grp = this.returnGroup!;
    const mat = this.returnMat!;
    const pts = this.returnPts!;
    this.computeSantaArrivalPath();
    const L = this.santaLand!;
    const jump = !this.ph.arrive || reducedMotion;
    mat.uniforms.uScale.value = SANTA_SCALE * SANTA_PX2W;
    mat.uniforms.uGlow.value = jump ? 1 : 0;
    grp.scale.setScalar(SANTA_SCALE * SANTA_PX2W);
    grp.position.set(jump ? L.x : L.x + this.glideDx, jump ? L.y : L.y + this.glideDy, SANTA_Z);
    grp.visible = true;
    for (const p of pts) p.visible = false;
    this.returnT = jump ? SANTA_STOP_T : 0;
    this.returnLanded = jump;
    this.returnPool = jump ? 1 : 0;
    this.returnBubbleOn = true;
    this.returnBubbleT = 0;
    this.returnHoldT = 0;
    if (jump) {
      pts[pts.length - 1].visible = true;
      mat.uniforms.uGlow.value = 0.97 + 0.05 * Math.sin(this.t * 1.9);
    }
    if (this.santaPoolMat) this.santaPoolMat.uniforms.uI.value = jump ? 1 : 0;
  }

  /** 返场「我回来啦」气泡淡出完毕：换上追加动画层并隐藏旧返场站定层；
   * 减少动态时直接跳到末尾循环段（圣诞老人走到左侧站定挥手） */
  private startSantaGame(): void {
    if (!this.gameData || !this.santaGroup) return;
    if (!this.gamePts) this.buildGameStage(this.gameData);
    const pts = this.gamePts;
    const mat = this.gameMat;
    if (!pts || !mat) return;
    const jump = reducedMotion;
    this.gameT = jump ? SANTA_GAME_CLIP : 0;
    this.gameFadeT = jump ? 1 : 0;
    const cur = jump ? pts.length - 1 : 0;
    for (let i = 0; i < pts.length; i++) pts[i].visible = i === cur;
    mat.uniforms.uScale.value = this.santaGroup.scale.x;
    mat.uniforms.uGlow.value = 0;
    if (jump) {
      if (this.returnGroup) this.returnGroup.visible = false;
      if (this.returnPts) for (const p of this.returnPts) p.visible = false;
      if (this.returnMat) this.returnMat.uniforms.uGlow.value = 0;
      mat.uniforms.uGlow.value = 0.97 + 0.05 * Math.sin(this.t * 1.9);
    } else if (this.returnPts) {
      // 交叉淡化期间保留返场站定末帧，与游戏首帧重叠过渡
      for (let i = 0; i < this.returnPts.length; i++) {
        this.returnPts[i].visible = i === this.returnPts.length - 1;
      }
      if (this.returnMat) this.returnMat.uniforms.uGlow.value = 0.97 + 0.05 * Math.sin(this.t * 1.9);
    }
  }

  /** 返场追加动画推进：按 SANTA_GAME_T 源片 1× 时间戳硬切，播完后末两帧循环（圣诞老人挥手）；
   * 开场先与返场层交叉淡化再起表 */
  private pumpSantaGame(dt: number, breathe: number): void {
    const pts = this.gamePts;
    const mat = this.gameMat;
    if (!pts || !mat || this.gameT < 0) return;
    if (this.gameFadeT < 1) {
      this.gameFadeT = Math.min(1, this.gameFadeT + dt / SANTA_GAME_XFADE);
      const x = smooth(0, 1, this.gameFadeT);
      const rp = this.returnPts;
      const rm = this.returnMat;
      if (rm) rm.uniforms.uGlow.value = (1 - x) * breathe;
      mat.uniforms.uGlow.value = x;
      for (let i = 0; i < pts.length; i++) pts[i].visible = i === 0;
      if (this.gameFadeT >= 1) {
        if (this.returnGroup) this.returnGroup.visible = false;
        if (rp) for (const p of rp) p.visible = false;
        if (rm) rm.uniforms.uGlow.value = 0;
      } else if (this.returnGroup) {
        this.returnGroup.visible = true;
        if (rp) for (let i = 0; i < rp.length; i++) rp[i].visible = i === rp.length - 1;
      }
      return;
    }
    this.gameT += dt;
    const gt = this.gameT;
    let cur: number;
    if (gt >= SANTA_GAME_CLIP) {
      cur = pts.length - 2 + (Math.floor((gt - SANTA_GAME_CLIP) / SANTA_GAME_LOOP_DT) % 2);
    } else {
      cur = pts.length - 1;
      for (let i = 0; i < pts.length - 1; i++) {
        if (gt < SANTA_GAME_T[i + 1]) {
          cur = i;
          break;
        }
      }
    }
    for (let i = 0; i < pts.length; i++) pts[i].visible = i === cur;
    mat.uniforms.uGlow.value = gt >= SANTA_GAME_CLIP ? breathe : 1;
  }

  /** 回归层推进：与出场动画同一套帧时钟/滑入轨迹/降落偏移；顺带驱动「我回来啦」气泡 */
  private pumpSantaReturn(dt: number, breathe: number): void {
    const grp = this.returnGroup;
    const mat = this.returnMat;
    const pts = this.returnPts;
    if (!grp || !mat || !pts || this.returnT < 0) return;
    if (this.gameT >= 0) {
      this.pumpSantaGame(dt, breathe);
      return;
    }
    const fr = this.santaData!;
    const L = this.santaLand!;
    const k = grp.scale.x;
    if (this.returnT < SANTA_STOP_T) {
      this.returnT = Math.min(SANTA_STOP_T, this.returnT + dt);
    }
    const sT = this.returnT;
    let fc: number;
    if (sT >= SANTA_STOP_T) {
      fc = SANTA_GLIDE_T + (SANTA_STOP_T - SANTA_GLIDE_END) * SANTA_LAND_RATE;
    } else {
      const s1 = SANTA_GLIDE_END - SANTA_RAMP_A;
      const s2 = SANTA_GLIDE_END + SANTA_RAMP_B;
      if (sT <= s1) {
        fc = sT * SANTA_FLIGHT_RATE;
      } else if (sT >= s2) {
        fc = SANTA_GLIDE_T + (sT - SANTA_GLIDE_END) * SANTA_LAND_RATE;
      } else {
        const rw = s2 - s1;
        const t = (sT - s1) / rw;
        const p0 = s1 * SANTA_FLIGHT_RATE;
        const p1 = SANTA_GLIDE_T + (s2 - SANTA_GLIDE_END) * SANTA_LAND_RATE;
        const t2 = t * t;
        const t3 = t2 * t;
        fc = (2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * (SANTA_FLIGHT_RATE * rw)
          + (-2 * t3 + 3 * t2) * p1 + (t3 - t2) * (SANTA_LAND_RATE * rw);
      }
    }
    let cur = pts.length - 1;
    for (let i = 0; i < pts.length - 1; i++) {
      if (fc < SANTA_FRAME_T[i + 1]) {
        cur = i;
        break;
      }
    }
    if (sT >= SANTA_STOP_T) {
      grp.position.set(L.x, L.y, SANTA_Z);
      mat.uniforms.uGlow.value = breathe;
      this.returnPool = 1;
    } else {
      const u2 = Math.min(1, fc / SANTA_GLIDE_T);
      const tail = this.santaTail;
      const ge = (3 - tail) * u2 * u2 + (tail - 2) * u2 * u2 * u2;
      let ox = 0;
      let oy = 0;
      if (fc >= SANTA_GLIDE_T) {
        const tr = this.santaTrack!;
        const jn = tr.ts.length;
        let j = jn - 2;
        for (let q = 0; q < jn - 1; q++) {
          if (fc < tr.ts[q + 1]) {
            j = q;
            break;
          }
        }
        const t = Math.min(1, (fc - tr.ts[j]) / (tr.ts[j + 1] - tr.ts[j]));
        const t2 = t * t;
        const t3 = t2 * t;
        const dtj = tr.ts[j + 1] - tr.ts[j];
        const px = (2 * t3 - 3 * t2 + 1) * tr.cxs[j] + (t3 - 2 * t2 + t) * dtj * tr.mxs[j]
          + (-2 * t3 + 3 * t2) * tr.cxs[j + 1] + (t3 - t2) * dtj * tr.mxs[j + 1];
        const py = (2 * t3 - 3 * t2 + 1) * tr.cys[j] + (t3 - 2 * t2 + t) * dtj * tr.mys[j]
          + (-2 * t3 + 3 * t2) * tr.cys[j + 1] + (t3 - t2) * dtj * tr.mys[j + 1];
        const i0 = SANTA_FRAME_T.indexOf(SANTA_GLIDE_T);
        ox = (px - tr.cxs[cur - i0]) * k;
        oy = (py - tr.cys[cur - i0]) * k;
      }
      grp.position.set(
        L.x + (1 - ge) * this.glideDx + ox,
        L.y + (1 - ge) * this.glideDy + oy,
        SANTA_Z,
      );
      if (fc >= SANTA_TOUCH && !this.returnLanded) {
        this.returnLanded = true;
        this.poofBurst();
      }
      mat.uniforms.uGlow.value = this.returnLanded ? breathe : Math.min(1, fc / 0.35);
      this.returnPool = clamp01((fc - SANTA_TOUCH) / 0.6);
    }
    for (let i = 0; i < pts.length; i++) pts[i].visible = i === cur;

    if (this.returnBubbleOn) {
      this.returnBubbleT += dt;
      let a = clamp01(this.returnBubbleT / SANTA_RETURN_IN);
      if (sT >= SANTA_STOP_T) {
        this.returnHoldT += dt;
        const end = SANTA_RETURN_HOLD_T + SANTA_RETURN_FADE;
        if (this.returnHoldT >= end) {
          this.returnBubbleOn = false;
          this.dismissFarewell();
          this.startSantaGame();
        } else {
          a *= 1 - smooth(SANTA_RETURN_HOLD_T, end, this.returnHoldT);
        }
      }
      if (this.returnBubbleOn) {
        if (!this.farewellHandle) this.farewellHandle = showSantaFarewell(SANTA_RETURN_TEXT);
        let lx: number;
        let ly: number;
        if (sT >= SANTA_STOP_T) {
          lx = SANTA_ARRIVE_ANCHOR[0] - SANTA_AX;
          ly = SANTA_AY - SANTA_ARRIVE_ANCHOR[1] + 14;
        } else {
          const last = fr[fr.length - 1];
          const f = fr[Math.min(fr.length - 1, cur)];
          lx = SANTA_ARRIVE_ANCHOR[0] - SANTA_AX + (f.cx - last.cx);
          ly = SANTA_AY - SANTA_ARRIVE_ANCHOR[1] + (f.cy - last.cy) + 14;
        }
        this.dialogAnchor.set(lx, ly, 0);
        grp.updateWorldMatrix(true, false);
        this.camera.updateMatrixWorld();
        grp.localToWorld(this.dialogAnchor);
        this.dialogAnchor.project(this.camera);
        this.farewellHandle.update(
          (this.dialogAnchor.x * 0.5 + 0.5) * window.innerWidth,
          (-this.dialogAnchor.y * 0.5 + 0.5) * window.innerHeight,
          a,
        );
      }
    }
  }

  // 出场流程启动：首次触发时建舞台，并按当前画面宽高算落点与滑入起点；previewSanta 重放也走这里整体重置
  // 阶段三关闭（或减少动态）：跳过出场动画，直接显示圣诞老人停在雪橇上的站定帧，
  // 然后按阶段四/五开关进入对话、静置等待或直接下车抛礼物
  private launchSanta(): void {
    if (this.santaFailed) return;
    if (!this.santaReady) {
      this.santaPending = true;
      return;
    }
    const reduce = reducedMotion;
    const jumpArrival = !this.ph.arrive || reduce;
    const jumpThrow = reduce && !this.ph.talk && this.ph.throwGifts;
    this.magic = null;
    this.dismissSantaDialog();
    this.setTheme(false, false);
    this.santaStage = 'idle';
    if (!this.santaGroup) this.buildSantaStage(this.santaData!);
    if (this.throwData && !this.throwPts) this.buildThrowStage(this.throwData);
    if (this.castData && !this.castPts) this.buildCastStage(this.castData);
    if (this.retreatData && !this.retreatPts) this.buildRetreatStage(this.retreatData);
    if (this.turnData && !this.turnPts) this.buildTurnStage(this.turnData);
    if (this.takeoffData && !this.takeoffPts) this.buildTakeoffStage(this.takeoffData);
    if (this.gameData && !this.gamePts) this.buildGameStage(this.gameData);
    this.castState = 'none';
    this.castFadeT = 0;
    this.retreatT = -1;
    this.retreatPaused = false;
    this.retreatHoldDone = false;
    this.retreatSettledT = 0;
    this.turnT = -1;
    this.takeoffT = -1;
    this.takeoffWaitT = 0;
    this.returnT = -1;
    this.returnLanded = false;
    this.returnPool = 1;
    this.santaReturned = false;
    this.returnBubbleOn = false;
    this.returnBubbleT = 0;
    this.returnHoldT = 0;
    this.gameT = -1;
    this.gameFadeT = 1;
    if (this.gamePts) for (const p of this.gamePts) p.visible = false;
    if (this.gameMat) this.gameMat.uniforms.uGlow.value = 0;
    if (this.returnGroup) this.returnGroup.visible = false;
    if (this.returnPts) for (const p of this.returnPts) p.visible = false;
    if (this.returnMat) this.returnMat.uniforms.uGlow.value = 0;
    this.dismissFarewell();

    this.computeSantaArrivalPath();
    const landX = this.santaLand!.x;
    const landY = this.santaLand!.y;
    const sc = SANTA_SCALE;
    const k = SANTA_PX2W * sc;

    const g = this.santaGroup!;
    g.scale.setScalar(k);
    g.position.set(
      jumpArrival ? landX : landX + this.glideDx,
      jumpArrival ? landY : landY + this.glideDy,
      SANTA_Z,
    );
    g.visible = true;
    for (const p of this.santaPts!) p.visible = false;
    this.santaMat!.uniforms.uScale.value = k;
    this.santaMat!.uniforms.uGlow.value = 0;
    if (this.throwPts) {
      for (const p of this.throwPts) p.visible = false;
      this.throwMat!.uniforms.uScale.value = k;
      this.throwMat!.uniforms.uGlow.value = 0;
    }
    if (this.castPts) {
      for (const p of this.castPts) p.visible = false;
      this.castMat!.uniforms.uScale.value = k;
      this.castMat!.uniforms.uGlow.value = 0;
    }
    if (this.retreatPts) {
      for (const p of this.retreatPts) p.visible = false;
      this.retreatMat!.uniforms.uScale.value = k;
      this.retreatMat!.uniforms.uGlow.value = 0;
    }
    if (this.turnPts) {
      for (const p of this.turnPts) p.visible = false;
      this.turnMat!.uniforms.uScale.value = k;
      this.turnMat!.uniforms.uGlow.value = 0;
    }
    if (this.takeoffPts) {
      for (const p of this.takeoffPts) p.visible = false;
      this.takeoffMat!.uniforms.uScale.value = k;
      this.takeoffMat!.uniforms.uGlow.value = 0;
      this.takeoffGroup!.position.set(0, 0, 0);
    }
    this.rerollGiftKeys();
    if (this.throwGifts) {
      this.setGiftCursor(false);
      this.setStarCursor(false);
      this.dismissGiftReward();
      this.giftClickTimes.length = 0;
      this.press = undefined;
      for (const inst of this.throwGifts) {
        inst.pts.visible = false;
        inst.pts.position.set(0, 0, 0);
        inst.mat.uniforms.uScale.value = k;
        inst.mat.uniforms.uGlow.value = 0;
        inst.mat.uniforms.uSnowCap.value = 0;
        inst.hover = 0;
        inst.baseGlow = 0;
        inst.shown = false;
        inst.hoverDist = Infinity;
        inst.hitOk = false;
        inst.phase = 'idle';
        inst.animT = 0;
        inst.shakeAge = 99;
        inst.shakeLevel = 0;
        inst.rewardShown = false;
        inst.rewardItem = 'placeholder';
        inst.rewardDesc = '';
        inst.home.set(0, 0, 0);
        inst.fallFrom.set(0, 0, 0);
        inst.pivot.position.set(0, 0, 0);
        inst.pivot.rotation.set(0, 0, 0);
        inst.pivot.scale.setScalar(1);
        if (inst.fx) {
          inst.fx.group.visible = false;
          inst.fx.group.position.set(0, 0, 0);
          inst.fx.group.scale.setScalar(1);
          inst.fx.beamMat.uniforms.uGlow.value = 0;
          inst.fx.beamMat.uniforms.uSnowCutY.value = 1.2;
        }
      }
      this.giftAnim.clear();
    }
    this.beginSantaArrivalStar();
    if (this.santaPool) {
      this.santaPool.scale.setScalar(sc);
      this.santaPool.position.set(landX - 2.05 * sc, BASE_Y - 0.12, SANTA_Z);
    }
    if (this.santaPoolMat) this.santaPoolMat.uniforms.uI.value = jumpArrival ? 1 : 0;
    for (let i = 0; i < POOF_POOL; i++) this.poofLife[i] = 0;
    if (this.poofA) this.poofA.needsUpdate = true;
    for (let i = 0; i < CAST_SPARK_POOL; i++) this.castSparkLife[i] = 0;
    this.castSparkHead = 0;
    this.castSparkAccum = 0;
    if (this.castSparkA) {
      (this.castSparkA.array as Float32Array).fill(0);
      this.castSparkA.needsUpdate = true;
    }
    this.santaLanded = jumpArrival;
    // 减少动态 / 跳过阶段三：不播出场动画，直接显示站定帧按后续阶段衔接
    if (!jumpArrival) {
      this.santaStage = 'arrive';
      this.santaT = 0;
    } else {
      this.santaT = SANTA_STOP_T;
      if (jumpThrow) {
        this.santaT = SANTA_THROW_START + Math.max(SANTA_THROW_CLIP, SANTA_GIFT_END_T) + 0.1;
        this.santaStage = 'throw';
      } else if (this.ph.talk) {
        this.openSantaDialog();
      } else if (this.ph.throwGifts) {
        this.santaStage = 'rest';
      } else {
        this.santaStage = 'stay';
      }
    }
  }

  private pumpSanta(dt: number): void {
    const g = this.santaGroup;
    const mat = this.santaMat;
    if (!g || !mat || this.santaT < 0) return;
    if (this.santaStage !== 'talk' && this.santaStage !== 'stay') {
      this.santaT += dt;
    } else if (this.santaStage === 'talk' && this.magic) {
      // 紫/粉：施法前只播第一部分（旧 0~1.0s 下车转身），随后由施法层接管；
      // 保持原样：气泡延续期间不钳帧，阶段五开启时抛礼物动画照常推进（关闭时仍钳在 1.25s 定格）
      const holdT = this.magic.choice === 'keep' && !this.ph.throwGifts
        ? SANTA_THROW_CAST_HOLD_T
        : this.magic.choice === 'keep' ? SANTA_THROW_CLIP : SANTA_PART1_CLIP;
      this.santaT = Math.min(SANTA_THROW_START + holdT, this.santaT + dt);
    }
    if (this.castState === 'fade') {
      this.castFadeT += dt;
      if (this.castFadeT >= SANTA_XFADE) this.castState = 'none';
    }
    if (this.santaStage === 'arrive' && this.santaT >= SANTA_STOP_T) {
      this.santaT = SANTA_STOP_T;
      this.onArriveStopped();
    } else if (this.santaStage === 'rest' && this.santaT >= SANTA_THROW_START) {
      this.santaT = SANTA_THROW_START;
      this.santaStage = 'throw';
    }
    const pts = this.santaPts!;
    // 帧时钟：飞行段（帧 0~1.8s）按 FLIGHT_RATE 放慢飞入，降落段（2.2s~末尾）按
    // LAND_RATE 稍快下落，两段之间用三次 Hermite 过渡（位置与斜率双连续，速率严格
    // 单调——旧 smoothstep 双钟混合在交棒前有 0.65→0.38→1.3 的速率凹陷，观感是
    // “顿一下再加速”）；过渡窗跨交棒点，此后降落段恒速
    const sT = this.santaT;
    const s1 = SANTA_GLIDE_END - SANTA_RAMP_A;
    const s2 = SANTA_GLIDE_END + SANTA_RAMP_B;
    let fc: number;
    if (sT <= s1) {
      fc = sT * SANTA_FLIGHT_RATE;
    } else if (sT >= s2) {
      fc = SANTA_GLIDE_T + (sT - SANTA_GLIDE_END) * SANTA_LAND_RATE;
    } else {
      const rw = s2 - s1;
      const t = (sT - s1) / rw;
      const p0 = s1 * SANTA_FLIGHT_RATE;
      const p1 = SANTA_GLIDE_T + (s2 - SANTA_GLIDE_END) * SANTA_LAND_RATE;
      const t2 = t * t;
      const t3 = t2 * t;
      fc = (2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * (SANTA_FLIGHT_RATE * rw)
        + (-2 * t3 + 3 * t2) * p1 + (t3 - t2) * (SANTA_LAND_RATE * rw);
    }
    // 整帧硬切：源片本身就是低帧率动画，按记录的时间戳切帧才与源片逐帧一致
    let cur = pts.length - 1;
    for (let i = 0; i < pts.length - 1; i++) {
      if (fc < SANTA_FRAME_T[i + 1]) {
        cur = i;
        break;
      }
    }
    // 抛礼物衔接段相对时间（<0 表示还没到）；交叉淡化结束后出场层退场
    const tRel = sT - SANTA_THROW_START;
    const hasThrow = !!this.throwPts;
    // 圣诞老人开始抛礼盒（源片举袋脱手时刻）时触发一次星冠凝实
    if (hasThrow && tRel >= SANTA_GIFT_RELEASE_T && !this.starThrowTriggered) this.triggerThrowStar();
    const oldHidden = hasThrow && tRel >= SANTA_XFADE;
    for (let i = 0; i < pts.length; i++) pts[i].visible = !oldHidden && i === cur;

    // 滑入平移：三次式 ge=(3-m)u²+(m-2)u³，起点静止、末段斜率 this.santaTail（launchSanta
    // 按质心轨迹初速动态匹配）——旧 ease-out 末速归零，交棒前有 ~1s 爬行悬停；现在巡航
    // 保持到 ~80% 再收，交棒瞬间平移速度与降落轨迹初速相等，零落差。进度跟同一帧时钟，
    // fc=SANTA_GLIDE_T 精确归位交棒
    const u2 = Math.min(1, fc / SANTA_GLIDE_T);
    const tail = this.santaTail;
    const ge = (3 - tail) * u2 * u2 + (tail - 2) * u2 * u2 * u2;
    const L = this.santaLand!;
    let ox = 0;
    let oy = 0;
    if (fc >= SANTA_GLIDE_T) {
      // 交棒后：内容沿质心轨迹滑行（组偏移 = 轨迹点 − 当前帧质心，把逐帧台阶位移
      // 变成连续滑动；切帧瞬间偏移恰好抵消两帧质心差，内容位置连续）
      const tr = this.santaTrack!;
      const jn = tr.ts.length;
      let j = jn - 2;
      for (let q = 0; q < jn - 1; q++) {
        if (fc < tr.ts[q + 1]) {
          j = q;
          break;
        }
      }
      const t = Math.min(1, (fc - tr.ts[j]) / (tr.ts[j + 1] - tr.ts[j]));
      const t2 = t * t;
      const t3 = t2 * t;
      const dtj = tr.ts[j + 1] - tr.ts[j];
      const px = (2 * t3 - 3 * t2 + 1) * tr.cxs[j] + (t3 - 2 * t2 + t) * dtj * tr.mxs[j]
        + (-2 * t3 + 3 * t2) * tr.cxs[j + 1] + (t3 - t2) * dtj * tr.mxs[j + 1];
      const py = (2 * t3 - 3 * t2 + 1) * tr.cys[j] + (t3 - 2 * t2 + t) * dtj * tr.mys[j]
        + (-2 * t3 + 3 * t2) * tr.cys[j + 1] + (t3 - t2) * dtj * tr.mys[j + 1];
      const kk = g.scale.x;
      ox = (px - tr.cxs[cur - SANTA_FRAME_T.indexOf(SANTA_GLIDE_T)]) * kk;
      oy = (py - tr.cys[cur - SANTA_FRAME_T.indexOf(SANTA_GLIDE_T)]) * kk;
    }
    g.position.set(L.x + (1 - ge) * this.glideDx + ox, L.y + (1 - ge) * this.glideDy + oy, SANTA_Z);
    const u = mat.uniforms;
    if (fc >= SANTA_TOUCH && !this.santaLanded) {
      this.santaLanded = true;
      this.poofBurst();
    }
    const breathe = 0.97 + 0.05 * Math.sin(this.t * 1.9);
    const xf = hasThrow ? Math.min(1, Math.max(0, tRel / SANTA_XFADE)) : 0; // 衔接交叉淡化进度
    // —— 阶段六退场段：抛礼物播完（tRel 到末帧）且阶段六开启时接管圣诞老人层 ——
    if (
      this.retreatT < 0 && this.ph.retreat && !reducedMotion &&
      this.retreatPts && this.retreatMat && hasThrow &&
      this.santaStage === 'throw' && tRel >= SANTA_THROW_CLIP
    ) {
      this.retreatT = 0;
      this.retreatPaused = false;
      this.retreatHoldDone = false;
    }
    let retreatBlend = 0;
    if (this.retreatT >= 0) {
      if (!this.retreatPaused) {
        this.retreatT = Math.min(SANTA_RETREAT_CLIP, this.retreatT + dt);
        if (!this.retreatHoldDone && this.retreatT >= SANTA_RETREAT_HOLD_T) {
          this.retreatT = SANTA_RETREAT_HOLD_T;
          this.retreatHoldDone = true;
          this.openRetreatDialog();
        }
      }
      retreatBlend = clamp01(this.retreatT / SANTA_XFADE);
    }
    // —— 驯鹿转身：退场末帧停稳即换上转身层首帧（与旧鹿同位站定姿，无缝替身），
    // 静一拍后自动播一次，播完停在朝左站定姿 ——
    if (this.retreatT >= SANTA_RETREAT_CLIP && this.turnPts && this.turnMat && this.ph.retreat && !reducedMotion) {
      this.retreatSettledT += dt;
      if (this.turnT < 0) {
        this.turnT = 0;
      } else if (this.retreatSettledT >= SANTA_TURN_DELAY) {
        this.turnT = Math.min(SANTA_TURN_CLIP, this.turnT + dt);
      }
    }
    // —— 起飞撤离：转身末帧站定后静一拍自动接播整帧层（0.2s 交叉淡化接管退场+转身旧层）——
    let takeoffCover = 0;
    if (this.takeoffT >= 0) {
      this.takeoffT += dt;
      takeoffCover = clamp01(this.takeoffT / SANTA_TAKEOFF_XFADE);
    } else if (
      this.retreatT >= SANTA_RETREAT_CLIP && this.turnT >= SANTA_TURN_CLIP &&
      this.takeoffPts && this.takeoffMat && this.ph.retreat && !reducedMotion
    ) {
      this.takeoffWaitT += dt;
      if (this.takeoffWaitT >= SANTA_TAKEOFF_DELAY) {
        this.takeoffT = 0;
        this.takeoffWaitT = 0;
      }
    }
    this.pumpSantaReturn(dt, breathe);
    if (this.santaLanded) {
      // 站定后整体辉光轻微呼吸，队形保持采样原位不再动；衔接段开始后随交叉淡化退场
      u.uGlow.value = breathe * (1 - xf);
      if (this.santaPoolMat) {
        const poolFc = this.santaT >= SANTA_STOP_T ? Math.max(fc, SANTA_TOUCH + 0.6) : fc;
        this.santaPoolMat.uniforms.uI.value =
          Math.min(1, (poolFc - SANTA_TOUCH) / 0.6) * (1 - takeoffCover) * this.returnPool;
      }
    } else {
      u.uGlow.value = Math.min(1, fc / 0.35);
    }
    // —— 施法段（2-2）：铺满施法积雪时长（紫 5s / 粉 1.5+5s）；天然 3.2s 短于阶段时按最接近的
    // 整数圈循环播放（每圈速度微调），final 停驻末帧；交棒第三部分时交叉淡出；
    // 旧抛礼物层在施法层接管期间淡出隐藏（castCover→1） ——
    const castM = this.magic;
    const hasCast = !!this.castPts && !!this.castMat;
    let castShow = false;
    let castT = 0;
    let castGlow = 0;
    let castCover = 0;
    if (hasCast) {
      if (this.castState === 'cast' && castM && castM.choice !== 'keep') {
        const d2 = castM.choice === 'pink' ? MAGIC_PINK_SKY_T + MAGIC_SNOW_T : MAGIC_SNOW_T;
        const casting = castM.stage === 'transform';
        const mt = casting ? castM.t - SANTA_PART1_CLIP : d2;
        if (mt >= 0) {
          const cover = clamp01(mt / SANTA_XFADE);
          castShow = true;
          if (casting) {
            const loops = Math.max(1, Math.round(d2 / SANTA_PART2_CLIP));
            castT = ((mt / d2) * loops * SANTA_PART2_CLIP) % SANTA_PART2_CLIP;
          } else {
            castT = SANTA_PART2_CLIP;
          }
          castCover = cover;
          castGlow = cover * (castM.stage === 'final' || mt >= d2 ? breathe : 1);
        }
      } else if (this.castState === 'stay') {
        castShow = true;
        castT = SANTA_PART2_CLIP;
        castGlow = breathe;
        castCover = 1;
      } else if (this.castState === 'fade') {
        const fp = clamp01(this.castFadeT / SANTA_XFADE);
        castShow = true;
        castT = SANTA_PART2_CLIP;
        castGlow = (1 - fp) * breathe;
        castCover = 1 - fp;
      }
    }
    // —— 抛礼物衔接段：源片 1× 时间戳硬切；前 SANTA_XFADE 秒与旧末帧交叉淡化 ——
    if (hasThrow && this.throwMat && tRel >= 0) {
      const tpts = this.throwPts!;
      let tCur = tpts.length - 1;
      for (let i = 0; i < tpts.length - 1; i++) {
        if (tRel < SANTA_THROW_T[i + 1]) {
          tCur = i;
          break;
        }
      }
      for (let i = 0; i < tpts.length; i++) tpts[i].visible = i === tCur;
      const castHold =
        !!this.magic && this.santaStage === 'talk' && tRel >= SANTA_THROW_CAST_HOLD_T - 1e-4;
      const base = tRel >= SANTA_THROW_CLIP || castHold ? breathe : 1;
      const returnHide = this.returnT >= 0 ? 1 : 0;
      this.throwMat.uniforms.uGlow.value =
        xf * base * (1 - castCover) * (1 - retreatBlend) * (1 - returnHide);
      if (retreatBlend >= 1 || returnHide >= 1) for (let i = 0; i < tpts.length; i++) tpts[i].visible = false;
      if (this.throwGiftArts && this.throwGifts) {
        // 锚点与背面判定在世界空间算：先把 yaw/pitch 的最新矩阵同步到 spin
        this.spin.updateWorldMatrix(true, false);
        this.camera.updateMatrixWorld();
        const mw = this.spin.matrixWorld.elements;
        const k = g.scale.x;
        const cam = this.camera.position;
        const aspect = this.camera.aspect;
        const tanHalf = Math.tan(((this.camera.fov * 0.5) * Math.PI) / 180);
        for (const inst of this.throwGifts) {
          inst.pts.visible = false;
          if (inst.fx) inst.fx.group.visible = false;
          inst.shown = false;
          inst.hoverDist = Infinity;
          inst.hitOk = false;
        }
        for (const inst of this.throwGifts) {
          const def = inst.def;
          const arts = this.throwGiftArts.get(def.art);
          if (!arts) continue;
          if (inst.phase !== 'idle') {
            if (inst.phase !== 'gone') this.pumpOpeningGift(inst, dt);
            continue;
          }
          // 藏在凝实星冠里的最后一只互动礼盒不挂树显示，点击炸星时由 releaseStarGift 放出
          if (def.key === this.starGiftKey) continue;
          const t0 = def.t0;
          if (tRel < t0) continue;
          // 选画风帧：源片该画风有独立点组的帧里取离当前时间线最近的一帧
          let q = arts[0];
          let best = Infinity;
          for (const a of arts) {
            const d = Math.abs(a.frame - tCur);
            if (d < best) {
              best = d;
              q = a;
            }
          }
          let st = this.giftAnim.get(def.key);
          // 落点：高度定半径（按分层树裙真实外形），方位角未落地前按当前 yaw 反算成 spin 局部角，
          // 使世界方位角恒为 def.az（不随树自转漂移）；落地瞬间冻结局部锚点，此后随树刚体旋转
          const uH = clamp01((TIP_Y - def.y) / HEIGHT);
          const r = surfaceRadius(uH) * TREE_GIFT_R;
          if (!st) {
            if (def.fly) {
              // 脱手点 = 圣诞老人手袋口（世界坐标，各礼盒按实例键加一点确定性错位避免同点出发）
              st = {
                p0: new THREE.Vector3(
                  g.position.x + k * (SANTA_GIFT_REL_X + def.jx * 1.2),
                  g.position.y + k * (SANTA_GIFT_REL_Y + def.jy * 1.0),
                  g.position.z,
                ),
                anchor: null,
              };
            } else {
              // 树面直接出现的礼盒：出生即钉在树冠锚点上（按出生时 yaw 对齐 def.az），随树旋转
              const ang = def.az - this.yaw;
              st = {
                p0: new THREE.Vector3(),
                anchor: new THREE.Vector3(r * Math.sin(ang), def.y, r * Math.cos(ang)),
              };
            }
            this.giftAnim.set(def.key, st);
          }
          let lx: number;
          let ly: number;
          let lz: number;
          if (st.anchor) {
            lx = st.anchor.x;
            ly = st.anchor.y;
            lz = st.anchor.z;
          } else {
            const ang = def.az - this.yaw;
            lx = r * Math.sin(ang);
            ly = def.y;
            lz = r * Math.cos(ang);
          }
          const s = def.fly ? clamp01((tRel - t0) / SANTA_GIFT_FLY) : 1;
          if (def.fly && !st.anchor && s >= 1) st.anchor = new THREE.Vector3(lx, ly, lz);
          // spin 局部 → 世界（含 world 俯仰）
          const tx = mw[0] * lx + mw[4] * ly + mw[8] * lz + mw[12];
          const ty = mw[1] * lx + mw[5] * ly + mw[9] * lz + mw[13];
          const tz = mw[2] * lx + mw[6] * ly + mw[10] * lz + mw[14];
          let wx: number;
          let wy: number;
          let wz: number;
          if (s >= 1) {
            wx = tx;
            wy = ty;
            wz = tz;
          } else {
            // 三次贝塞尔：起手沿脱手→落点弦向（左上），c1 取弦向 30%，c2 在落点右侧水平处，
            // 末段从右向左水平滑入树上；进度二次 ease-out 减速到位
            const dx = tx - st.p0.x;
            const dy = ty - st.p0.y;
            const dz = tz - st.p0.z;
            const L = Math.hypot(dx, dy) || 1e-3;
            const c1x = st.p0.x + dx * 0.3;
            const c1y = st.p0.y + dy * 0.3;
            const c1z = st.p0.z + dz * 0.3;
            const c2x = tx + 0.25 * L;
            const c2y = ty;
            const c2z = tz;
            const uu = 1 - (1 - s) * (1 - s);
            const a = 1 - uu;
            const w0 = a * a * a;
            const w1 = 3 * a * a * uu;
            const w2 = 3 * a * uu * uu;
            const w3 = uu * uu * uu;
            wx = w0 * st.p0.x + w1 * c1x + w2 * c2x + w3 * tx;
            wy = w0 * st.p0.y + w1 * c1y + w2 * c2y + w3 * ty;
            wz = w0 * st.p0.z + w1 * c1z + w2 * c2z + w3 * tz;
          }
          // 组内局部 px 偏移：把该帧礼盒质心对到目标世界位置（y 向上，缩放由 santaGroup 承担）
          if (inst.pts.geometry !== q.geo) inst.pts.geometry = q.geo;
          const hx = (wx - g.position.x) / k;
          const hy = (wy - g.position.y) / k;
          const hz = (wz - g.position.z) / k;
          inst.home.set(hx, hy, hz);
          inst.pts.position.set(-q.cx, -q.cy, 0);
          // 点击摇晃：绕视觉中心的小幅摆动 + 位移，1~3 次逐级加重，指数衰减
          inst.shakeAge += dt;
          let shX = 0;
          let shY = 0;
          let shRot = 0;
          let shScale = 1;
          if (inst.shakeLevel > 0 && inst.shakeAge < 1.3) {
            const env = Math.exp(-inst.shakeAge * 4.8);
            const lv = inst.shakeLevel;
            const wave = Math.sin(inst.shakeAge * 36);
            shX = wave * env * lv * 18;
            shY = Math.abs(wave) * env * lv * 3;
            shRot = Math.sin(inst.shakeAge * 32 + 0.35) * env * lv * 0.048;
            shScale = 1 + Math.sin(inst.shakeAge * 36) * env * lv * 0.018;
          }
          const snowCur = def.key === this.snowDropKey ? this.snowGiftLoad : 0;
          inst.mat.uniforms.uSnowCap.value = snowCur;
          if (inst.fx) {
            inst.fx.beamMat.uniforms.uSnowCutY.value =
              snowCur > 0 ? 1.2 - Math.pow(snowCur, 0.55) * 1.3 : 1.2;
          }
          // 积雪压落：雪量越大礼盒越往下滑并轻微倾斜，整个过程都带轻微摇晃
          const snowEase = snowCur * snowCur * (3 - 2 * snowCur);
          const shiver = Math.pow(snowCur, 0.6);
          let snowY = 0;
          let snowRot = 0;
          if (snowCur > 0) {
            const tremble = Math.sin(this.t * 16.5 + def.key * 1.9) * 1.5 * shiver;
            snowY = -(snowEase * GIFT_SNOW_SAG + tremble);
            snowRot =
              (def.key % 2 ? 1 : -1) * snowEase * GIFT_SNOW_TILT +
              Math.sin(this.t * 12.5 + def.key * 1.7) * 0.03 * shiver;
          }
          inst.pivot.position.set(hx + shX, hy + shY + snowY, hz);
          inst.pivot.rotation.set(0, 0, shRot + snowRot);
          inst.pivot.scale.setScalar(shScale);
          // 落树后按锚点在树正面/背面做淡入淡出（背面淡出，正面全亮）
          let fade = 1;
          if (st.anchor) {
            const ax = mw[4] * ly + mw[12];
            const az2 = mw[6] * ly + mw[14];
            const rx = wx - ax;
            const rz = wz - az2;
            const vx = cam.x - ax;
            const vz = cam.z - az2;
            const den = Math.hypot(rx, rz) * Math.hypot(vx, vz) || 1;
            fade = smooth(-0.1, 0.1, (rx * vx + rz * vz) / den);
          }
          // 树面直接出现的礼盒淡入：前快后缓的 ease-out。淡入是预乘 alpha 叠在亮白雪树上，
          // 小不透明度时压在雪上几乎看不出、悬在树廓外暗天空上却已可见；曲线若前段太缓，
          // 骑在树廓斜边上的礼盒会出现一侧先亮另一侧慢半拍的分界感，故让前 ~0.15s 快速抬过可辨阈值
          const ap = clamp01((tRel - t0) / SANTA_TREE_FADE);
          const appear = def.fly ? 1 : 1 - Math.pow(1 - ap, 4);
          const baseGlow = xf * base * fade * appear;
          inst.baseGlow = baseGlow;
          inst.shown = true;
          inst.mat.uniforms.uGlow.value = baseGlow;
          // 转到树后/尚未淡入的礼盒直接隐藏（预乘 alpha 混合时避免留下黑色剪影）
          const lit = baseGlow > 0.002;
          inst.pts.visible = lit;
          if (inst.fx) {
            // 射线组以礼盒世界中心为原点（不能复用礼盒点组位置——那里额外扣了
            // 画风帧质心 q.cx/cy）；整体绕相机朝向做公告板，光束才始终正对镜头
            inst.fx.group.position.set(hx + shX, hy + shY + snowY, hz);
            inst.fx.group.quaternion.copy(this.camera.quaternion);
            inst.fx.group.visible = lit;
            if (appear > 0.55 && fade > 0.55 && xf * base > 0.5) {
              const ndc = this.giftNdc.set(wx, wy, wz).project(this.camera);
              const camDist = Math.hypot(wx - cam.x, wy - cam.y, wz - cam.z) || 1;
              const ndcR = 0.36 / (tanHalf * camDist);
              inst.ndcX = ndc.x;
              inst.ndcY = ndc.y;
              inst.ndcR = ndcR;
              inst.hitOk = ndc.z < 1;
              if (this.pointerOn) {
                const dx = (ndc.x - this.pointerNdcX) * aspect;
                const dy = ndc.y - this.pointerNdcY;
                const d = Math.hypot(dx, dy);
                if (d < ndcR) inst.hoverDist = d / ndcR;
              }
            } else {
              inst.hitOk = false;
            }
          }
        }
        // 悬停判定：取屏幕距离最近的一只互动礼盒；光环呼吸闪烁，悬停时本体+光环提亮、微胀
        let hoverInst: ThrowGiftInst | null = null;
        if (this.pointerOn) {
          for (const inst of this.throwGifts) {
            if (!inst.fx || !inst.shown || inst.hoverDist === Infinity) continue;
            if (!hoverInst || inst.hoverDist < hoverInst.hoverDist) hoverInst = inst;
          }
        }
        for (const inst of this.throwGifts) {
          if (!inst.fx) continue;
          const target = inst === hoverInst ? 1 : 0;
          inst.hover += (target - inst.hover) * Math.min(1, dt * 10);
          const h = inst.hover;
          if (!inst.shown) {
            // 掉落/打开中的礼盒由 pumpOpeningGift 接管，不要在这里把它的光和光束清掉
            if (inst.phase === 'idle') {
              inst.fx.group.visible = false;
              inst.mat.uniforms.uGlow.value = 0;
              inst.fx.beamMat.uniforms.uGlow.value = 0;
            }
            continue;
          }
          const phase = this.t * 2.1 + inst.def.key * 1.7;
          const breath = 0.72 + 0.28 * Math.sin(phase);
          // 本体提亮+略放大，光束整体随呼吸忽明忽暗，悬停时再拔高一档
          inst.mat.uniforms.uGlow.value = inst.baseGlow * 1.26 * (1 + 0.42 * h);
          const fxGlow = inst.baseGlow * breath * (1 + 0.95 * h);
          inst.fx.beamMat.uniforms.uGlow.value = fxGlow;
          const fs = 1 + 0.055 * Math.sin(phase) + 0.09 * h;
          inst.fx.group.scale.setScalar(fs);
        }
        this.setGiftCursor(hoverInst !== null);
      }
    }
    // —— 施法层（2-2）帧显示与辉光：按 SANTA_CAST_T 硬切，末帧停驻做呼吸 ——
    if (this.castPts && this.castMat) {
      const cpts = this.castPts;
      if (castShow && castGlow > 0.001) {
        let cCur = cpts.length - 1;
        const tn = Math.min(cpts.length, SANTA_CAST_T.length);
        for (let i = 0; i < tn - 1; i++) {
          if (castT < SANTA_CAST_T[i + 1]) {
            cCur = i;
            break;
          }
        }
        for (let i = 0; i < cpts.length; i++) cpts[i].visible = i === cCur;
        this.castMat.uniforms.uGlow.value = castGlow;
      } else {
        for (const p of cpts) p.visible = false;
        this.castMat.uniforms.uGlow.value = 0;
      }
    }
    // —— 阶段六退场层：按 SANTA_RETREAT_T 硬切，0.55s 停关键帧等点击，末帧呼吸停驻 ——
    if (this.retreatPts && this.retreatMat) {
      const rpts = this.retreatPts;
      if (this.retreatT >= 0) {
        const rt = this.retreatT;
        let rCur = rpts.length - 1;
        const rn = Math.min(rpts.length, SANTA_RETREAT_T.length);
        for (let i = 0; i < rn - 1; i++) {
          if (rt < SANTA_RETREAT_T[i + 1]) {
            rCur = i;
            break;
          }
        }
        for (let i = 0; i < rpts.length; i++) rpts[i].visible = i === rCur && takeoffCover < 1;
        const settled = rt >= SANTA_RETREAT_CLIP ||
          (this.retreatPaused && rt >= SANTA_RETREAT_HOLD_T);
        this.retreatMat.uniforms.uGlow.value =
          clamp01(rt / SANTA_XFADE) * (settled ? breathe : 1) * (1 - takeoffCover);
      } else {
        for (const p of rpts) p.visible = false;
        this.retreatMat.uniforms.uGlow.value = 0;
      }
    }
    // —— 驯鹿转身层：按 SANTA_TURN_T 硬切，末帧朝左站定后随静止层一起呼吸停驻 ——
    if (this.turnPts && this.turnMat) {
      const tpts = this.turnPts;
      if (this.turnT >= 0 && this.retreatT >= 0) {
        const tt = this.turnT;
        let tCur = tpts.length - 1;
        const tn = Math.min(tpts.length, SANTA_TURN_T.length);
        for (let i = 0; i < tn - 1; i++) {
          if (tt < SANTA_TURN_T[i + 1]) {
            tCur = i;
            break;
          }
        }
        for (let i = 0; i < tpts.length; i++) tpts[i].visible = i === tCur && takeoffCover < 1;
        this.turnMat.uniforms.uGlow.value = breathe * (1 - takeoffCover);
      } else {
        for (const p of tpts) p.visible = false;
        this.turnMat.uniforms.uGlow.value = 0;
      }
    }
    // —— 起飞撤离层：整帧画面（圣诞老人+雪橇+双鹿+缰绳）按 SANTA_TAKEOFF_T 硬切接管旧层；
    // 雪橇翻转完成后整组缓入加速沿弧线朝屏幕左上角飞出（源片升空帧照常播放），近角淡出 ——
    if (this.takeoffPts && this.takeoffMat && this.takeoffGroup) {
      const kpts = this.takeoffPts;
      const tg = this.takeoffGroup;
      if (this.takeoffT >= 0) {
        const tot = this.takeoffT;
        let kCur = kpts.length - 1;
        if (tot < SANTA_TAKEOFF_CLIP) {
          const kn = Math.min(kpts.length, SANTA_TAKEOFF_T.length);
          for (let i = 0; i < kn - 1; i++) {
            if (tot < SANTA_TAKEOFF_T[i + 1]) {
              kCur = i;
              break;
            }
          }
        }
        const cover = clamp01(tot / SANTA_TAKEOFF_XFADE);
        let kglow = cover;
        let ox = 0;
        let oy = 0;
        if (tot > SANTA_TAKEOFF_MOVE_T0) {
          const u = Math.min(1, (tot - SANTA_TAKEOFF_MOVE_T0) / SANTA_TAKEOFF_MOVE_T);
          const s = u * u; // 缓入、持续加速
          ox = SANTA_TAKEOFF_MOVE_X * s;
          oy = SANTA_TAKEOFF_MOVE_Y * Math.pow(s, SANTA_TAKEOFF_MOVE_CURVE);
          kglow = u >= 1 ? 0 : cover * (1 - smooth(0.64, 0.9, u));
        }
        for (let i = 0; i < kpts.length; i++) kpts[i].visible = i === kCur && kglow > 0.001;
        tg.position.set(ox, oy, 0);
        this.takeoffMat.uniforms.uGlow.value = kglow;
        // 「拜拜」气泡：雪橇掉头完成后弹出，帽顶锚点随组偏移飞行，透明度与雪橇淡出同步
        let byeAlpha = 0;
        if (tot >= SANTA_TAKEOFF_BYE_T && this.santaGroup) {
          const u = Math.min(1, Math.max(0, (tot - SANTA_TAKEOFF_MOVE_T0) / SANTA_TAKEOFF_MOVE_T));
          const pop = clamp01((tot - SANTA_TAKEOFF_BYE_T) / SANTA_TAKEOFF_BYE_IN);
          byeAlpha = pop * (1 - smooth(0.64, 0.9, u));
          if (byeAlpha > 0.001) {
            if (!this.farewellHandle) this.farewellHandle = showSantaFarewell(SANTA_TAKEOFF_BYE_TEXT);
            const a = SANTA_TAKEOFF_ANCHOR[kCur];
            this.dialogAnchor.set(a[0] + ox - SANTA_AX, SANTA_AY - a[1] + oy + 14, 0);
            this.santaGroup.updateWorldMatrix(true, false);
            this.camera.updateMatrixWorld();
            this.santaGroup.localToWorld(this.dialogAnchor);
            this.dialogAnchor.project(this.camera);
            this.farewellHandle.update(
              (this.dialogAnchor.x * 0.5 + 0.5) * window.innerWidth,
              (-this.dialogAnchor.y * 0.5 + 0.5) * window.innerHeight,
              byeAlpha,
            );
          }
        }
        if (byeAlpha <= 0.001 && !this.returnBubbleOn) this.dismissFarewell();
      } else {
        for (const p of kpts) p.visible = false;
        this.takeoffMat.uniforms.uGlow.value = 0;
        tg.position.set(0, 0, 0);
        if (!this.returnBubbleOn) this.dismissFarewell();
      }
    }
    this.pumpRewardQueue();
    if (
      !this.santaReturned &&
      !this.rewardHandle?.open &&
      this.rewardQueue.length === 0 &&
      this.allInteractiveGiftsOpened()
    ) this.startSantaReturn();
  }

  private poofBurst(): void {
    const L = this.santaLand;
    if (!L) return;
    const k = this.santaGroup?.scale.x ?? SANTA_PX2W;
    for (let n = 0; n < 120; n++) {
      const i = this.poofHead;
      this.poofHead = (this.poofHead + 1) % POOF_POOL;
      // 沿橇底跑刀一线扬雪（末帧橇体在画布 x 287..560）
      this.poofPos[i * 3] = L.x + range(-433, -160) * k;
      this.poofPos[i * 3 + 1] = BASE_Y + 0.06;
      this.poofPos[i * 3 + 2] = SANTA_Z + range(-0.5, 0.5);
      this.poofVel[i * 3] = range(-1.3, 1.3);
      this.poofVel[i * 3 + 1] = range(0.9, 2.0);
      this.poofVel[i * 3 + 2] = range(-0.5, 0.5);
      this.poofLife[i] = 1;
      this.poofSpan[i] = range(0.7, 1.3);
    }
    if (this.poofA) this.poofA.needsUpdate = true;
    const attr = this.poofGeo?.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (attr) attr.needsUpdate = true;
  }

  private pumpPoof(dt: number): void {
    if (!this.poofA) return;
    let dirty = false;
    for (let i = 0; i < POOF_POOL; i++) {
      if (this.poofLife[i] <= 0) continue;
      dirty = true;
      this.poofLife[i] -= dt / this.poofSpan[i];
      const li = Math.max(0, this.poofLife[i]);
      this.poofVel[i * 3 + 1] -= 2.4 * dt;
      this.poofPos[i * 3] += this.poofVel[i * 3] * dt;
      this.poofPos[i * 3 + 1] += this.poofVel[i * 3 + 1] * dt;
      this.poofPos[i * 3 + 2] += this.poofVel[i * 3 + 2] * dt;
      this.poofA.array[i] = li > 0 ? li * li * 0.5 : 0;
      if (li <= 0) this.poofLife[i] = 0;
    }
    if (dirty) {
      this.poofA.needsUpdate = true;
      const attr = this.poofGeo?.getAttribute('position') as THREE.BufferAttribute | undefined;
      if (attr) attr.needsUpdate = true;
    }
  }

  private pumpCastSpark(dt: number): void {
    if (!this.castSparkA || !this.castSparkHue) return;
    const m = this.magic;
    const g = this.santaGroup;
    if (
      g && m && m.choice !== 'keep' && m.stage === 'transform' &&
      this.castState === 'cast'
    ) {
      const d2 = m.choice === 'pink' ? MAGIC_PINK_SKY_T + MAGIC_SNOW_T : MAGIC_SNOW_T;
      const mt = m.t - SANTA_PART1_CLIP;
      if (mt >= 0 && mt < d2) {
        // 发射口跟施法帧的手位一致（硬切，与低帧率源片节奏相同）
        const loops = Math.max(1, Math.round(d2 / SANTA_PART2_CLIP));
        const castT = ((mt / d2) * loops * SANTA_PART2_CLIP) % SANTA_PART2_CLIP;
        let hi = CAST_HAND_PX.length - 1;
        for (let i = 0; i < CAST_HAND_PX.length - 1; i++) {
          if (castT < SANTA_CAST_T[i + 1]) {
            hi = i;
            break;
          }
        }
        const k = g.scale.x;
        const handX = g.position.x + CAST_HAND_PX[hi][0] * k;
        const handY = g.position.y + CAST_HAND_PX[hi][1] * k;
        const handZ = g.position.z + 0.12;
        // 与施法层同进同出：淡入完成才满速喷射，积雪收尾 0.2s 收束避免硬停
        const rate = 95 * clamp01(mt / SANTA_XFADE) * clamp01((d2 - mt) / 0.2);
        this.castSparkAccum += rate * dt;
        const n = Math.floor(this.castSparkAccum);
        if (n > 0) {
          this.castSparkAccum -= n;
          const posArr = this.castSparkPos;
          const velArr = this.castSparkVel;
          const hueArr = this.castSparkHue.array as Float32Array;
          for (let s = 0; s < n; s++) {
            const i = this.castSparkHead;
            this.castSparkHead = (this.castSparkHead + 1) % CAST_SPARK_POOL;
            posArr[i * 3] = handX + range(-0.05, 0.05);
            posArr[i * 3 + 1] = handY + range(-0.05, 0.05);
            posArr[i * 3 + 2] = handZ + range(-0.12, 0.12);
            // 左上为主的扇形喷射，速度差拉开前后层次
            const ang = 2.42 + range(-0.42, 0.42);
            const spd = range(0.85, 2.6);
            velArr[i * 3] = Math.cos(ang) * spd;
            velArr[i * 3 + 1] = Math.sin(ang) * spd;
            velArr[i * 3 + 2] = range(-0.28, 0.3);
            this.castSparkLife[i] = 1;
            this.castSparkSpan[i] = range(1.2, 2.7);
            hueArr[i] = (i * 0.618 + this.t * 0.21 + range(0, 0.08)) % 1;
          }
          this.castSparkHue.needsUpdate = true;
          const pattr = this.castSparkGeo?.getAttribute('position') as THREE.BufferAttribute | undefined;
          if (pattr) pattr.needsUpdate = true;
        }
      }
    }
    // 积分/淡出：喷射停止后已有粒子继续向左上飘并自然消散
    let dirty = false;
    const A = this.castSparkA.array as Float32Array;
    for (let i = 0; i < CAST_SPARK_POOL; i++) {
      if (this.castSparkLife[i] <= 0) continue;
      dirty = true;
      this.castSparkLife[i] -= dt / this.castSparkSpan[i];
      const li = this.castSparkLife[i];
      if (li <= 0) {
        this.castSparkLife[i] = 0;
        A[i] = 0;
        continue;
      }
      const p = i * 3;
      const drag = Math.exp(-0.42 * dt);
      const px = this.castSparkPos[p];
      const py = this.castSparkPos[p + 1];
      this.castSparkVel[p] *= drag;
      this.castSparkVel[p + 1] = this.castSparkVel[p + 1] * drag + 0.3 * dt;
      this.castSparkVel[p + 2] *= drag;
      // 横向卷曲湍流，让粒子流沿途像烟一样向两侧蔓延
      this.castSparkVel[p] += Math.sin(py * 1.6 + this.t * 1.9 + i * 0.7) * 0.45 * dt;
      this.castSparkVel[p + 1] += Math.cos(px * 1.2 + this.t * 1.6 + i * 1.3) * 0.38 * dt;
      this.castSparkPos[p] += this.castSparkVel[p] * dt;
      this.castSparkPos[p + 1] += this.castSparkVel[p + 1] * dt;
      this.castSparkPos[p + 2] += this.castSparkVel[p + 2] * dt;
      const age = 1 - li;
      const fadeIn = Math.min(1, age / 0.1);
      const tw = 0.72 + 0.28 * Math.sin(this.t * 6.0 + i * 2.1 + age * 8.0);
      A[i] = fadeIn * Math.pow(li, 1.35) * tw * 0.95;
    }
    if (dirty) {
      this.castSparkA.needsUpdate = true;
      const pattr = this.castSparkGeo?.getAttribute('position') as THREE.BufferAttribute | undefined;
      if (pattr) pattr.needsUpdate = true;
    }
  }

  private pumpIntro(dt: number): void {
    const t = (this.introT += dt);
    const beam = Math.min(1.6, Math.max(0, (t - T_BEAD0) / (T_BEAD1 - T_BEAD0)));
    this.uBeam.value = beam;
    // 第一颗灯珠暖起来之前，屏幕上什么都没有
    this.uLit.value = smooth(T_BEAD0 - 0.1, T_BEAD0 + 0.35, t);

    // 当前灯珠的位置：树局部空间给针叶/灯串，绕 Y 转一圈后给雪花和远景
    bulbAt(Math.min(1, beam), this.spotLocal);
    this.uSpot.value.copy(this.spotLocal);
    const c = Math.cos(this.yaw);
    const s = Math.sin(this.yaw);
    this.uSpotW.value.set(
      this.spotLocal.x * c + this.spotLocal.z * s,
      this.spotLocal.y + this.world.position.y,
      -this.spotLocal.x * s + this.spotLocal.z * c,
    );
    this.uSpotI.value = smooth(T_BEAD0, T_BEAD0 + 0.3, t) * (1 - smooth(T_BEAD1, T_BEAD1 + 0.8, t));
    // 灯珠在屏幕上的位置：用它点亮附近那一片夜空，让飘雪有背景可看
    this.spotNdc.copy(this.uSpotW.value).project(this.camera);
    this.uSpotUv.value.set(this.spotNdc.x * 0.5 + 0.5, this.spotNdc.y * 0.5 + 0.5);

    // 星面上的光跟着当前灯珠走：从星心指向灯珠的向量投到星面上就是屏幕方向，
    // 灯珠在左侧时星的左边更亮，灯珠绕到右边去，原来那侧就暗回去
    const dq = this.sweepD.copy(this.uSpotW.value).sub(this.star.position);
    this.sweepQ.copy(this.star.quaternion).invert();
    dq.applyQuaternion(this.sweepQ);
    // 灯珠快到顶时几乎就在星正下方，横向分量略做强调，左右的明暗摆动才读得出来
    const tx = -dq.y * 1.8;
    const ty = dq.x;
    const tl = Math.hypot(tx, ty) || 1;
    // 灯珠约 0.36s 绕树一圈，方向做低通让星面的摆动柔和地跟、不抖
    const sk = 1 - Math.exp(-dt * 12);
    const sd = this.uSweepDir.value;
    sd.x += (tx / tl - sd.x) * sk;
    sd.y += (ty / tl - sd.y) * sk;
    sd.normalize();
    // 方向光等灯珠爬近树冠才出现（太早的话星隔着半棵树就开始左右明暗），点亮完成后收掉，
    // 让星核最终整体亮起来
    this.uSweepI.value = smooth(0.72, 0.9, beam) * (1 - smooth(T_STAR + 0.05, T_STAR + 0.55, t));

    // 星冠：实体星核从出场第一帧就挂在树顶，只是暗着；灯珠爬近树冠才开始把它焐热，
    // 最顶一颗到位时正式点亮。星爆后实体在 0.12s 内退干净，粒子从那之后才接上，两者不交叠
    this.uIgnite.value = smooth(T_STAR - 0.7, T_STAR + 0.2, t);
    // 引爆前约 0.6s 的蓄力：亮度脉动越来越快、越来越猛，峰值冲破辉光阈值冒白，
    // 星核也跟着一鼓一鼓地胀，「完全点亮」到「炸开」之间才有攒劲的张力而不是干等
    const px = clamp01((t - (T_STAR + 0.25)) / (T_BURST - (T_STAR + 0.25)));
    this.chargeA = px * px * (3 - 2 * px);
    this.chargePhase = Math.PI * 2 * (0.9 * px + 1.3 * px * px);
    const charge = 1 + this.chargeA * 0.32 * (0.5 + 0.5 * Math.sin(this.chargePhase));
    this.uSolid.value = (1 - smooth(T_BURST, T_BURST + 0.12, t)) * charge;
    // 星核改用凝实五角星后，粒子层点亮时随蓄力显形；引爆后与点击炸开一样满亮
    this.uSolid.value = t < T_BURST ? charge : 0;
    this.uStarI.value = t < T_BURST ? smooth(T_STAR - 0.7, T_STAR + 0.2, t) * charge : 1;
    this.uBurstT.value = t >= T_BURST ? t - T_BURST : 99;

    const fd = t - T_BURST;
    // 星爆只保留与点击凝实五角星一致的效果，不再叠全屏闪光；球面波仍用于仪式中点亮树身与雪景
    this.uFlash.value = 0;
    // 波前半径：约 0.55s 漫过整棵树，1.3s 推到最远的散景
    this.uWave.value = fd <= 0 ? -6 : 46 * Math.pow(Math.min(1, fd / 1.3), 2);
    this.uReveal.value = smooth(T_BURST, T_BURST + 0.9, t);
    this.spinGate = smooth(T_BURST + 0.35, T_BURST + 1.25, t);
    // 星核引爆的同时就允许积雪（调试期把起点提前到引爆，正式版会挪回仪式放完），
    // 实际开始积还要等过 SNOW_DELAY
    if (t >= T_BURST) {
      this.snowOn = true;
      this.snowGateT = this.t;
    }

    if (t >= T_END) {
      this.introOn = false;
      this.uBeam.value = 1.6;
      this.uSpotI.value = 0;
      this.uLit.value = 1;
      this.uWave.value = 99;
      this.uReveal.value = 1;
      this.uStarI.value = 1;
      this.uSolid.value = 0;
      this.uIgnite.value = 1;
      this.uSweepI.value = 0;
      this.chargeA = 0;
      this.uBurstT.value = 99;
      this.uFlash.value = 0;
      this.spinGate = 1;
    }
  }

  dispose(): void {
    this.setGiftCursor(false);
    this.setStarCursor(false);
    window.removeEventListener('pointerdown', this.onGiftPointerDown);
    window.removeEventListener('pointerup', this.onGiftPointerUp);
    window.removeEventListener('pointercancel', this.onGiftPointerCancel);
    this.press = undefined;
    this.magic = null;
    this.dismissGiftReward();
    this.dismissSantaDialog();
    this.dismissFarewell();
    this.panel?.remove();
    this.panelTip?.remove();
    for (const o of this.owned) o.dispose();
    this.owned.length = 0;
    this.scene.clear();
  }
}

export const christmasTree9: ParticleScene = {
  meta: {
    id: 'tree9',
    title: '圣诞树 09',
    subtitle: '暗夜荧光 · 灯串与飘雪',
    accent: '#5fe3a1',
    hint: '按住拖动可以旋转 · 移动鼠标画面会跟着动',
    hintTouch: '按住拖动可以旋转 · 画面会跟着手指走',
    intro: 0,
  },
  create: (q) => new TreeInstance(q),
};
