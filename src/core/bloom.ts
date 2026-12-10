import * as THREE from 'three';

const QUAD_V = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const BRIGHT_F = /* glsl */ `
  precision highp float;
  uniform sampler2D tTex;
  uniform float uThresh;
  uniform float uKnee;
  uniform float uStretch;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(tTex, vUv).rgb;
    float l = max(c.r, max(c.g, c.b));
    float soft = clamp(l - uThresh + uKnee, 0.0, 2.0 * uKnee);
    float w = max(0.0, soft * soft / (4.0 * uKnee + 1e-5)) / max(l, 1e-5);
    gl_FragColor = vec4(c * w * uStretch, 1.0);
  }
`;

const COPY_F = /* glsl */ `
  precision highp float;
  uniform sampler2D tTex;
  varying vec2 vUv;
  void main() { gl_FragColor = vec4(texture2D(tTex, vUv).rgb, 1.0); }
`;

// 可分离高斯：3 组线性采样近似 9 tap，代价低、辉光过渡平滑
const BLUR_F = /* glsl */ `
  precision highp float;
  uniform sampler2D tTex;
  uniform vec2 uDir;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(tTex, vUv).rgb * 0.227027;
    c += (texture2D(tTex, vUv + uDir * 1.3846154).rgb + texture2D(tTex, vUv - uDir * 1.3846154).rgb) * 0.3162162;
    c += (texture2D(tTex, vUv + uDir * 3.2307692).rgb + texture2D(tTex, vUv - uDir * 3.2307692).rgb) * 0.0702703;
    gl_FragColor = vec4(c, 1.0);
  }
`;

export interface BloomConfig {
  threshold: number;
  knee: number;
  stretch: number;
}

// 阈值要高于针叶本底亮度，只让灯串、星冠这类真亮点发光；
// 阈值压太低（连同 knee 把 0.2 以上的像素都收进来）会让整片树冠都进辉光，
// 画面就糊成一层奶雾。knee 也保持小，柔边只留给刚过阈值的亮点。
export const DEFAULT_BLOOM: BloomConfig = { threshold: 1.0, knee: 0.28, stretch: 1.45 };

export interface Glow {
  g1: THREE.Texture;
  g2: THREE.Texture | null;
}

interface Scratch {
  a: THREE.WebGLRenderTarget;
  a2: THREE.WebGLRenderTarget;
  b: THREE.WebGLRenderTarget;
  b2: THREE.WebGLRenderTarget;
  aw: number;
  ah: number;
  bw: number;
  bh: number;
}

/**
 * 两级辉光。所有 slot 共用同一组 scratch RT，逐 slot 串行处理后立刻合成，
 * 因此显存占用与卡片数量无关。
 */
export class Bloom {
  private postScene = new THREE.Scene();
  private postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quad: THREE.Mesh;
  private brightMat: THREE.ShaderMaterial;
  private copyMat: THREE.ShaderMaterial;
  private blurMat: THREE.ShaderMaterial;
  private scratch: Scratch | null = null;

  constructor(private renderer: THREE.WebGLRenderer) {
    this.brightMat = new THREE.ShaderMaterial({
      uniforms: {
        tTex: { value: null },
        uThresh: { value: DEFAULT_BLOOM.threshold },
        uKnee: { value: DEFAULT_BLOOM.knee },
        uStretch: { value: DEFAULT_BLOOM.stretch },
      },
      vertexShader: QUAD_V,
      fragmentShader: BRIGHT_F,
      depthTest: false,
      depthWrite: false,
    });
    this.copyMat = new THREE.ShaderMaterial({
      uniforms: { tTex: { value: null } },
      vertexShader: QUAD_V,
      fragmentShader: COPY_F,
      depthTest: false,
      depthWrite: false,
    });
    this.blurMat = new THREE.ShaderMaterial({
      uniforms: { tTex: { value: null }, uDir: { value: new THREE.Vector2() } },
      vertexShader: QUAD_V,
      fragmentShader: BLUR_F,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.copyMat);
    this.quad.frustumCulled = false;
    this.postScene.add(this.quad);
  }

  private ensure(aw: number, ah: number, bw: number, bh: number): void {
    const s = this.scratch;
    if (s && s.aw >= aw && s.ah >= ah && s.bw >= bw && s.bh >= bh) return;
    this.disposeScratch();
    const opts = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      generateMipmaps: false,
    };
    this.scratch = {
      a: new THREE.WebGLRenderTarget(aw, ah, opts),
      a2: new THREE.WebGLRenderTarget(aw, ah, opts),
      b: new THREE.WebGLRenderTarget(bw, bh, opts),
      b2: new THREE.WebGLRenderTarget(bw, bh, opts),
      aw,
      ah,
      bw,
      bh,
    };
  }

  private run(mat: THREE.ShaderMaterial, src: THREE.Texture, target: THREE.WebGLRenderTarget, dir?: THREE.Vector2): void {
    mat.uniforms.tTex.value = src;
    if (dir && mat.uniforms.uDir) mat.uniforms.uDir.value.copy(dir);
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.clear(true, false, false);
    this.renderer.render(this.postScene, this.postCam);
  }

  apply(src: THREE.Texture, width: number, height: number, levels: 1 | 2, cfg: BloomConfig): Glow {
    const aw = Math.max(4, Math.round(width / 4));
    const ah = Math.max(4, Math.round(height / 4));
    const bw = Math.max(4, Math.round(width / 8));
    const bh = Math.max(4, Math.round(height / 8));
    this.ensure(aw, ah, bw, bh);
    const s = this.scratch!;

    this.brightMat.uniforms.uThresh.value = cfg.threshold;
    this.brightMat.uniforms.uKnee.value = cfg.knee;
    this.brightMat.uniforms.uStretch.value = cfg.stretch;

    this.run(this.brightMat, src, s.a);
    const dir = new THREE.Vector2();
    dir.set(1.05 / aw, 0);
    this.run(this.blurMat, s.a.texture, s.a2, dir);
    dir.set(0, 1.05 / ah);
    this.run(this.blurMat, s.a2.texture, s.a, dir);

    if (levels === 1) return { g1: s.a.texture, g2: null };

    this.run(this.copyMat, s.a.texture, s.b);
    dir.set(1.4 / bw, 0);
    this.run(this.blurMat, s.b.texture, s.b2, dir);
    dir.set(0, 1.4 / bh);
    this.run(this.blurMat, s.b2.texture, s.b, dir);
    return { g1: s.a.texture, g2: s.b.texture };
  }

  private disposeScratch(): void {
    if (!this.scratch) return;
    this.scratch.a.dispose();
    this.scratch.a2.dispose();
    this.scratch.b.dispose();
    this.scratch.b2.dispose();
    this.scratch = null;
  }

  dispose(): void {
    this.disposeScratch();
    this.brightMat.dispose();
    this.copyMat.dispose();
    this.blurMat.dispose();
    this.quad.geometry.dispose();
  }
}
