/**
 * 已安装作品目录（内存快照）：背包、奖励弹窗等公共 UI 通过它读取「当前已安装作品」及其道具，
 * 不再写死任何具体作品。由 registry 在初始化完成后写入。
 */
import type { WorkPropRarity, WorkSourceKind } from './types';

export interface CatalogProp {
  id: string;
  name: string;
  tag: string;
  rarity: WorkPropRarity;
  desc: string;
  obtain?: string;
  image?: string;
  mood?: string;
}

export interface WorkAudioController {
  readonly trackName: string;
  readonly unlockProp?: string;
  play(restart?: boolean): Promise<boolean>;
  pause(): void;
  reset(): void;
  isPlaying(): boolean;
  subscribe(cb: () => void): () => void;
}

export interface CatalogWork {
  id: string;
  title: string;
  subtitle: string;
  version: string;
  source: WorkSourceKind;
  description?: string;
  props: CatalogProp[];
  cover?: string;
  thumbnail: 'live' | 'cover';
  audio?: WorkAudioController;
}

let works: CatalogWork[] = [];

export function setCatalogWorks(list: CatalogWork[]): void {
  works = list;
}

export function getCatalogWorks(): CatalogWork[] {
  return works;
}

export function findCatalogWork(id: string): CatalogWork | undefined {
  return works.find((w) => w.id === id);
}

export function findCatalogProp(itemId: string): { work: CatalogWork; prop: CatalogProp } | null {
  for (const work of works) {
    const prop = work.props.find((p) => p.id === itemId);
    if (prop) return { work, prop };
  }
  return null;
}
