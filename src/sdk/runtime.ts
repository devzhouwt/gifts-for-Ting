/**
 * 作品运行时 SDK 的宿主实现：
 * 每个已安装作品都会拿到一份「绑定到自己 id」的 SDK 对象（createWorkSdk），
 * 作品代码通过虚拟模块 `@gift/sdk` 拿到的就是它。这样同一份宿主代码可以同时服务任意作品，
 * 存档、道具、资源、BGM 全部按作品隔离。
 */
import { motionOf, reducedMotion, type Quality } from '../core/quality';
import {
  SceneGuide,
  type GuideContent,
} from '../ui/guide';
import { showBubble, showDialog, type BubbleHandle, type DialogHandle, type DialogOptions } from '../ui/workDialog';
import { showGiftReward, type GiftRewardHandle, type GiftRewardOptions } from '../ui/giftReward';
import { mountWorkBgm, type SceneBgmHandle } from '../ui/sceneBgm';
import { goGallery } from '../ui/router';
import {
  clearAllGifts as clearWorkGifts,
  hasGift as hasWorkGift,
  hasGiftInAnyWork as hasAnyWorkGift,
  type PropDef,
} from '../ui/backpack';
import { saveGet as rawSaveGet, saveSet as rawSaveSet, saveRemove as rawSaveRemove } from '../cartridge/saves';
import type { CartridgeManifest } from '../cartridge/types';
import type { WorkAudioController } from '../cartridge/catalog';
import type { AssetProgress, AssetScope } from '../core/sceneAssets';
import type { SceneInstance } from '../scenes/types';

/* ---------------- 进入作品前的选择状态（纯享模式 / 引导） ---------------- */

interface EntryState {
  pure: boolean;
  guide: boolean | null;
}

const entryStates = new Map<string, EntryState>();

/** 宿主在打开详情页前写入：本次进入是否纯享、是否开启引导 */
export function setEntryState(workId: string, state: { pure?: boolean; guide?: boolean | null }): void {
  const cur = entryStates.get(workId) ?? { pure: false, guide: null };
  if (state.pure !== undefined) cur.pure = state.pure;
  if (state.guide !== undefined) cur.guide = state.guide;
  entryStates.set(workId, cur);
}

export function clearEntryState(workId: string): void {
  entryStates.delete(workId);
}

function takePureModeEntry(workId: string): boolean {
  const s = entryStates.get(workId);
  const v = s?.pure ?? false;
  if (s) s.pure = false;
  return v;
}

function takeGuideEntryChoice(workId: string): boolean | null {
  const s = entryStates.get(workId);
  const v = s?.guide ?? null;
  if (s) s.guide = null;
  return v;
}

/* ---------------- 作品资源服务 ---------------- */

export interface ResourceHost {
  /** 从本地存储读取作品文件（大文件按需读取） */
  readFile(path: string): Promise<Uint8Array | null>;
  /** 把 assetUrl() 生成的 URL 还原为作品内相对路径；不是作品资源 URL 时返回 null */
  resolveAssetPath(urlOrPath: string): string | null;
}

/**
 * 作品资源服务：按 manifest.files 清单（entry 除外）管理加载顺序与进度。
 * 卡带文件已经安装在本机，这里负责「按清单顺序读入内存 + 记录进度」，
 * 让作品的入场门控（先等出场资源、再后台补完）与在线下载时代保持同一套语义。
 */
export class WorkResources {
  private readonly order: string[];
  private readonly sizes = new Map<string, number>();
  private readonly loaded = new Map<string, Uint8Array>();
  private readonly tasks = new Map<string, Promise<Uint8Array>>();
  private readonly arrivalPath: string;
  private readonly arrivalBytes: number;
  private totalBytes = 0;
  private started = false;

  constructor(
    manifest: CartridgeManifest,
    private readonly host: ResourceHost,
  ) {
    const files = manifest.files.filter((f) => f.path !== manifest.entry);
    const arrival = files.find((f) => f.arrival) ?? files[0];
    this.arrivalPath = arrival?.path ?? '';
    this.arrivalBytes = arrival?.bytes ?? 0;
    const rest = files.filter((f) => f !== arrival).map((f) => f.path);
    this.order = arrival ? [arrival.path, ...rest] : rest;
    for (const f of files) {
      this.sizes.set(f.path, f.bytes);
      this.totalBytes += f.bytes;
    }
  }

