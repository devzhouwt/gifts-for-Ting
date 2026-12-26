/**
 * 作品独立存档服务：每部作品的存档都保存在它自己的存档对象里
 * （网页版 IndexedDB 的 save:<workId> 键；exe 版 saves/<workId>/save.json 文件）。
 *
 * 首次升级时把旧版 localStorage 的背包与圣诞树进度自动迁移到对应作品存档中。
 */
import type { CartridgeStore } from './types';

const LEGACY_KEYS: Array<[string, string]> = [
  ['gifts-for-Ting:tree13-panel', 'tree13'],
  ['gifts-for-Ting:tree10-level', 'tree13'],
  ['gifts-for-Ting:bgm-paused', 'tree13'],
];
const LEGACY_BACKPACK_KEY = 'gifts-for-Ting:backpack';
const BACKPACK_SAVE_KEY = '__gifts';

let storeRef: CartridgeStore | null = null;
const maps = new Map<string, Record<string, string>>();
const writeQueues = new Map<string, Promise<void>>();

function schedulePersist(workId: string): void {
  const store = storeRef;
  const map = maps.get(workId);
  if (!store || !map) return;
  const snapshot = { ...map };
  const prev = writeQueues.get(workId) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(() => store.writeSave(workId, snapshot))
    .catch(() => {});
  writeQueues.set(workId, next);
}

async function migrateLegacyData(store: CartridgeStore): Promise<void> {
  let settings: Record<string, string>;
  try {
    settings = await store.readSettings();
  } catch {
    return;
  }
  if (settings['legacy.migrated'] === '1') return;
  let ls: Storage | null = null;
  try {
    ls = window.localStorage;
  } catch {
    ls = null;
  }

  const legacyByWork: Record<string, Record<string, string>> = {};
  if (ls) {
    for (const [oldKey, workId] of LEGACY_KEYS) {
      const raw = ls.getItem(oldKey);
      if (raw !== null) (legacyByWork[workId] ??= {})[oldKey] = raw;
    }
    // 旧背包：items 的 key 是 `workId:itemId`
    const rawBp = ls.getItem(LEGACY_BACKPACK_KEY);
    if (rawBp) {
      try {
        const parsed = JSON.parse(rawBp) as { items?: unknown };
        const items = parsed?.items;
        if (items && typeof items === 'object') {
          for (const [key, val] of Object.entries(items as Record<string, unknown>)) {
            const rec = val as { count?: unknown; firstAt?: unknown } | null;
            if (!rec || typeof rec !== 'object') continue;
            const had =
              typeof rec.count === 'number' ? rec.count >= 1 : typeof rec.firstAt === 'number';
            if (!had) continue;
            const at = key.indexOf(':');
            if (at <= 0) continue;
            const workId = key.slice(0, at);
            const itemId = key.slice(at + 1);
            const byWork = (legacyByWork[workId] ??= {});
            let gifts: Record<string, { firstAt: number }> = {};
            try {
              const cur = byWork[BACKPACK_SAVE_KEY];
              if (cur) gifts = JSON.parse(cur) as Record<string, { firstAt: number }>;
            } catch {
              gifts = {};
            }
            if (!gifts[itemId]) {
              gifts[itemId] = {
                firstAt:
                  typeof rec.firstAt === 'number' && Number.isFinite(rec.firstAt) ? rec.firstAt : 0,
              };
            }
            byWork[BACKPACK_SAVE_KEY] = JSON.stringify(gifts);
          }
        }
      } catch {
        /* 旧背包损坏则跳过 */
      }
    }
  }

  for (const [workId, legacy] of Object.entries(legacyByWork)) {
    try {
      const existing = (await store.readSave(workId)) ?? {};
      // 新存档里已有的值优先，旧数据只补空缺
      const merged: Record<string, string> = { ...legacy };
      for (const [k, v] of Object.entries(existing)) merged[k] = v;
      await store.writeSave(workId, merged);
    } catch {
      /* 单个作品迁移失败不影响整体 */
    }
  }
  settings['legacy.migrated'] = '1';
  try {
    await store.writeSettings(settings);
  } catch {
    /* 忽略 */
  }
}

/** 初始化存档服务：确保旧数据已迁移 */
export async function initSaves(store: CartridgeStore): Promise<void> {
  storeRef = store;
  await migrateLegacyData(store);
}

/** 把某作品的存档读入内存（加载作品脚本前必须完成，作品顶层会同步读存档） */
export async function loadWorkSave(workId: string): Promise<void> {
  if (maps.has(workId)) return;
  let data: Record<string, string> | null = null;
  try {
    data = (await storeRef?.readSave(workId)) ?? null;
  } catch {
    data = null;
  }
  maps.set(workId, data ?? {});
}

export function saveGet(workId: string, key: string): string | null {
  const v = maps.get(workId)?.[key];
  return v === undefined ? null : v;
}

export function saveSet(workId: string, key: string, value: string): void {
  let map = maps.get(workId);
  if (!map) {
    map = {};
    maps.set(workId, map);
  }
  map[key] = value;
  schedulePersist(workId);
}

export function saveRemove(workId: string, key: string): void {
  const map = maps.get(workId);
  if (!map || !(key in map)) return;
  delete map[key];
  schedulePersist(workId);
}

export async function deleteWorkSave(store: CartridgeStore, workId: string): Promise<void> {
  maps.delete(workId);
  await store.deleteSave(workId);
}
