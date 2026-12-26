/**
 * 宿主统一存储：
 * - 网页版：IndexedDB 虚拟目录（workFiles 按 `workId/path` 存文件、kv 存索引/设置/各作品存档）；
 * - exe（Tauri）：真实文件目录（exe 同级的 app-data/ 下 cartridges/<workId>/、saves/<workId>/save.json、shell/*.json）。
 * 两边对上层暴露同一套 CartridgeStore 接口。
 */
import { invoke } from '@tauri-apps/api/core';
import type {
  CartridgeStore,
  InstalledIndex,
  InstalledWorkRecord,
} from './types';

const EMPTY_INDEX: InstalledIndex = { v: 1, works: {} };

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/* ---------------- IndexedDB（网页版） ---------------- */

const DB_NAME = 'gifts-shell';
const DB_VERSION = 1;
const STORE_FILES = 'files';
const STORE_KV = 'kv';

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 请求失败'));
  });
}

function idbDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务中止'));
  });
}

class WebStore implements CartridgeStore {
  readonly kind = 'web' as const;
  private db: IDBDatabase | null = null;

  private async open(): Promise<IDBDatabase> {
    if (this.db) return this.db;
    if (typeof indexedDB === 'undefined') throw new Error('当前环境不支持 IndexedDB');
    this.db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_FILES)) db.createObjectStore(STORE_FILES);
        if (!db.objectStoreNames.contains(STORE_KV)) db.createObjectStore(STORE_KV);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('无法打开本地存储'));
    });
    return this.db;
  }

  private async kvGet<T>(key: string): Promise<T | null> {
    try {
      const db = await this.open();
      const tx = db.transaction(STORE_KV, 'readonly');
      const v = await idbRequest(tx.objectStore(STORE_KV).get(key));
      return (v as T | undefined) ?? null;
    } catch {
      return null;
    }
  }

  private async kvSet(key: string, value: unknown): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_KV, 'readwrite');
    tx.objectStore(STORE_KV).put(value, key);
    await idbDone(tx);
  }

  private async kvDelete(key: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_KV, 'readwrite');
    tx.objectStore(STORE_KV).delete(key);
    await idbDone(tx);
  }

  async readWorkFile(workId: string, path: string): Promise<Uint8Array | null> {
    try {
      const db = await this.open();
      const tx = db.transaction(STORE_FILES, 'readonly');
      const v = await idbRequest(tx.objectStore(STORE_FILES).get(`${workId}/${path}`));
      if (!v) return null;
      if (v instanceof Uint8Array) return v;
      if (v instanceof ArrayBuffer) return new Uint8Array(v);
      if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      return null;
    } catch {
      return null;
    }
  }

  async writeWorkFile(workId: string, path: string, bytes: Uint8Array): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_FILES, 'readwrite');
    // 复制一份独立 ArrayBuffer，避免持有调用方后续可能复用的切片
    tx.objectStore(STORE_FILES).put(bytes.slice().buffer, `${workId}/${path}`);
    await idbDone(tx);
  }

  async deleteWorkFile(workId: string, path: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_FILES, 'readwrite');
    tx.objectStore(STORE_FILES).delete(`${workId}/${path}`);
    await idbDone(tx);
  }

  async listWorkFiles(workId: string): Promise<string[]> {
    const db = await this.open();
    const tx = db.transaction(STORE_FILES, 'readonly');
    const keys = await idbRequest(tx.objectStore(STORE_FILES).getAllKeys());
    const prefix = `${workId}/`;
    return keys
      .filter((k): k is string => typeof k === 'string' && k.startsWith(prefix))
      .map((k) => k.slice(prefix.length));
  }

  async deleteWork(workId: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_FILES, 'readwrite');
    const store = tx.objectStore(STORE_FILES);
    const keys = await idbRequest(store.getAllKeys());
    const prefix = `${workId}/`;
    for (const k of keys) {
      if (typeof k === 'string' && k.startsWith(prefix)) store.delete(k);
    }
    await idbDone(tx);
  }

  async readInstalled(): Promise<InstalledIndex> {
    const v = await this.kvGet<InstalledIndex>('installed');
    if (!v || typeof v !== 'object' || typeof v.works !== 'object' || v.works === null) return EMPTY_INDEX;
    return v;
  }

  async writeInstalled(index: InstalledIndex): Promise<void> {
    await this.kvSet('installed', index);
  }

  async readSave(workId: string): Promise<Record<string, string> | null> {
    const v = await this.kvGet<Record<string, string>>(`save:${workId}`);
    return v && typeof v === 'object' ? v : null;
  }

  async writeSave(workId: string, data: Record<string, string>): Promise<void> {
    await this.kvSet(`save:${workId}`, data);
  }

  async deleteSave(workId: string): Promise<void> {
    await this.kvDelete(`save:${workId}`);
  }

  async readSettings(): Promise<Record<string, string>> {
    const v = await this.kvGet<Record<string, string>>('settings');
    return v && typeof v === 'object' ? v : {};
  }

  async writeSettings(data: Record<string, string>): Promise<void> {
    await this.kvSet('settings', data);
  }
}

