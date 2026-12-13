// tree3.ts（圣诞树 03）的副本。03 已冻结；04 为当前调参落点。
// 03 带来的：星核引爆后树冠逐渐积雪（调试期提前了起点），约 30 秒积满；
// 转速超过甩雪门槛才算打断积雪，甩雪时会把已积的雪甩掉。
// 编号约定：每验收一版就复制成新文件递增编号，旧文件冻结不再改动。
import * as THREE from 'three';
import { motionOf, reducedMotion, type Quality } from '../core/quality';
import type { FrameCtx, ParticleScene, SceneInstance } from './types';
import { SLEIGH_BELLS, SLEIGH_EDGE, SLEIGH_RIG, SLEIGH_RGB, SLEIGH_SPLIT, SLEIGH_XY } from './sleighData';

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
/** 实体星比满尺寸收两档：出场时它是颗小小的星核，星爆才把星冠推放到满尺寸 */
const STAR_PRE = 0.62;
/** 积雪节奏：从积雪起点到积满用多久 */
const SNOW_SPAN = 5;
/** 积雪延迟：星核引爆后等多久开始积雪、甩雪停下后等多久恢复积雪，两处共用这一个参数 */
const SNOW_DELAY = 0;
// 甩雪：旋转角速度超过 SHED_W0 才离心脱雪（慢拖和自转都甩不动），
// 超出部分每 rad/s 按 SHED_RATE 的速度甩落，每单位雪量抛 SHED_EMIT 颗雪粒。
// 下面这些默认值全部暴露在详情页右下角的调参面板里，可实时修改
const SHED_W0 = 6;
const SHED_RATE = 0.34;
const SHED_EMIT = 8000;
// 池容量要接得住密度上限 15000 时一次全甩的在飞峰值（约 5000+），否则旧粒子会被中途回收
const SHED_POOL = 6000;

// 阶段开关（详情页调参面板可切）：挂在模块作用域，实例销毁重建后仍保留；
// 场景构造时拍快照，所以开关「重进场景才生效」，不打断正在播的画面
const phaseState = { ceremony: false, snow: false, sleigh: true };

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
  uniform float uBeam;
  uniform vec3 uSpot;
  uniform float uSpotI;
  uniform float uReveal;
  uniform float uLit;
  uniform float uWave;
  uniform float uGain;
  uniform float uDark;
  uniform float uSnow;
  varying vec3 vColor;
  varying float vFade;
  varying float vSnow;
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
    vec3 p = position;
    float upness = clamp((p.y + 3.2) / 6.6, 0.0, 1.0);
    float sway = (1.0 - upness) * 0.05 + 0.012;
    float ph = aPhase * 6.283;
    p.x += sin(uTime * 0.75 + ph + p.y * 0.9) * sway * uMotion;
    p.z += cos(uTime * 0.61 + ph * 1.3) * sway * 0.8 * uMotion;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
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

    gl_PointSize = min(aSize * puls * (1.0 + 1.3 * hot + 0.4 * vSnow) * uProj / max(dist, 0.2), 110.0);
    gl_Position = projectionMatrix * mv;

    vColor = aColor * (1.0 - aTwinkle * 0.45 + aTwinkle * 0.9 * tw) * uGain * darkF
           + vec3(1.0, 0.90, 0.76) * hot * 0.6;
    // 按相对相机的距离衰减。用绝对距离的话整棵树会一起变暗，看着就发闷
    vFade = clamp(1.0 - (dist - uRef) * 0.085, 0.6, 1.12);
  }
`;

const SPARK_F = /* glsl */ `
  precision highp float;
  uniform float uBoost;
  varying vec3 vColor;
  varying float vFade;
  varying float vSnow;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r = dot(d, d);
    if (r > 0.25) discard;
    float core = 1.0 - r * 4.0;
    float a = core * core * core;
    a += pow(core, 9.0) * 1.6;
    // 积雪：盖住的针叶压成安静的冷白（uSnow 只挂在树冠材质上，灯串树干不受影响）
    vec3 c = mix(vColor, vec3(0.74, 0.82, 0.93), vSnow * 0.88) * uBoost;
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

/* ---------------- 阶段三：驯鹿车（粒子剪影，不接树的光照 uniform，自成一个体系） ----------------
   点位由 sleigh-team-v2.png 经 OpenCV 采样生成（src/scenes/sleighData.ts），
   每点自带原图颜色：圣诞老人红大衣白胡子、鹿棕身金角、红橇金轨。
   两个刚体（橇+圣诞老人 / 鹿队）各自起伏俯仰、相位错开：拖在后面的橇甩得更凶，
   领头的鹿更稳——相对角度一眼可见，读出"两节车用绳子连着"而不是一块铁板。
   刚体内部依旧不许点间相对位移（否则像水波/丝带扭曲）；形变只允许在语义部件：
   腿绕髋摆动，缰绳两端各随所属刚体、中间按 u 混合并呼吸下垂。
   aGlint: 铃铛闪光强度 */
