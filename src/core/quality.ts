export type QualityName = 'thumb' | 'full' | 'low';
export type BloomLevel = 'off' | 'lite' | 'full';

export interface Quality {
  name: QualityName;
  /** 粒子数量系数，场景内所有粒子系统按它缩放 */
  particleScale: number;
  bloom: BloomLevel;
  /** slot 内部分辨率相对 CSS 尺寸的倍数上限 */
  dpr: number;
  /** 动画速度，供 prefers-reduced-motion 使用 */
  motion: number;
  /** slot 内部分辨率上限（像素），避免缩略图按全屏精度渲染 */
  maxInternalWidth: number;
}

export const QUALITY: Record<QualityName, Quality> = {
  thumb: { name: 'thumb', particleScale: 0.38, bloom: 'lite', dpr: 1.5, motion: 0.85, maxInternalWidth: 460 },
  full: { name: 'full', particleScale: 1, bloom: 'full', dpr: 1.75, motion: 1, maxInternalWidth: 2400 },
  low: { name: 'low', particleScale: 0.42, bloom: 'off', dpr: 1.3, motion: 1, maxInternalWidth: 1400 },
};

const mm = (q: string) => typeof matchMedia === 'function' && matchMedia(q).matches;

export const isTouch = mm('(pointer: coarse)');
export const reducedMotion = mm('(prefers-reduced-motion: reduce)');

/** 详情页用哪一档：按设备能力而不是窗口宽度 —— 窄窗口的像素量本来就少，不需要降画质 */
export function detailQualityName(): QualityName {
  if (reducedMotion) return 'low';
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  return isTouch || memory <= 4 ? 'low' : 'full';
}

export function motionOf(q: Quality): number {
  return reducedMotion ? q.motion * 0.45 : q.motion;
}
