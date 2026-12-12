import type { ParticleScene } from './types';
import { christmasTree } from './tree';
import { christmasTree2 } from './tree2';
import { christmasTree3 } from './tree3';
import { christmasTree4 } from './tree4';

// 同一图案的多个版本按编号升序排列，最新一版排在最后
const REGISTRY: ParticleScene[] = [christmasTree, christmasTree2, christmasTree3, christmasTree4];

/**
 * ?demo=3 会把已注册的图案复制成 3 组卡片，用来压测多 slot 调度。
 * 只是开发期验证手段，不影响正常访问。
 */
function expand(): ParticleScene[] {
  const n = Number(new URLSearchParams(location.search).get('demo') ?? '1');
  if (!Number.isFinite(n) || n <= 1) return REGISTRY;
  const out: ParticleScene[] = [];
  for (let i = 0; i < Math.min(n, 4); i++) {
    for (const s of REGISTRY) {
      out.push(i === 0 ? s : { meta: { ...s.meta, id: `${s.meta.id}-${i + 1}` }, create: s.create });
    }
  }
  return out;
}

export const SCENES = expand();

export function findScene(id: string): ParticleScene | null {
  return SCENES.find((s) => s.meta.id === id) ?? null;
}