const SLEIGH_V = /* glsl */ `
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aGlint;
  attribute vec4 aRigA;   // 大腿：髋轴 xy / 落地转角 / 摆幅；小腿：髋轴 xy / 膝 xy；缰绳：u=0 端刚体 / u=1 端刚体 / 0 / 0
  attribute vec4 aRigB;   // 摆相 / 类型（0 普通 1 大腿 2 缰绳 3 小腿）/ 腿:飞行基准角·缰绳:沿绳u / 刚体（1 橇 2 鹿；小腿为落地转角）
  attribute float aRigC;  // 腿：飞行基准角（前腿 +0.9 前伸 / 后腿 −0.9 后蹬），其余点为 0
  attribute vec2 aPose;   // 腿姿态表现值（CPU 每帧从视频关键姿态表插值写回）：x=大腿相对身体角（rad） / y=小腿相对大腿折角（rad）；非腿点为 0
  uniform float uTime;
  uniform float uBound;   // 奔月腾跃相位：路径弹跳时钟（腿姿态已改为查表驱动，与弹跳解耦）
  uniform float uProj;
  uniform float uGallop;
  uniform float uGlow;
  varying vec3 vColor;
  // 雪橇（后车）：拖着甩，俯仰和起伏都比鹿大，相位滞后
  vec2 sleighBody(vec2 p) {
    float ph = uTime * 1.9 - 1.1;
    float ang = sin(ph) * 0.045 * uGallop + sin(uTime * 0.85 - 0.5) * 0.013 * (1.0 - uGallop);
    vec2 c = vec2(-2.42, 0.22);
    vec2 rel = p - c;
    float ca = cos(ang);
    float sa = sin(ang);
    vec2 q = c + vec2(rel.x * ca - rel.y * sa, rel.x * sa + rel.y * ca);
    q.y += sin(ph) * 0.05 * uGallop + sin(uTime * 0.85 - 0.2) * 0.016 * (1.0 - uGallop);
    return q;
  }
  // 鹿队（前车）：领头的更稳，相位在前
  vec2 deerBody(vec2 p) {
    float ang = sin(uTime * 1.9 + 0.9) * 0.028 * uGallop + sin(uTime * 0.85 + 0.35) * 0.011 * (1.0 - uGallop);
    vec2 c = vec2(1.65, -0.07);
    vec2 rel = p - c;
    float ca = cos(ang);
    float sa = sin(ang);
    vec2 q = c + vec2(rel.x * ca - rel.y * sa, rel.x * sa + rel.y * ca);
    q.y += sin(uTime * 1.9 + 0.4) * 0.042 * uGallop + sin(uTime * 0.85 + 0.9) * 0.014 * (1.0 - uGallop);
    return q;
  }
  void main() {
    vec2 p = position.xy;
    float kind = aRigB.y;
    if (kind > 2.5) {
      // 小腿：先随大腿绕髋转（大腿角 = 视频姿态表值 aPose.x），再绕已移动的膝折角弯折（aPose.y）；
      // g=0 时合成变换退化为整腿绕髋的 park 刚转，站立姿不变
      float ang = aRigB.w * (1.0 - uGallop) + aPose.x * uGallop;
      vec2 hip = aRigA.xy;
      vec2 knee = aRigA.zw;
      float ca = cos(ang);
      float sa = sin(ang);
      vec2 k1 = hip + vec2((knee.x - hip.x) * ca - (knee.y - hip.y) * sa,
                           (knee.x - hip.x) * sa + (knee.y - hip.y) * ca);
      vec2 rel = p - knee;
      float kang = uGallop * aPose.y;
      float cb = cos(ang + kang);
      float sb = sin(ang + kang);
      p = k1 + vec2(rel.x * cb - rel.y * sb, rel.x * sb + rel.y * cb);
    } else if (kind > 1.5) {
      // 缰绳：两端各跟所属刚体，中间按 u 混合，再叠中段下垂
      float w0 = step(1.5, aRigA.x);
      float w1 = step(1.5, aRigA.y);
      vec2 d0 = mix(sleighBody(p), deerBody(p), w0) - p;
      vec2 d1 = mix(sleighBody(p), deerBody(p), w1) - p;
      p += mix(d0, d1, aRigB.z);
      p.y -= (0.05 + 0.04 * sin(uTime * 1.9)) * sin(3.1416 * aRigB.z) * (0.35 + 0.65 * uGallop);
    } else if (kind > 0.5) {
      // 大腿：绕髋轴按视频姿态表值摆动（奔跑姿态逐帧读自参考视频，运动方式与幅度与源一致）
      float ang = aRigA.z * (1.0 - uGallop) + aPose.x * uGallop;
      vec2 rel = p - aRigA.xy;
      float ca = cos(ang);
      float sa = sin(ang);
      p = aRigA.xy + vec2(rel.x * ca - rel.y * sa, rel.x * sa + rel.y * ca);
    } else {
      p = aRigB.w < 1.5 ? sleighBody(p) : deerBody(p);
    }
    vec4 mv = modelViewMatrix * vec4(p, position.z, 1.0);
    float glint = 1.0 + 1.6 * pow(max(sin(uTime * 1.7 + position.x * 3.1 + position.y * 2.3), 0.0), 8.0) * aGlint;
    vColor = aColor * uGlow * glint;
    gl_PointSize = min(aSize * uProj / max(-mv.z, 0.2), 60.0);
    gl_Position = projectionMatrix * mv;
  }
`;

const SLEIGH_F = /* glsl */ `
  precision highp float;
  varying vec3 vColor;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r = length(d);
    if (r > 0.5) discard;
    float core = 1.0 - smoothstep(0.04, 0.30, r);
    float halo = 1.0 - smoothstep(0.0, 0.45, r);
    float a = pow(core, 2.4) * 1.05 + pow(halo, 3.2) * 0.16;
    gl_FragColor = vec4(vColor * a, a);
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
  varying float vA;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r = length(d);
    if (r > 0.5) discard;
    float a = pow(1.0 - smoothstep(0.0, 0.5, r), 2.6) * vA;
    gl_FragColor = vec4(vec3(0.85, 0.9, 1.0) * a, a);
  }
`;

