/**
 * 作品运行时 SDK（虚拟模块 `@gift/sdk`）的类型契约。
 *
 * 宿主打包作品卡带时，会把 `@gift/sdk` 替换成「绑定到该作品」的运行时对象：
 * 所有函数自动知道自己在哪个作品里（存档、道具、资源、BGM 都按作品隔离），
 * 作品代码只需 `import { ... } from '@gift/sdk'`。
 *
 * 宿主侧真实实现见 ./runtime.ts；本文件只提供类型声明，供 TypeScript 检查作品源码。
 * 通用能力全部由 BaseWork / SDK 提供，作品可以继承 BaseWork 并按需覆盖（类似 Java 继承）。
 */
import type { Quality } from '../core/quality';
import type { FrameCtx, InputState, ParticleScene, SceneInstance, SceneMeta } from '../scenes/types';
import type { GuideContent, GuideProgress } from '../ui/guide';
import type { BubbleHandle, DialogChoiceItem, DialogHandle, DialogOptions } from '../ui/workDialog';
import type { GiftRewardHandle, GiftRewardOptions } from '../ui/giftReward';
import type { SceneBgmHandle } from '../ui/sceneBgm';
import type { AssetProgress, AssetScope } from '../core/sceneAssets';
import type { CartridgeManifest } from '../cartridge/types';
import type { PropDef, PropRarity } from '../ui/backpack';

export type {
  Quality,
  FrameCtx,
  InputState,
  ParticleScene,
  SceneInstance,
  SceneMeta,
  GuideContent,
  GuideProgress,
  BubbleHandle,
  DialogChoiceItem,
  DialogHandle,
  DialogOptions,
  GiftRewardHandle,
  GiftRewardOptions,
  SceneBgmHandle,
  AssetProgress,
  AssetScope,
  CartridgeManifest,
  PropDef,
  PropRarity,
};

/** 当前作品 id（与 manifest.id 一致，也是存档与资源目录的隔离键） */
export declare const workId: string;
/** 当前作品的 manifest（只读） */
export declare const manifest: CartridgeManifest;

/** 作品资源服务：按 manifest.files 清单管理预加载、进度与读取 */
export interface WorkResources {
  /** 出场资源（标了 arrival 的文件）是否已就绪 */
  hasArrivalReady(): boolean;
  /** 指定范围是否全部就绪：'arrival' 只看出场资源，'all' 看全部资源 */
  isReady(scope: AssetScope): boolean;
  /** 字节进度 */
  getProgress(scope: AssetScope): AssetProgress;
  /** 开始后台按清单顺序静默加载全部资源（重复调用无副作用） */
  start(): void;
  /** 确保出场资源就绪（失败会抛出） */
  ensureArrival(): Promise<void>;
  /** 确保全部资源就绪（失败会抛出） */
  ensureAll(): Promise<void>;
  /** 读取资源内容：参数可为资源相对路径（assets/...）或 assetUrl() 返回的 URL */
  fetchAsset(pathOrUrl: string): Promise<ArrayBuffer>;
}
export declare const resources: WorkResources;

/** 把资源相对路径解析成可直接用于 img/audio 的 URL（同步，适用于小体积图片/音频） */
export declare function assetUrl(path: string): string;

/* ---------------- 公共能力：宿主默认实现 ---------------- */
export declare function motionOf(q: Quality): number;
export declare const reducedMotion: boolean;

/** 查该作品 manifest 声明的道具（image 已解析为可用 URL） */
export declare function findProp(itemId: string): PropDef | undefined;
/** 该道具是否已在本作品获得 */
export declare function hasGift(itemId: string): boolean;
/** 任意作品里是否获得过该道具（跨作品判定用） */
export declare function hasGiftInAnyWork(itemId: string): boolean;
/** 清除本作品的全部道具获得记录 */
export declare function clearAllGifts(): void;
/**
 * 弹出奖励弹窗：首次获得自动记入背包（本作品存档的 __gifts 键），重复获得只给一条提示。
 * 道具名称/描述/图片/动效均来自 manifest.props；BGM 解锁提示来自 manifest.bgm。
 */
export declare function showGiftReward(itemId: string, opts?: GiftRewardOptions): GiftRewardHandle;

export declare function showDialog(opts: DialogOptions): DialogHandle;
export declare function showBubble(text: string, opts?: { speaker?: string }): BubbleHandle;

/** 左上角操作引导卡片 */
export declare class SceneGuide {
  constructor(enabled?: boolean);
  readonly isEnabled: boolean;
  show(key: string, content: GuideContent): void;
  hide(): void;
  destroy(): void;
}
/** 取走本次进入作品前用户对「是否开启操作引导」的选择（未询问过返回 null） */
export declare function takeGuideEntryChoice(): boolean | null;
/** 取走本次进入作品是否为纯享模式的标记 */
export declare function takePureModeEntry(): boolean;

/** 按 manifest.bgm 挂载作品 BGM（解锁后出现音乐标志并循环播放；暂停偏好存作品存档） */
export declare function mountBgm(): SceneBgmHandle;

/** 返回作品画廊 */
export declare function goGallery(): void;

/** 作品独立存档（字符串键值，自动持久化到本作品自己的存档文件） */
export declare function saveGet(key: string): string | null;
export declare function saveSet(key: string, value: string): void;
export declare function saveRemove(key: string): void;

/**
 * 作品基类（类似 Java 的父类）：
 * 宿主公共能力（资源、奖励与背包、对话气泡、引导、BGM、存档、纯享模式、返回画廊）都在这里提供默认实现，
 * 作品继承 BaseWork、实现 createScene(q) 即可；需要定制时覆盖对应方法或用 SDK 函数自行编排。
 *
 * ```ts
 * import { BaseWork, type Quality, type SceneInstance } from '@gift/sdk';
 * class MyWork extends BaseWork {
 *   override createScene(q: Quality): SceneInstance { return new MyInstance(q); }
 * }
 * export default MyWork;
 * ```
 */
export declare class BaseWork {
  readonly workId: string;
  readonly manifest: CartridgeManifest;
  /** 作品独立存档的便捷入口 */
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
  /** 子类必须实现：按画质档位创建一个场景实例（缩略图与详情共用） */
  createScene(q: Quality): SceneInstance;
  /** 子类可选实现：作品卸载/重载时的清理 */
  dispose(): void;
}