  private load(path: string): Promise<Uint8Array> {
    const hit = this.loaded.get(path);
    if (hit) return Promise.resolve(hit);
    const running = this.tasks.get(path);
    if (running) return running;
    const task = (async () => {
      const size = this.sizes.get(path);
      if (size === undefined) throw new Error(`作品资源未在清单中声明：${path}`);
      const bytes = await this.host.readFile(path);
      if (!bytes) throw new Error(`作品资源缺失：${path}`);
      if (bytes.byteLength !== size) {
        throw new Error(`作品资源不完整：${path}（${bytes.byteLength}/${size}）`);
      }
      this.loaded.set(path, bytes);
      return bytes;
    })();
    this.tasks.set(path, task);
    task.then(
      () => this.tasks.delete(path),
      () => this.tasks.delete(path),
    );
    return task;
  }

  hasArrivalReady(): boolean {
    // 没有任何资源文件的作品直接视为已就绪
    return this.arrivalPath === '' || this.loaded.has(this.arrivalPath);
  }

  isReady(scope: AssetScope): boolean {
    if (scope === 'arrival') return this.hasArrivalReady();
    return this.order.every((p) => this.loaded.has(p));
  }

  getProgress(scope: AssetScope): AssetProgress {
    if (scope === 'arrival') {
      return {
        loaded: this.loaded.has(this.arrivalPath) ? this.arrivalBytes : 0,
        total: this.arrivalBytes,
      };
    }
    let loaded = 0;
    for (const p of this.order) {
      if (this.loaded.has(p)) loaded += this.sizes.get(p) ?? 0;
    }
    return { loaded, total: this.totalBytes };
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    void (async () => {
      for (const p of this.order) {
        if (this.loaded.has(p)) continue;
        try {
          await this.load(p);
        } catch {
          /* 单个资源失败不阻塞后续；入场门控再次请求时会重试 */
        }
      }
    })();
  }

  async ensureArrival(): Promise<void> {
    this.start();
    if (!this.arrivalPath) return;
    await this.load(this.arrivalPath);
  }

  async ensureAll(): Promise<void> {
    this.start();
    let firstErr: unknown = null;
    for (const p of this.order) {
      try {
        await this.load(p);
      } catch (err) {
        if (firstErr === null) firstErr = err;
      }
    }
    if (firstErr !== null) throw firstErr;
  }

  async fetchAsset(pathOrUrl: string): Promise<ArrayBuffer> {
    const path = this.host.resolveAssetPath(pathOrUrl) ?? pathOrUrl;
    const bytes = await this.load(path);
    // 拷贝出独立 ArrayBuffer，避免调用方解析时影响缓存
    return bytes.slice().buffer;
  }
}

/* ---------------- 作品 SDK 对象 ---------------- */

export interface WorkSdkContext {
  id: string;
  manifest: CartridgeManifest;
  /** 该作品 manifest 声明的道具（image 已解析为可用 URL） */
  props: PropDef[];
  /** 作品 BGM 控制器（manifest.bgm 存在时） */
  audio?: WorkAudioController;
  resources: WorkResources;
  /** 把作品内相对路径解析为可用 URL */
  assetUrl(path: string): string;
}

export interface WorkSdk {
  workId: string;
  manifest: CartridgeManifest;
  resources: WorkResources;
  assetUrl(path: string): string;
  motionOf: (q: Quality) => number;
  reducedMotion: boolean;
  findProp(itemId: string): PropDef | undefined;
  hasGift(itemId: string): boolean;
  hasGiftInAnyWork(itemId: string): boolean;
  clearAllGifts(): void;
  showGiftReward(itemId: string, opts?: GiftRewardOptions): GiftRewardHandle;
  showDialog(opts: DialogOptions): DialogHandle;
  showBubble(text: string, opts?: { speaker?: string }): BubbleHandle;
  SceneGuide: typeof SceneGuide;
  takeGuideEntryChoice(): boolean | null;
  takePureModeEntry(): boolean;
  mountBgm(): SceneBgmHandle;
  goGallery(): void;
  saveGet(key: string): string | null;
  saveSet(key: string, value: string): void;
  saveRemove(key: string): void;
  BaseWork: new () => BaseWorkInstance;
}

export interface BaseWorkInstance {
  readonly workId: string;
  readonly manifest: CartridgeManifest;
  readonly save: {
    get(key: string): string | null;
    set(key: string, value: string): void;
    remove(key: string): void;
  };
  assetUrl(path: string): string;
  fetchAsset(pathOrUrl: string): Promise<ArrayBuffer>;
  findProp(itemId: string): PropDef | undefined;
  hasGift(itemId: string): boolean;
  hasGiftInAnyWork(itemId: string): boolean;
  clearGifts(): void;
  showReward(itemId: string, opts?: GiftRewardOptions): GiftRewardHandle;
  showDialog(opts: DialogOptions): DialogHandle;
  showBubble(text: string, opts?: { speaker?: string }): BubbleHandle;
  createGuide(enabled?: boolean): SceneGuide;
  takeGuideChoice(): boolean | null;
  isPureMode(): boolean;
  mountBgm(): SceneBgmHandle;
  goGallery(): void;
  createScene(q: Quality): SceneInstance;
  dispose(): void;
}