/* ---------------- Tauri 真实文件目录（exe） ---------------- */

const WRITE_CHUNK = 2 * 1024 * 1024;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + step));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function toBytes(raw: unknown): Uint8Array | null {
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (Array.isArray(raw)) return Uint8Array.from(raw as number[]);
  return null;
}

async function call<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  return invoke<T>(cmd, args);
}

class NativeStore implements CartridgeStore {
  readonly kind = 'native' as const;

  async readWorkFile(workId: string, path: string): Promise<Uint8Array | null> {
    try {
      const raw = await call<unknown>('cartridge_read_file', { workId, path });
      return toBytes(raw);
    } catch {
      return null;
    }
  }

  async writeWorkFile(workId: string, path: string, bytes: Uint8Array): Promise<void> {
    let offset = 0;
    let append = false;
    do {
      const end = Math.min(bytes.length, offset + WRITE_CHUNK);
      const chunk = bytes.subarray(offset, end);
      await call('cartridge_write_file', {
        workId,
        path,
        dataB64: bytesToBase64(chunk),
        append,
      });
      append = true;
      offset = end;
    } while (offset < bytes.length);
  }

  async deleteWorkFile(workId: string, path: string): Promise<void> {
    await call('cartridge_delete_file', { workId, path });
  }

  async listWorkFiles(workId: string): Promise<string[]> {
    try {
      return await call<string[]>('cartridge_list_files', { workId });
    } catch {
      return [];
    }
  }

  async deleteWork(workId: string): Promise<void> {
    await call('cartridge_delete_work', { workId });
  }

  async readInstalled(): Promise<InstalledIndex> {
    const raw = await call<string | null>('cartridge_read_text', { key: 'installed' });
    if (!raw) return EMPTY_INDEX;
    try {
      const v = JSON.parse(raw) as InstalledIndex;
      if (v && typeof v === 'object' && v.works && typeof v.works === 'object') return v;
    } catch {
      /* 损坏按无记录 */
    }
    return EMPTY_INDEX;
  }

  async writeInstalled(index: InstalledIndex): Promise<void> {
    await call('cartridge_write_text', { key: 'installed', data: JSON.stringify(index) });
  }

  async readSave(workId: string): Promise<Record<string, string> | null> {
    const raw = await call<string | null>('cartridge_read_text', { key: `save:${workId}` });
    if (!raw) return null;
    try {
      const v = JSON.parse(raw) as Record<string, string>;
      return v && typeof v === 'object' ? v : null;
    } catch {
      return null;
    }
  }

  async writeSave(workId: string, data: Record<string, string>): Promise<void> {
    await call('cartridge_write_text', { key: `save:${workId}`, data: JSON.stringify(data) });
  }

  async deleteSave(workId: string): Promise<void> {
    await call('cartridge_delete_text', { key: `save:${workId}` });
  }

  async readSettings(): Promise<Record<string, string>> {
    const raw = await call<string | null>('cartridge_read_text', { key: 'settings' });
    if (!raw) return {};
    try {
      const v = JSON.parse(raw) as Record<string, string>;
      return v && typeof v === 'object' ? v : {};
    } catch {
      return {};
    }
  }

  async writeSettings(data: Record<string, string>): Promise<void> {
    await call('cartridge_write_text', { key: 'settings', data: JSON.stringify(data) });
  }
}

let sharedStore: CartridgeStore | null = null;

export function getStore(): CartridgeStore {
  if (!sharedStore) {
    sharedStore = isTauriRuntime() ? new NativeStore() : new WebStore();
  }
  return sharedStore;
}

export function isNativeStore(): boolean {
  return getStore().kind === 'native';
}

export function emptyInstalledIndex(): InstalledIndex {
  return { v: 1, works: {} };
}

export function hasInstalledRecord(index: InstalledIndex, id: string): boolean {
  return Boolean(index.works[id]);
}

export async function setInstalledRecord(record: InstalledWorkRecord): Promise<void> {
  const store = getStore();
  const index = await store.readInstalled();
  const next: InstalledIndex = {
    v: 1,
    works: { ...index.works, [record.id]: record },
  };
  await store.writeInstalled(next);
}

export async function removeInstalledRecord(id: string): Promise<void> {
  const store = getStore();
  const index = await store.readInstalled();
  if (!index.works[id]) return;
  const works = { ...index.works };
  delete works[id];
  await store.writeInstalled({ v: 1, works });
  await store.deleteWork(id);
}