/* 驯鹿车落地后脚下的暖金光池 */
const SLEIGH_POOL_F = /* glsl */ `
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
    float d = smin(sdStar5(q, 1.0, 0.58), length(q) - 0.42, 0.26);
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
  varying float vA;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r = length(d);
    if (r > 0.5 || vA <= 0.004) discard;
    float a = smoothstep(0.5, 0.06, r) * vA;
    gl_FragColor = vec4(vec3(0.84, 0.91, 1.0) * a * 0.95, a * 0.95);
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
const BULBS = ['#fff6e2', '#ffe0a8', '#ff6b7a', '#7fd6ff', '#c8ff9e'].map((h) => new THREE.Color(h));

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

function buildStar(n: number, sizeMul: number): THREE.BufferGeometry {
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
    a.siz[i] = size * sizeMul;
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

/* ---------------- 阶段三：驯鹿车剪影 ---------------- */
const POOF_POOL = 160;
const SANTA_WAIT = 0.6;   // 触发后先停半拍再入场
const SANTA_FLY = 6.6;    // 飞行降落时长
const SANTA_FLARE = 0.035; // 触地拉飘的微抬头角（rad）；再大会让橇尾绕中心下沉插进雪里
const Q_LAND = 0.8;        // 触地进度点：缓动尾段 q0.8 后全程只剩 ~2% 位移（贴地悬停），直接算落地
const BOUND_W = 6.0;       // 奔月腾跃角频率（rad/s）：一次腾跃 ~1.05s，路径弹跳与腿剪式对摆共用此时钟
const BOUND_A = 0.42;      // 腾跃幅度（队形单位×sc）：沿轨迹法线的正弦弹跳
const BOUND_PITCH = 0.09;  // 腾跃俯仰摆动：升弧抬头、降弧低头
const SLIDE_V0 = 2.2;      // 触地滑行初速（队形单位/s）：参考视频触地后橇底贴雪滑行 ~0.9s 才停稳
const SLIDE_DECAY = 3.2;   // 滑行速度指数衰减率：总滑距 ≈ V0/DECAY ≈ 0.7 队形单位
const SLIDE_T = 0.95;      // 滑行减速到位后才开始收腿站立（秒）
// 奔跑腿姿态关键帧表：逐帧人工读自参考视频（圣诞老人驯鹿降落动画生成.mp4 #24-#40 隔帧，覆盖 16 视频帧 = 一整个
// 蹬伸→收拢→跨步循环；视频本身不严格闭合，靠首尾帧姿态相近自然衔接）。每行 = 一帧：
// [后近腿髋角, 后近膝折, 后远腿髋角, 后远膝折, 前近腿髋角, 前近膝折]，单位 rad。
// 髋角为队形系相对身体前向轴（−π/2 = 竖直下垂，更负 = 向后扫）；膝折 = 小腿相对大腿折角（正 = 小腿前折）。
// 远前腿无独立表：视频读数显示它恒比前近腿前倾 ~8°（0.14 rad），播放时直接加偏移。
// 前鹿整队共享本表、相位偏移半周期（两鹿交替跨步）。相邻表帧 smoothstep 插值播放。
const LEG_POSE: Array<number[]> = [
  [-1.645, 0.005, -1.921, 0.087, -2.186, -0.012],  // #24 蹬伸：后腿后蹬直腿、前腿大幅后扫
  [-1.010, 0.527, -1.007, 0.588, -1.059, -0.757],  // #26 收拢：后蹄前收、前小腿后折
  [-1.852, 0.270, -0.977, -0.232, -1.612, 0.290],  // #28 半开
  [-1.937, 0.136, -2.058, 0.209, -0.761, 0.091],   // #30 前跨：前腿大幅前伸下探
  [-1.981, 0.218, -2.070, 0.325, -0.759, -0.110],  // #32 大前跨 + 后腿双蹬
  [-0.960, -0.087, -2.068, 0.110, -0.925, -0.232], // #34 后腿收拢、前腿前伸下踏
  [-1.709, 0.454, -1.166, 0.138, -1.166, 0.031],   // #36 过渡：四腿近竖直
  [-0.983, 0.380, -1.033, 0.457, -1.456, -0.806],  // #38 收拢：前小腿大幅后折
  [-2.023, 0.209, -1.480, 0.730, -1.848, -0.056],  // #40 蹬伸（接回 #24）
];
const LEG_CYCLE = 16 / 24;  // 腿循环周期（s）：表跨 16 视频帧 @24fps，与弹跳时钟（BOUND_W）解耦
const LEG_FRONT_FAR_OFF = 0.14; // 远前腿恒比前近腿前倾的偏移（rad，视频读数 ~8°）
// 点位来自 sleighData.ts（sleigh-team-v2.png 采样）：队形坐标 x 向右（鼻朝 +X）、
// y 向上、地面接触线 -0.82、全宽 7.6；每点带原图颜色，轮廓带提亮；
// SLEIGH_RIG 每点 8 槽（×1000），类型槽 6：1000=大腿 / 2000=缰绳 / 3000=小腿
// （大腿槽=[髋轴x, 髋轴y, 落地转角, 摆幅, 摆相, 类型, 飞行基准角, 刚体]；
//  小腿槽=[髋轴x, 髋轴y, 膝x, 膝y, 摆相, 类型, 飞行基准角, 落地转角]，大腿摆幅由基准角符号推）；
// 腿为源图逐腿条带，每鹿 4 条：后腿对按蹄缝拆分、前腿对=宽近腿+窄远腿，按膝线拆成大腿/小腿两组点，
// 对内摆相差 ±0.25rad；飞行基准角：前腿 +900 前伸、后腿 -900 后蹬，构成奔月腾跃剪式对摆；
// 小腿绕已随大腿移动的膝折角合成摆动；缰绳的刚体槽为 0，两端所属刚体记在髋轴槽
// SLEIGH_SPLIT 为橇/鹿两组刚体的分割线
function buildSleighFormation(): THREE.BufferGeometry {
  const n = SLEIGH_EDGE.length;
  const pos: number[] = [];
  const col: number[] = [];
  const siz: number[] = [];
  const ext: number[] = [];
  const rigA: number[] = [];
  const rigB: number[] = [];
  const rigC: number[] = [];
  // 腿姿态表驱动：每点 2 值（大腿角 / 膝折角），非腿点恒 0（uGallop=0 站立时不参与）
  const poseArr = new Float32Array((n + SLEIGH_BELLS.length) * 2);
  // 同一条腿的 thigh/shin 点共享同一髋坐标（×1000 整数做键）——按髋聚类成腿，
  // 前/后腿各自按髋 x 排序：x 小 = 近腿（源图宽条带）、x 大 = 远腿；
  // 轨迹槽：0 后近 / 1 后远 / 2 前近 / 3 前远，+4 为前鹿同构槽（播放时偏移半周期）。
  // thT/thS = 该腿大腿段（膝−髋）与小腿段（点云−膝）在源站立图里的初始方向（队形系 rad）：
  // 视频姿态表的角是绝对方向角，写入 aPose 前必须扣掉初始方向变成旋转增量，
  // 否则表值会叠加在源图腿向上（后腿翻到水平后方来回翻转 = 倒腿抽搐）
  const legMap = new Map<number, { pts: number[]; rear: boolean; thT: number; thS: number }>();
  for (let i = 0; i < n; i++) {
    const k = i * 8;
    const kind = SLEIGH_RIG[k + 5];
    if (kind !== 1000 && kind !== 3000) continue;
    const hkey = SLEIGH_RIG[k];
    let e = legMap.get(hkey);
    if (!e) {
      e = { pts: [], rear: SLEIGH_RIG[k + 6] < 0, thT: -Math.PI / 2, thS: -Math.PI / 2 };
      legMap.set(hkey, e);
    }
    e.pts.push(i);
  }
  for (const e of legMap.values()) {
    const sh = e.pts.find(i => SLEIGH_RIG[i * 8 + 5] === 3000);
    if (sh === undefined) continue;
    const k = sh * 8;
    const kx = SLEIGH_RIG[k + 2] / 1000;
    const ky = SLEIGH_RIG[k + 3] / 1000;
    e.thT = Math.atan2(ky - SLEIGH_RIG[k + 1] / 1000, kx - SLEIGH_RIG[k] / 1000);
    let sx = 0;
    let sy = 0;
    for (const i of e.pts) {
      if (SLEIGH_RIG[i * 8 + 5] !== 3000) continue;
      sx += SLEIGH_XY[i * 2] / 1000 - kx;
      sy += SLEIGH_XY[i * 2 + 1] / 1000 - ky;
    }
    e.thS = Math.atan2(sy, sx);
  }
  const legGroups: Array<{ pts: number[]; track: number; thT: number; thS: number }> = [];
  const rears = [...legMap.entries()].filter(([, e]) => e.rear).sort((a, b) => a[0] - b[0]);
  const fronts = [...legMap.entries()].filter(([, e]) => !e.rear).sort((a, b) => a[0] - b[0]);
  rears.forEach(([, e], j) => legGroups.push({ pts: e.pts, track: (j < 2 ? 0 : 4) + (j % 2), thT: e.thT, thS: e.thS }));
  fronts.forEach(([, e], j) => legGroups.push({ pts: e.pts, track: (j < 2 ? 2 : 6) + (j % 2), thT: e.thT, thS: e.thS }));
  for (let i = 0; i < n; i++) {
    const edge = SLEIGH_EDGE[i] === 1;
    const m = (edge ? 1.4 : 1.0) * range(0.85, 1.2) * 1.3;
    pos.push(SLEIGH_XY[i * 2] / 1000, SLEIGH_XY[i * 2 + 1] / 1000, 0);
    col.push(
      (SLEIGH_RGB[i * 3] / 255) * m,
      (SLEIGH_RGB[i * 3 + 1] / 255) * m,
      (SLEIGH_RGB[i * 3 + 2] / 255) * m,
    );
    siz.push(0.095 * range(0.85, 1.18) * (edge ? 1.15 : 1));
    ext.push(0);
    const k = i * 8;
    rigA.push(SLEIGH_RIG[k] / 1000, SLEIGH_RIG[k + 1] / 1000, SLEIGH_RIG[k + 2] / 1000, SLEIGH_RIG[k + 3] / 1000);
    rigB.push(SLEIGH_RIG[k + 4] / 1000, SLEIGH_RIG[k + 5] / 1000, SLEIGH_RIG[k + 6] / 1000, SLEIGH_RIG[k + 7] / 1000);
    rigC.push(SLEIGH_RIG[k + 5] === 1000 || SLEIGH_RIG[k + 5] === 3000 ? SLEIGH_RIG[k + 6] / 1000 : 0);
  }
  // 挽具铃铛（金色小连通块检测出的位置）：加大加亮做周期闪光
  for (const [bx, by] of SLEIGH_BELLS) {
    pos.push(bx, by, 0.01);
    col.push(1.3, 1.05, 0.45);
    siz.push(0.13);
    ext.push(1);
    rigA.push(0, 0, 0, 0);
    rigB.push(0, 0, 0, bx < SLEIGH_SPLIT ? 1 : 2);
    rigC.push(0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aColor', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aSize', new THREE.Float32BufferAttribute(siz, 1));
  g.setAttribute('aGlint', new THREE.Float32BufferAttribute(ext, 1));
  g.setAttribute('aRigA', new THREE.Float32BufferAttribute(rigA, 4));
  g.setAttribute('aRigB', new THREE.Float32BufferAttribute(rigB, 4));
  g.setAttribute('aRigC', new THREE.Float32BufferAttribute(rigC, 1));
  g.setAttribute('aPose', new THREE.BufferAttribute(poseArr, 2));
  g.userData.legGroups = legGroups;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.4, 0), 12);
  return g;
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
  private introOn = false;
  // 构造时从 phaseState 拍下的快照：面板改的是 phaseState，本实例只认快照，重进才生效
  private ph = { ceremony: true, snow: true, sleigh: true };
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
  // 积雪闸门：引爆时盖章一次、转速超过甩雪门槛期间每帧刷新，距盖章超过 delay 才允许积雪
  private snowGateT = 0;
  // 可调参数（详情页调参面板实时修改），默认值取上面的常量
  private snowParams = {
    delay: SNOW_DELAY,
    span: SNOW_SPAN,
    shedW0: SHED_W0,
    shedRate: SHED_RATE,
    shedEmit: SHED_EMIT,
  };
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

  // ---- 阶段三：驯鹿车 ----
  // santaT >= 0 表示降落流程在播；触发是实例级一次性锁（重进场景重建实例 → 每次进入可重新达成）
  private santaT = -1;
  private santaShown = false;
  private snowMaxHit = false;
  private santaLanded = false;
  private sleighGlow = 1;
  private sleigh?: THREE.Group;
  private sleighMat?: THREE.ShaderMaterial;
  private sleighPoolMat?: THREE.ShaderMaterial;
  private sleighPool?: THREE.Mesh;
  private sleighPath?: {
    p0: THREE.Vector3;
    c1: THREE.Vector3;
    m: THREE.Vector3;
    c2: THREE.Vector3;
    e: THREE.Vector3;
  };
  private sleighPos = new THREE.Vector3();
  private sleighTan = new THREE.Vector3();
  private sleighTan2 = new THREE.Vector3();
  private boundPhase = 0;
  private legPhase = 0;
  private sleighPose?: THREE.BufferAttribute;
  private legGroups?: Array<{ pts: number[]; track: number; thT: number; thS: number }>;
  private poofGeo?: THREE.BufferGeometry;
  private poofMat?: THREE.ShaderMaterial;
  private poofA?: THREE.BufferAttribute;
  private poofPos = new Float32Array(POOF_POOL * 3);
  private poofVel = new Float32Array(POOF_POOL * 3);
  private poofLife = new Float32Array(POOF_POOL);
  private poofSpan = new Float32Array(POOF_POOL);
  private poofHead = 0;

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
    const s = q.particleScale;
    const thumb = q.name === 'thumb';
    // 卡片是横向窗口，树按高度构图会偏小，缩略图拉近一点让它占满画面
    this.frame = thumb ? 0.94 : 1;
    // 缩略图和「减少动效」不放出场仪式，直接是稳定态；阶段一关闭时同样直接进稳定态
    this.ph = { ceremony: phaseState.ceremony, snow: phaseState.snow, sleigh: phaseState.sleigh };
    this.introOn = !thumb && !reducedMotion && this.ph.ceremony;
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
    if (!this.ph.snow) {
      // 阶段二跳过：不做逐渐积雪，树直接以满雪状态出现；
      // 快转仍可甩落积雪（甩掉不回补），snowMaxHit 直接置位让阶段三彩蛋甩净即触发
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
    this.star.position.set(0, TIP_Y + 0.46, 0);
    this.scene.add(this.star);

    /* 星冠实体（SDF 五角星）与星爆局部光晕 */
    const starGeo = new THREE.PlaneGeometry(2.1, 2.1);
    const starBodyMat = new THREE.ShaderMaterial({
      uniforms: {
        uGain: this.uSolid,
        uIgnite: this.uIgnite,
        uSweepDir: this.uSweepDir,
        uSweepI: this.uSweepI,
      },
      vertexShader: PLANE_V,
      fragmentShader: STAR_F,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const starBody = new THREE.Mesh(starGeo, starBodyMat);
    starBody.renderOrder = 10;
    this.owned.push(starGeo, starBodyMat);
    this.star.add(starBody);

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
        uTint: { value: new THREE.Color('#eaf6ff') },
      },
      vertexShader: SNOW_V,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform vec3 uTint;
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
          vec3 col = mix(uTint, vec3(1.0, 0.92, 0.82), vWarm);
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
      uniforms: { uProj: this.uProj },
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

    // 详情页（非缩略图）挂一个调参面板，缩略图不建
    if (!thumb) this.buildPanel();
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
    const phaseRows: Array<{ label: string; key: 'ceremony' | 'snow' | 'sleigh'; desc: string }> = [
      {
        label: '阶段一 · 出场仪式',
        key: 'ceremony',
        desc: '灯珠自下而上点亮 → 星核蓄力引爆 → 全屏亮起的开场流程。关闭后进入场景直接是阶段二开头：树已点亮、雪从 0 开始积。重进场景后生效。',
      },
      {
        label: '阶段二 · 逐渐积雪',
        key: 'snow',
        desc: '雪从 0 按积满耗时匀速积到满。关闭后不做逐渐积雪，树直接以满雪状态出现，快转甩落的雪不会回补。重进场景后生效。',
      },
      {
        label: '阶段三 · 驯鹿车',
        key: 'sleigh',
        desc: '彩蛋：积雪到满之后把雪完全甩净，驯鹿车载着圣诞老人降落到树旁常驻。没积满就甩、或甩得不彻底都不会触发（阶段二关闭时初始即满雪，直接甩净即可触发）；每次进入场景可重新达成。预演按钮随时重放降落。关闭后不再触发。重进场景后生效。',
      },
    ];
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
      sw.addEventListener('click', () => {
        phaseState[pr.key] = !phaseState[pr.key];
        paint();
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
      if (pr.key === 'sleigh') {
        // 预演：不等真实触发条件，立刻重放一次降落（方便验收彩蛋）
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
      input.addEventListener('input', () => {
        const v = Number(input.value);
        if (!Number.isFinite(v)) return;
        P[r.key] = v;
        val.textContent = v.toFixed(r.digits) + ' ' + r.unit;
      });
      row.append(head, input, desc);
      content.appendChild(row);
    }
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
    this.t += ctx.dt * this.motion;
    this.uTime.value = this.t;
    // 积雪：星核引爆后就开始（调试期提前了起点），匀速积到 1。
    // 小幅度拖拽完全不影响；转速超过甩雪阈值才算打断——甩雪进行中不积，
    // 闸门被持续刷新，停下后还要再过 delay 才恢复，已积的雪不重来
    const P = this.snowParams;
    if (this.snowOn && this.ph.snow && this.dragW <= P.shedW0 && this.t - this.snowGateT >= P.delay) {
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
    } else {
      // 缩略图：固定小俯角 + 缓慢自转，不做交互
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

    this.spin.rotation.y = this.yaw;

    // 甩雪：只有甩得够快积雪才离心脱落；甩掉的雪量按剩余雪量折算成飞出的雪粒，
    // 所以雪快甩光时只剩零星几颗，不会凭空喷雪
    if (this.dragW > P.shedW0 && this.uSnow.value > 0.001) {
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
      if (this.snowMaxHit && this.uSnow.value <= 0.001 && !this.santaShown && this.ph.sleigh) {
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

    const settle = 1 + Math.sin(this.t * 1.15) * 0.06;
    // 星核本来就挂着，被点亮时只微微胀一下，尺寸差留给星爆去补
    const g = smooth(T_STAR, T_STAR + 0.5, this.introT);
    const spring = 1 + 1.9 * Math.pow(g - 1, 3) + 0.9 * Math.pow(g - 1, 2);
    const grow = this.introOn ? 0.94 + 0.06 * spring : 1;
    // 星核比满尺寸收两档，星爆把整个星冠推放到满尺寸
    const expand = this.introOn ? STAR_PRE + (1 - STAR_PRE) * smooth(T_BURST, T_BURST + 0.32, this.introT) : 1;
    // 蓄力期星核跟着亮度脉动一鼓一鼓，跟灯珠共享同一相位，鼓到最胀的那一下正好引爆。
    // 引爆后 chargeA/相位冻结在峰值，swell 必须在引爆后半秒内泄回 1：
    // 否则这 9% 的鼓胀要撑到仪式收尾（introOn=false）才瞬间归位，星体无解释地缩一下
    const swellDamp = 1 - smooth(T_BURST, T_BURST + 0.6, this.introT);
    const swell = this.introOn
      ? 1 + 0.1 * this.chargeA * (0.5 + 0.5 * Math.sin(this.chargePhase)) * swellDamp
      : 1;
    this.star.scale.setScalar(grow * expand * settle * swell);
    // 粒子星辉的过冲闪光挪到接手那一刻，凝实阶段它本来就该压着
    const si = smooth(T_BURST, T_BURST + 0.5, this.introT);
    this.starMat.uniforms.uBoost.value = this.starBoost * (1 + 1.4 * Math.sin(Math.PI * si));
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

  /* ---- 阶段三：驯鹿车 ---- */

  previewSanta(): void {
    this.santaShown = true;
    this.launchSanta();
  }

  // 构建驯鹿车并按当前画面宽高算落点与航线；previewSanta 重放时也走这里整体重置
  private launchSanta(): void {
    if (!this.sleigh) {
      const geo = buildSleighFormation();
      this.sleighPose = geo.getAttribute('aPose') as THREE.BufferAttribute;
      this.legGroups = geo.userData.legGroups as Array<{ pts: number[]; track: number; thT: number; thS: number }>;
      this.sleighMat = new THREE.ShaderMaterial({
        vertexShader: SLEIGH_V,
        fragmentShader: SLEIGH_F,
        uniforms: {
          uTime: this.uTime,
          uProj: this.uProj,
          uGallop: { value: 0 },
          uBound: { value: 0 },
          uGlow: { value: 0 },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const g = new THREE.Group();
      g.add(new THREE.Points(geo, this.sleighMat));
      this.scene.add(g);
      this.owned.push(geo, this.sleighMat);
      this.sleigh = g;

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
        uniforms: { uProj: this.uProj },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const poof = new THREE.Points(pgeo, this.poofMat);
      poof.frustumCulled = false;
      this.scene.add(poof);
      this.owned.push(pgeo, this.poofMat);
      this.poofGeo = pgeo;

      // 落地后脚下的暖金光池
      const poolGeo = new THREE.PlaneGeometry(4.6, 3.2);
      this.sleighPoolMat = new THREE.ShaderMaterial({
        vertexShader: PLANE_V,
        fragmentShader: SLEIGH_POOL_F,
        uniforms: { uI: { value: 0 } },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const pool = new THREE.Mesh(poolGeo, this.sleighPoolMat);
      pool.rotation.x = -Math.PI / 2;
      this.scene.add(pool);
      this.owned.push(poolGeo, this.sleighPoolMat);
      this.sleighPool = pool;
    }

    const hh = Math.tan(((this.camera.fov * 0.5) * Math.PI) / 180) * this.camera.position.z;
    const hw = hh * this.camera.aspect;
    // 缩放和落点都跟着画面走：队形全宽 7.6、车头离队形原点 3.8，
    // 要保证 landX≥2（不贴树）且车头不出画 → sc ≤ (hw−2.2)/4.45（系数留了余量）
    const sc = Math.min(1.0, Math.max(0.5, (hw - 2.2) / 4.45));
    const landX = Math.min(5.2, Math.max(2.0, hw - 4.35 * sc));
    const landY = BASE_Y + 0.02 + 0.84 * sc;
    // 末段控制点贴着落点左上方：末切线是 ~-15° 的向右下浅滑翔（旧版 c2 挂在远右侧，
    // 末切线变成向左下俯冲，鹿鼻以 -50° 插进雪线再整体转平）。俯冲段 z<-2.3 藏在树后压暗区
    const path = {
      p0: new THREE.Vector3(-hw - 1.2, hh * 1.15, -2.6),
      c1: new THREE.Vector3(-hw * 0.35, hh * 0.72, -2.9),
      m: new THREE.Vector3(0.2, 0.9, -3.2),
      c2: new THREE.Vector3(landX - 1.2 * sc, landY + 0.32 * sc, -2.5),
      e: new THREE.Vector3(landX, landY, 0.9),
    };
    this.sleighPath = path;
    const g = this.sleigh;
    const mat = this.sleighMat;
    g!.scale.setScalar(sc);
    if (this.sleighPool) {
      this.sleighPool.scale.setScalar(sc);
      this.sleighPool.position.set(landX - 0.6 * sc, BASE_Y - 0.12, path.e.z);
    }
    g!.position.copy(path.p0);
    g!.rotation.z = 0;
    g!.visible = true;
    mat!.uniforms.uGlow.value = 0;
    mat!.uniforms.uGallop.value = 0;
    mat!.uniforms.uBound.value = 0;
    this.boundPhase = 0;
    this.legPhase = 0;
    if (this.sleighPoolMat) this.sleighPoolMat.uniforms.uI.value = 0;
    for (let i = 0; i < POOF_POOL; i++) this.poofLife[i] = 0;
    if (this.poofA) this.poofA.needsUpdate = true;
    this.santaLanded = false;
    // 减少动态偏好：不做全程飞行，直接落到地面
    this.santaT = reducedMotion ? SANTA_WAIT + Q_LAND * SANTA_FLY + 2 : 0;
  }

  private quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, t: number, out: THREE.Vector3): void {
    const u = 1 - t;
    out.set(
      u * u * a.x + 2 * u * t * b.x + t * t * c.x,
      u * u * a.y + 2 * u * t * b.y + t * t * c.y,
      u * u * a.z + 2 * u * t * b.z + t * t * c.z,
    );
  }

  // 腿姿态查表：LEG_POSE 相邻帧 smoothstep 插值。表值是绝对腿方向角（队形系，−π/2=竖直），
  // 写回前扣掉该腿源图初始方向变成旋转增量：大腿增量 = 表角 − thT，
  // 膝折增量 = 表折角 + (thT − thS)（补上站立图大腿/小腿段方向差，播放时小腿绝对方向才等于表值）。
  // 前鹿（track 4-7）偏移半周期与后鹿交替跨步；远前腿（track%4==3）恒加前倾偏移。
  private updateLegPose(): void {
    const attr = this.sleighPose;
    const groups = this.legGroups;
    if (!attr || !groups) return;
    const arr = attr.array as Float32Array;
    const len = LEG_POSE.length;
    for (const gr of groups) {
      const base = gr.track % 4;
      const col = base === 3 ? 2 : base; // 远前腿无独立表列，借前近腿列 + 恒定前倾偏移
      const off = gr.track >= 4 ? 0.5 : 0;
      const t = ((this.legPhase + off) % 1) * len;
      const i0 = Math.floor(t) % len;
      const i1 = (i0 + 1) % len;
      const f = t - Math.floor(t);
      const w = f * f * (3 - 2 * f);
      const row0 = LEG_POSE[i0];
      const row1 = LEG_POSE[i1];
      let a = row0[col * 2] + (row1[col * 2] - row0[col * 2]) * w;
      const kk = row0[col * 2 + 1] + (row1[col * 2 + 1] - row0[col * 2 + 1]) * w;
      if (base === 3) a += LEG_FRONT_FAR_OFF;
      const aT = a - gr.thT;
      const kS = kk + gr.thT - gr.thS;
      for (const pi of gr.pts) {
        arr[pi * 2] = aT;
        arr[pi * 2 + 1] = kS;
      }
    }
    attr.needsUpdate = true;
  }

  private pumpSanta(dt: number): void {
    const g = this.sleigh;
    const path = this.sleighPath;
    const mat = this.sleighMat;
    if (!g || !path || !mat || this.santaT < 0) return;
    this.santaT += dt;
    const t = this.santaT;
    const u = mat.uniforms;
    if (t < SANTA_WAIT) {
      u.uGlow.value = 0;
      return;
    }
    const tf = t - SANTA_WAIT;
    const q = Math.min(Q_LAND, tf / SANTA_FLY);
    const e = 1 - Math.pow(1 - q, 2.2);
    if (q < Q_LAND) {
      const tt = e < 0.55 ? e / 0.55 : (e - 0.55) / 0.45;
      if (e < 0.55) {
        this.quad(path.p0, path.c1, path.m, tt, this.sleighPos);
        this.quad(path.p0, path.c1, path.m, Math.min(1, tt + 0.02), this.sleighTan);
        this.quad(path.p0, path.c1, path.m, Math.max(0, tt - 0.02), this.sleighTan2);
      } else {
        this.quad(path.m, path.c2, path.e, tt, this.sleighPos);
        this.quad(path.m, path.c2, path.e, Math.min(1, tt + 0.02), this.sleighTan);
        this.quad(path.m, path.c2, path.e, Math.max(0, tt - 0.02), this.sleighTan2);
      }
      this.sleighTan.sub(this.sleighTan2);
      const ang = Math.atan2(this.sleighTan.y, this.sleighTan.x);
      // 姿态跟切线但封顶：7.6 宽的长队形绕中心转，俯角过陡鹿鼻会戳进雪线
      const pitch = Math.max(-0.35, Math.min(0.2, ang * 0.5));
      // 拉飘要在还在前移时提前完成（q0.65-0.8）：缓动尾段几乎悬停，
      // 拖到悬停里做就是"原地转平"；q0.8 后保持微抬头姿态直到触地
      const flare = q > 0.65 ? Math.min(1, (q - 0.65) / 0.15) : 0;
      // 奔月腾跃：整队沿轨迹法线一跳一跳地下落，升弧抬头、降弧低头；
      // 腿剪式对摆（uBound）与弹跳共用此时钟——腾空顶点正是四腿全伸展的奔月姿；
      // 拉平段（q0.55→0.68）弹跳收敛归零，最后以拉飘滑进触地
      this.boundPhase += dt * BOUND_W;
      u.uBound.value = this.boundPhase;
      this.legPhase += dt / LEG_CYCLE;
      this.updateLegPose();
      const bd = Math.min(1, Math.max(0, (q - 0.55) / 0.13));
      const env = 1 - bd * bd * (3 - 2 * bd);
      const tl = Math.hypot(this.sleighTan.x, this.sleighTan.y) || 1;
      const hop = Math.sin(this.boundPhase) * BOUND_A * g.scale.x * env;
      this.sleighPos.x += (-this.sleighTan.y / tl) * hop;
      this.sleighPos.y += (this.sleighTan.x / tl) * hop;
      g.rotation.z =
        pitch * (1 - flare) + SANTA_FLARE * flare + BOUND_PITCH * Math.cos(this.boundPhase) * env;
      g.position.copy(this.sleighPos);
      // 腿一直跑到触地，落地后立刻收势站立
      u.uGallop.value = 1;
      // 加色粒子互相不遮挡：从树后穿越时压暗当假遮挡
      const behind =
        this.sleighPos.z < -2.3 &&
        Math.abs(this.sleighPos.x) < 3.0 &&
        this.sleighPos.y < 3.6 &&
        this.sleighPos.y > -3.2;
      const dim = behind ? 0.12 : 1;
      this.sleighGlow += (dim - this.sleighGlow) * Math.min(1, dt * 9);
      u.uGlow.value = Math.min(1, tf / 0.5) * this.sleighGlow;
    } else {
      if (!this.santaLanded) {
        this.santaLanded = true;
        this.poofBurst();
      }
      // 触地咯噔：贴地瞬间短促下压回弹。触地后橇底贴雪面向前滑行减速（~0.9s），
      // 滑行期间鹿腿保持奔跑（uBound 继续推进），滑停后才收拢成站立——
      // 急刹车站定生硬，滑行缓冲才有完整"降落"感（参考视频三段式落地）
      const s = Math.max(0, tf - Q_LAND * SANTA_FLY);
      const decay = Math.exp(-6.5 * s);
      const sc = g.scale.x;
      const slide = (SLIDE_V0 / SLIDE_DECAY) * (1 - Math.exp(-SLIDE_DECAY * s));
      this.boundPhase += dt * BOUND_W;
      u.uBound.value = this.boundPhase;
      this.legPhase += dt / LEG_CYCLE;
      this.updateLegPose();
      g.rotation.z = SANTA_FLARE * decay * Math.cos(11 * s);
      g.position.set(
        path.e.x + slide * sc,
        path.e.y - 0.09 * sc * decay * Math.sin(11 * s),
        path.e.z,
      );
      u.uGallop.value = Math.max(0, 1 - Math.max(0, s - SLIDE_T) / 0.25);
      u.uGlow.value = 1;
      if (this.sleighPoolMat) {
        this.sleighPoolMat.uniforms.uI.value = Math.min(1, s / 0.6);
      }
    }
  }

  private poofBurst(): void {
    const path = this.sleighPath;
    if (!path) return;
    const sc = this.sleigh?.scale.x ?? 1;
    for (let k = 0; k < 120; k++) {
      const i = this.poofHead;
      this.poofHead = (this.poofHead + 1) % POOF_POOL;
      this.poofPos[i * 3] = path.e.x + range(-3.4, -1.1) * sc;
      this.poofPos[i * 3 + 1] = BASE_Y + 0.06;
      this.poofPos[i * 3 + 2] = path.e.z + range(-0.5, 0.5);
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
    this.uStarI.value = smooth(T_BURST + 0.12, T_BURST + 0.46, t);
    this.uBurstT.value = t >= T_BURST ? t - T_BURST : 99;

    const fd = t - T_BURST;
    // 炸开：一记很轻的全屏提亮 + 从星心向外推的光波，波前扫过树身、雪花、远景
    this.uFlash.value = fd <= 0 ? 0 : Math.min(1, fd / 0.05) * 0.05 * Math.exp(-fd * 5.5);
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
    this.panel?.remove();
    this.panelTip?.remove();
    for (const o of this.owned) o.dispose();
    this.owned.length = 0;
    this.scene.clear();
  }
}

export const christmasTree4: ParticleScene = {
  meta: {
    id: 'tree4',
    title: '圣诞树 04',
    subtitle: '暗夜荧光 · 灯串与飘雪',
    accent: '#5fe3a1',
    hint: '按住拖动可以旋转 · 移动鼠标画面会跟着动',
    hintTouch: '按住拖动可以旋转 · 画面会跟着手指走',
    intro: T_END - 0.5,
  },
  create: (q) => new TreeInstance(q),
};
