import type { ParticleScene } from './types';
import { christmasTree } from './tree';
import { christmasTree2 } from './tree2';

// tree2 是当前在调的版本，tree 保留它复制出来时的样子
const REGISTRY: ParticleScene[] = [christmasTree2, christmasTree];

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