export function createWorkSdk(ctx: WorkSdkContext): WorkSdk {
  const { id, manifest } = ctx;
  const saveGet = (key: string): string | null => rawSaveGet(id, key);
  const saveSet = (key: string, value: string): void => rawSaveSet(id, key, value);
  const saveRemove = (key: string): void => rawSaveRemove(id, key);
  const mountBgm = (): SceneBgmHandle =>
    mountWorkBgm({ id, manifest, url: (p) => ctx.assetUrl(p) });

  const sdk = {
    workId: id,
    manifest,
    resources: ctx.resources,
    assetUrl: (path: string) => ctx.assetUrl(path),
    motionOf,
    reducedMotion,
    findProp: (itemId: string) => ctx.props.find((p) => p.id === itemId),
    hasGift: (itemId: string) => hasWorkGift(id, itemId),
    hasGiftInAnyWork: (itemId: string) => hasAnyWorkGift(itemId),
    clearAllGifts: () => clearWorkGifts(id),
    showGiftReward: (itemId: string, opts?: GiftRewardOptions) =>
      showGiftReward(
        { id, title: manifest.title, props: ctx.props, audio: ctx.audio, bgm: manifest.bgm },
        itemId,
        opts,
      ),
    showDialog: (opts: DialogOptions) => showDialog(opts),
    showBubble: (text: string, opts?: { speaker?: string }) => showBubble(text, opts),
    SceneGuide,
    takeGuideEntryChoice: () => takeGuideEntryChoice(id),
    takePureModeEntry: () => takePureModeEntry(id),
    mountBgm,
    goGallery,
    saveGet,
    saveSet,
    saveRemove,
  } as WorkSdk;

  /**
   * 作品基类：把宿主公共能力包成实例方法，作品继承后只需实现 createScene(q)，
   * 需要定制（换气泡样式、换奖励流程等）时覆盖对应方法或直接 import SDK 函数。
   */
  class BaseWork implements BaseWorkInstance {
    readonly workId = id;
    readonly manifest = manifest;
    readonly save = { get: saveGet, set: saveSet, remove: saveRemove };

    assetUrl(path: string): string {
      return ctx.assetUrl(path);
    }
    fetchAsset(pathOrUrl: string): Promise<ArrayBuffer> {
      return ctx.resources.fetchAsset(pathOrUrl);
    }
    findProp(itemId: string): PropDef | undefined {
      return sdk.findProp(itemId);
    }
    hasGift(itemId: string): boolean {
      return sdk.hasGift(itemId);
    }
    hasGiftInAnyWork(itemId: string): boolean {
      return sdk.hasGiftInAnyWork(itemId);
    }
    clearGifts(): void {
      sdk.clearAllGifts();
    }
    showReward(itemId: string, opts?: GiftRewardOptions): GiftRewardHandle {
      return sdk.showGiftReward(itemId, opts);
    }
    showDialog(opts: DialogOptions): DialogHandle {
      return showDialog(opts);
    }
    showBubble(text: string, opts?: { speaker?: string }): BubbleHandle {
      return showBubble(text, opts);
    }
    createGuide(enabled = false): SceneGuide {
      return new SceneGuide(enabled);
    }
    takeGuideChoice(): boolean | null {
      return sdk.takeGuideEntryChoice();
    }
    isPureMode(): boolean {
      return sdk.takePureModeEntry();
    }
    mountBgm(): SceneBgmHandle {
      return mountBgm();
    }
    goGallery(): void {
      goGallery();
    }
    createScene(_q: Quality): SceneInstance {
      throw new Error(`作品 ${id} 需要实现 createScene(q)`);
    }
    dispose(): void {
      /* 子类按需覆盖 */
    }
  }

  sdk.BaseWork = BaseWork;
  return sdk;
}

/* ---------------- 全局桥：虚拟模块 @gift/sdk 通过它拿到绑定到本作品的 SDK ---------------- */

declare global {
  interface Window {
    __GIFT_SHELL__?: {
      sdk: (workId: string) => WorkSdk;
    };
  }
}

/** 宿主启动时注册：给定 workId 返回其 SDK 对象（未找到时抛错） */
export function installSdkBridge(getSdk: (workId: string) => WorkSdk): void {
  window.__GIFT_SHELL__ = { sdk: getSdk };
}

export type { GuideContent };
