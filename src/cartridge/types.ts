/**
 * 卡带（作品包）格式与宿主存储接口。
 *
 * 卡带是一个文件集合：
 *   manifest.json   作品元信息 + 道具声明 + 文件清单（字节数 / sha256）
 *   code/index.js   作品入口（CommonJS，宿主注入 three 与 @gift/sdk）
 *   assets/**       作品资源（点云、图片、音频等）
 * 分发时整体打成一个 zip；在线安装按文件清单做文件级增量，手动上传统一解包到同一作品目录。
 */

export type WorkPropRarity = 'common' | 'rare';

/** 作品在 manifest 里声明的道具（宿主「我的背包」自动汇总所有已安装作品的道具） */
export interface CartridgeProp {
  id: string;
  name: string;
  tag: string;
  rarity?: WorkPropRarity;
  desc: string;
  /** 稀有道具的获得方式说明（卡片名称下方展示） */
  obtain?: string;
  /** 图片资源路径（相对作品根目录，如 assets/art-words/zhou.webp） */
  image?: string;
  /** 奖励弹窗描述文字的专属动效名（对应 styles.css 的 .gift-desc--<mood>） */
  mood?: string;
}

export interface CartridgeBgm {
  /** 音频资源路径 */
  audio: string;
  /** 曲名（音乐开关的提示文字） */
  trackName: string;
  /** 解锁该 BGM 的道具 id（持有时才在场景中出现并播放） */
  unlockProp?: string;
}

/** 进入作品前的通用询问规则（由宿主按 manifest 自动处理） */
export interface CartridgeEntryRules {
  /** 是否询问「开启操作引导」 */
  guidePrompt?: boolean;
  /** 集齐这些道具后才弹窗询问引导；未集齐时默认开启引导、不询问（缺省表示每次询问） */
  guideAskProps?: string[];
  /** 集齐该作品全部道具后，是否先询问是否进入纯享（纯欣赏）模式 */
  purePrompt?: boolean;
}

export interface CartridgeFile {
  /** 相对作品根目录的路径，如 code/index.js / assets/santa-points.bin */
  path: string;
  bytes: number;
  sha256: string;
  /** 首次入场只强制等待它（其余资源后台预下载）：缺省表示资源清单第一项 */
  arrival?: boolean;
}

export interface CartridgeManifest {
  format: 1;
  /** 作品唯一 id（同时是路由 id、存档目录 id、卡片 data-id） */
  id: string;
  title: string;
  subtitle: string;
  /** 卡片强调色 */
  accent: string;
  /** 详情页操作提示 */
  hint: string;
  hintTouch?: string;
  /** 全屏出场仪式时长（秒） */
  intro?: number;
  version: string;
  description?: string;
  changelog?: string;
  /** 作品入口脚本（相对作品根目录） */
  entry: string;
  props: CartridgeProp[];
  bgm?: CartridgeBgm;
  entryRules?: CartridgeEntryRules;
  /** 可选静态封面图（相对路径）：加载前/加载失败/静态缩略图模式展示 */
  cover?: string;
  /** 主页缩略图模式：live=实时 WebGL 缩略图（默认），cover=只用静态封面图 */
  thumbnail?: 'live' | 'cover';
  files: CartridgeFile[];
}

export type WorkSourceKind = 'builtin' | 'remote' | 'upload';

/** 外部安装（在线下载或本地 zip）的作品记录；与内置作品同 id 时覆盖内置版本 */
export interface InstalledWorkRecord {
  id: string;
  version: string;
  installedAt: number;
  /** source=builtin 时的内置清单摘要：内置构建内容变化时即使版本号未变也会自动重装 */
  digest?: string;
  /** builtin=随安装包自带；remote=Gitee 在线安装/更新；upload=本地 zip 装载 */
  source: WorkSourceKind;
}

export interface InstalledIndex {
  v: 1;
  works: Record<string, InstalledWorkRecord>;
}

/** 远程发行仓库的 index.json 条目 */
export interface CatalogEntry {
  id: string;
  version: string;
  name?: string;
  subtitle?: string;
  description?: string;
  changelog?: string;
  /** 卡带解包后的总字节数 */
  size?: number;
  /** 作品 manifest 在仓库中的路径，如 works/tree13/manifest.json */
  manifest: string;
}

export interface CatalogIndex {
  format: 1;
  updatedAt?: string;
  works: CatalogEntry[];
}

/** 发行仓库配置（设置页填写，保存在本地） */
export interface RepoSettings {
  owner: string;
  repo: string;
  branch: string;
  token: string;
}

/** 作品文件与存档的统一存储接口：网页版用 IndexedDB 虚拟目录，exe 版用真实文件目录 */
export interface CartridgeStore {
  readonly kind: 'web' | 'native';
  /** 作品文件（卡带解包后的目录） */
  readWorkFile(workId: string, path: string): Promise<Uint8Array | null>;
  writeWorkFile(workId: string, path: string, bytes: Uint8Array): Promise<void>;
  deleteWorkFile(workId: string, path: string): Promise<void>;
  listWorkFiles(workId: string): Promise<string[]>;
  deleteWork(workId: string): Promise<void>;
  /** 已安装作品索引 */
  readInstalled(): Promise<InstalledIndex>;
  writeInstalled(index: InstalledIndex): Promise<void>;
  /** 每个作品独立的存档（一个 JSON 对象：key → 字符串值） */
  readSave(workId: string): Promise<Record<string, string> | null>;
  writeSave(workId: string, data: Record<string, string>): Promise<void>;
  deleteSave(workId: string): Promise<void>;
  /** 宿主级设置（Gitee 仓库、token、迁移标记等） */
  readSettings(): Promise<Record<string, string>>;
  writeSettings(data: Record<string, string>): Promise<void>;
}

/** 随安装包分发的内置作品索引（public/cartridges/index.json，构建脚本生成） */
export interface BuiltinWorkEntry {
  id: string;
  version: string;
  /** 内置卡带所在目录（相对站点根，如 cartridges/tree13） */
  dir: string;
}

export interface BuiltinIndex {
  format: 1;
  works: BuiltinWorkEntry[];
}
