/**
 * 卡带（作品包）注册表与加载器：
 * - 启动时同步内置作品（public/cartridges/index.json 描述，走与外部作品相同的「写入存储 → 从存储加载」流程）；
 * - 从存储读取每个已安装作品的 manifest，加载小资源（图片/音频）并执行入口脚本，得到场景工厂；
 * - 安装 / 更新（Gitee 远端增量）/ 本地 zip 装载 / 卸载 / 恢复内置版本；
 * - 维护「已安装作品目录」（catalog），供画廊、背包、奖励弹窗等公共 UI 使用。
 */
import * as THREE from 'three';
import { unzipSync } from 'fflate';
import type {
  BuiltinWorkEntry,
  CartridgeFile,
  CartridgeManifest,
  CatalogEntry,
  CatalogIndex,
  InstalledWorkRecord,
  RepoSettings,
  WorkSourceKind,
} from './types';
import { getStore, removeInstalledRecord, setInstalledRecord } from './store';
import { deleteWorkSave, initSaves, loadWorkSave } from './saves';
import { setCatalogWorks, type CatalogWork, type WorkAudioController } from './catalog';
import { createWorkAudio } from '../ui/sceneBgm';
import { fetchGiteeFile, fetchRemoteIndex, normalizeRepoSettings } from './remote';
import { createWorkSdk, installSdkBridge, WorkResources, type WorkSdk } from '../sdk/runtime';
import { notifyBackpackChange, type PropDef } from '../ui/backpack';
import type { Quality } from '../core/quality';
import type { ParticleScene, SceneInstance } from '../scenes/types';

type WorkLike = {
  createScene(q: Quality): SceneInstance;
  dispose?: () => void;
};

export interface WorkRuntime {
  readonly id: string;
  readonly manifest: CartridgeManifest;
  readonly source: WorkSourceKind;
  readonly installedAt: number;
  /** 已读入内存的作品文件（小资源启动即读入，大资源按需读入） */
  readonly files: Map<string, Uint8Array>;
  readonly blobUrls: Map<string, string>;
  readonly urlToPath: Map<string, string>;
  /** manifest 声明的道具（image 已解析成可用 URL） */
  readonly props: PropDef[];
  readonly audio?: WorkAudioController;
  readonly resources: WorkResources;
  readonly sdk: WorkSdk;
  /** 加载成功后的场景工厂；脚本出错时为 undefined（error 说明原因） */
  readonly scene?: ParticleScene;
  readonly coverUrl?: string;
  readonly error?: string;
  readonly work?: WorkLike;
}

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/i;
const SHA_RE = /^[0-9a-f]{64}$/i;

let storeRef: ReturnType<typeof getStore> | null = null;
let builtinEntries: BuiltinWorkEntry[] = [];
let runtimes = new Map<string, WorkRuntime>();
/** 作品 id → SDK 对象：作品脚本求值期间（尚未放进 runtimes 前）虚拟模块 @gift/sdk 就要能取到它 */
const sdkByWork = new Map<string, WorkSdk>();
let refreshSeq = 0;
const listeners = new Set<() => void>();

function requireStore(): ReturnType<typeof getStore> {
  if (!storeRef) storeRef = getStore();
  return storeRef;
}

/* ---------------- 版本与校验 ---------------- */

function versionParts(v: string): number[] {
  return v
    .split(/[^0-9]+/)
    .filter((s) => s.length > 0)
    .map((n) => parseInt(n, 10) || 0);
}

/** 比较点分版本号：a > b 返回正数，相等返回 0 */
export function compareVersions(a: string, b: string): number {
  const x = versionParts(a);
  const y = versionParts(b);
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  try {
    const digest = await subtle.digest('SHA-256', bytes as unknown as BufferSource);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

async function verifyFile(f: { path: string; bytes: number; sha256: string }, bytes: Uint8Array): Promise<void> {
  if (bytes.byteLength !== f.bytes) {
    throw new Error(`文件大小不符：${f.path}（${bytes.byteLength}/${f.bytes}）`);
  }
  const hash = await sha256Hex(bytes);
  if (hash !== null && hash !== f.sha256.toLowerCase()) {
    throw new Error(`文件校验失败：${f.path}`);
  }
}

function isSafeRelPath(p: string): boolean {
  if (!p || p.startsWith('/') || p.includes('\\') || p.includes('\0')) return false;
  return p.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

/** 校验并规整 manifest（来自内置/远端/本地 zip 的清单都走这里） */
export function parseManifest(raw: unknown): CartridgeManifest {
  const m = raw as Partial<CartridgeManifest> | null;
  if (!m || typeof m !== 'object') throw new Error('manifest 不是对象');
  if (m.format !== 1) throw new Error('不支持的卡带格式（需要 format: 1）');
  if (typeof m.id !== 'string' || !ID_RE.test(m.id)) throw new Error('manifest.id 不合法');
  if (typeof m.title !== 'string' || !m.title.trim()) throw new Error('manifest.title 不能为空');
  if (typeof m.version !== 'string' || !m.version.trim()) throw new Error('manifest.version 不能为空');
  if (typeof m.entry !== 'string' || !isSafeRelPath(m.entry)) throw new Error('manifest.entry 不合法');
  if (!Array.isArray(m.files) || m.files.length === 0) throw new Error('manifest.files 不能为空');
  const seen = new Set<string>();
  const files: CartridgeFile[] = m.files.map((f) => {
    const file = f as Partial<CartridgeFile>;
    if (!file || typeof file.path !== 'string' || !isSafeRelPath(file.path) || file.path === 'manifest.json') {
      throw new Error(`manifest.files 中存在非法路径：${String(file?.path)}`);
    }
    if (seen.has(file.path)) throw new Error(`manifest.files 路径重复：${file.path}`);
    seen.add(file.path);
    if (typeof file.bytes !== 'number' || !Number.isFinite(file.bytes) || file.bytes < 0) {
      throw new Error(`manifest.files 字节数不合法：${file.path}`);
    }
    if (typeof file.sha256 !== 'string' || !SHA_RE.test(file.sha256)) {
      throw new Error(`manifest.files 缺少 sha256：${file.path}`);
    }
    const out: CartridgeFile = { path: file.path, bytes: file.bytes, sha256: file.sha256.toLowerCase() };
    if (file.arrival) out.arrival = true;
    return out;
  });
  if (!seen.has(m.entry)) throw new Error(`manifest.entry 不在 files 清单中：${m.entry}`);
  const props = (Array.isArray(m.props) ? m.props : []).map((p) => {
    const prop = p as Partial<CartridgeManifest['props'][number]>;
    if (!prop || typeof prop.id !== 'string' || !prop.id || typeof prop.name !== 'string') {
      throw new Error('manifest.props 条目缺少 id / name');
    }
    const out: CartridgeManifest['props'][number] = {
      id: prop.id,
      name: prop.name,
      tag: typeof prop.tag === 'string' ? prop.tag : '',
      desc: typeof prop.desc === 'string' ? prop.desc : '',
    };
    if (prop.rarity === 'common' || prop.rarity === 'rare') out.rarity = prop.rarity;
    if (typeof prop.obtain === 'string') out.obtain = prop.obtain;
    if (typeof prop.image === 'string' && prop.image) {
      if (!seen.has(prop.image)) throw new Error(`道具图片不在 files 清单中：${prop.image}`);
      out.image = prop.image;
    }
    if (typeof prop.mood === 'string' && prop.mood) out.mood = prop.mood;
    return out;
  });
  const bgm = m.bgm;
  if (bgm) {
    if (typeof bgm.audio !== 'string' || !seen.has(bgm.audio) || typeof bgm.trackName !== 'string') {
      throw new Error('manifest.bgm 配置不合法（audio 必须在 files 清单中）');
    }
  }
  if (m.cover !== undefined && (typeof m.cover !== 'string' || !seen.has(m.cover))) {
    throw new Error('manifest.cover 必须在 files 清单中');
  }
  const out: CartridgeManifest = {
    format: 1,
    id: m.id,
    title: m.title,
    subtitle: typeof m.subtitle === 'string' ? m.subtitle : '',
    accent: typeof m.accent === 'string' && m.accent ? m.accent : '#5fe3a1',
    hint: typeof m.hint === 'string' ? m.hint : '',
    version: m.version,
    entry: m.entry,
    props,
    files,
  };
  if (typeof m.hintTouch === 'string') out.hintTouch = m.hintTouch;
  if (typeof m.intro === 'number' && Number.isFinite(m.intro)) out.intro = m.intro;
  if (typeof m.description === 'string') out.description = m.description;
  if (typeof m.changelog === 'string') out.changelog = m.changelog;
  if (bgm) out.bgm = { audio: bgm.audio, trackName: bgm.trackName, ...(bgm.unlockProp ? { unlockProp: bgm.unlockProp } : {}) };
  if (m.entryRules && typeof m.entryRules === 'object') {
    const r = m.entryRules;
    const rules: NonNullable<CartridgeManifest['entryRules']> = {};
    if (typeof r.guidePrompt === 'boolean') rules.guidePrompt = r.guidePrompt;
    if (Array.isArray(r.guideAskProps)) rules.guideAskProps = r.guideAskProps.filter((x): x is string => typeof x === 'string');
    if (typeof r.purePrompt === 'boolean') rules.purePrompt = r.purePrompt;
    out.entryRules = rules;
  }
  if (m.cover) out.cover = m.cover;
  if (m.thumbnail === 'cover' || m.thumbnail === 'live') out.thumbnail = m.thumbnail;
  return out;
}

/* ---------------- 运行时加载 ---------------- */

const EAGER_EXT_SKIP = '.bin';

async function createRuntime(manifest: CartridgeManifest, source: WorkSourceKind, installedAt: number): Promise<WorkRuntime> {
  const s = requireStore();
  const id = manifest.id;
  const files = new Map<string, Uint8Array>();
  const blobUrls = new Map<string, string>();
  const urlToPath = new Map<string, string>();

  // 图片/音频等小资源启动即读入内存（assetUrl 需要同步可用）；点云 .bin 按需读入
  for (const f of manifest.files) {
    if (f.path.endsWith(EAGER_EXT_SKIP) || f.path === manifest.entry) continue;
    const bytes = await s.readWorkFile(id, f.path);
    if (bytes) files.set(f.path, bytes);
  }

  const assetUrl = (path: string): string => {
    const hit = blobUrls.get(path);
    if (hit) return hit;
    const bytes = files.get(path);
    if (!bytes) throw new Error(`资源 ${path} 未预加载，无法生成 URL`);
    const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart]));
    blobUrls.set(path, url);
    urlToPath.set(url, path);
    return url;
  };

  const props: PropDef[] = manifest.props.map((p) => {
    let image: string | undefined;
    if (p.image && files.has(p.image)) {
      try {
        image = assetUrl(p.image);
      } catch {
        image = undefined;
      }
    }
    return {
      id: p.id,
      name: p.name,
      tag: p.tag,
      rarity: p.rarity ?? 'common',
      desc: p.desc,
      obtain: p.obtain,
      image,
      mood: p.mood,
    };
  });

  const audio = createWorkAudio({ id, manifest, url: (path: string) => assetUrl(path) });
  const resources = new WorkResources(manifest, {
    readFile: async (path: string) => {
      const hit = files.get(path);
      if (hit) return hit;
      const bytes = await s.readWorkFile(id, path);
      if (bytes) files.set(path, bytes);
      return bytes;
    },
    resolveAssetPath: (urlOrPath: string) => {
      const byUrl = urlToPath.get(urlOrPath);
      if (byUrl) return byUrl;
      return manifest.files.some((f) => f.path === urlOrPath) ? urlOrPath : null;
    },
  });
  const sdk = createWorkSdk({ id, manifest, props, audio, resources, assetUrl });
  sdkByWork.set(id, sdk);

  let coverUrl: string | undefined;
  if (manifest.cover && files.has(manifest.cover)) {
    try {
      coverUrl = assetUrl(manifest.cover);
    } catch {
      coverUrl = undefined;
    }
  }

  // 作品脚本可能同步读取自己的存档（模块顶层），先确保存档已在内存
  await loadWorkSave(id);

  let scene: ParticleScene | undefined;
  let error: string | undefined;
  let work: WorkLike | null = null;
  try {
    const entryBytes = await s.readWorkFile(id, manifest.entry);
    if (!entryBytes) throw new Error(`入口脚本缺失：${manifest.entry}`);
    const code = new TextDecoder().decode(entryBytes);
    const moduleObj: { exports: unknown } = { exports: {} };
    const requireFn = (name: string): unknown => {
      if (name === 'three') return THREE;
      if (name === '@gift/sdk') return sdk;
      throw new Error(`作品代码引用了不支持的模块：${name}`);
    };
    const fn = new Function('require', 'module', 'exports', `${code}\n//# sourceURL=cartridge://${id}/${manifest.entry}`);
    fn(requireFn, moduleObj, moduleObj.exports);
    const exported = (moduleObj.exports as { default?: unknown } | null)?.default ?? moduleObj.exports;
    if (typeof exported === 'function') {
      work = new (exported as new () => WorkLike)();
    } else if (exported && typeof exported === 'object' && typeof (exported as WorkLike).createScene === 'function') {
      work = exported as WorkLike;
    }
    if (!work || typeof work.createScene !== 'function') {
      throw new Error('作品入口需要导出 BaseWork 子类（或带 createScene 方法的对象）');
    }
    const w = work;
    scene = {
      meta: {
        id,
        title: manifest.title,
        subtitle: manifest.subtitle,
        accent: manifest.accent,
        hint: manifest.hint,
        hintTouch: manifest.hintTouch,
        intro: manifest.intro,
        guidePrompt: Boolean(manifest.entryRules?.guidePrompt),
      },
      create: (q: Quality) => w.createScene(q),
    };
  } catch (err) {
    console.error(`[cartridge] 作品 ${id} 脚本加载失败`, err);
    error = err instanceof Error ? err.message : String(err);
    work = null;
    scene = undefined;
  }

  return {
    id,
    manifest,
    source,
    installedAt,
    files,
    blobUrls,
    urlToPath,
    props,
    audio,
    resources,
    sdk,
    scene,
    coverUrl,
    error,
    work: work ?? undefined,
  };
}

function disposeRuntime(rt: WorkRuntime | undefined): void {
  if (!rt) return;
  try {
    rt.work?.dispose?.();
  } catch (err) {
    console.warn('[cartridge] 作品 dispose 失败', err);
  }
  for (const url of rt.blobUrls.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* 忽略 */
    }
  }
}

async function loadRuntimeFromStore(id: string): Promise<WorkRuntime | null> {
  const s = requireStore();
  const index = await s.readInstalled();
  const rec = index.works[id];
  if (!rec) return null;
  const manifestBytes = await s.readWorkFile(id, 'manifest.json');
  if (!manifestBytes) throw new Error(`作品 ${id} 缺少 manifest.json`);
  const manifest = parseManifest(JSON.parse(new TextDecoder().decode(manifestBytes)));
  if (manifest.id !== id) throw new Error(`作品 manifest.id（${manifest.id}）与安装目录（${id}）不一致`);
  return createRuntime(manifest, rec.source, rec.installedAt);
}

function replaceRuntime(rt: WorkRuntime | null, id?: string): void {
  if (rt) {
    disposeRuntime(runtimes.get(rt.id));
    runtimes.set(rt.id, rt);
  } else if (id) {
    disposeRuntime(runtimes.get(id));
    runtimes.delete(id);
  }
}

function orderedRuntimes(): WorkRuntime[] {
  const out: WorkRuntime[] = [];
  const taken = new Set<string>();
  for (const entry of builtinEntries) {
    const rt = runtimes.get(entry.id);
    if (rt) {
      out.push(rt);
      taken.add(rt.id);
    }
  }
  const rest = [...runtimes.values()].filter((rt) => !taken.has(rt.id));
  rest.sort((a, b) => a.installedAt - b.installedAt || a.id.localeCompare(b.id));
  out.push(...rest);
  return out;
}

function refreshCatalog(): void {
  const list: CatalogWork[] = orderedRuntimes().map((rt) => ({
    id: rt.id,
    title: rt.manifest.title,
    subtitle: rt.manifest.subtitle,
    version: rt.manifest.version,
    source: rt.source,
    description: rt.manifest.description,
    props: rt.props,
    cover: rt.coverUrl,
    thumbnail: rt.manifest.thumbnail ?? 'live',
    audio: rt.audio,
  }));
  setCatalogWorks(list);
  notifyBackpackChange();
  refreshSeq++;
  for (const cb of listeners) cb();
}

/* ---------------- 内置作品 ---------------- */

function builtinUrl(rel: string): string {
  return new URL(rel, document.baseURI).href;
}

async function fetchBuiltinIndex(): Promise<BuiltinWorkEntry[]> {
  try {
    const res = await fetch(builtinUrl('cartridges/index.json'), { cache: 'no-cache' });
    if (!res.ok) return [];
    const json = (await res.json()) as { format?: number; works?: unknown };
    if (!json || json.format !== 1 || !Array.isArray(json.works)) return [];
    return (json.works as BuiltinWorkEntry[]).filter(
      (w) => w && typeof w.id === 'string' && typeof w.dir === 'string' && ID_RE.test(w.id),
    );
  } catch {
    return [];
  }
}

async function fetchBuiltinManifest(entry: BuiltinWorkEntry): Promise<{ manifest: CartridgeManifest; raw: Uint8Array }> {
  const res = await fetch(builtinUrl(`${entry.dir}/manifest.json`), { cache: 'no-cache' });
  if (!res.ok) throw new Error(`内置作品清单读取失败：${entry.id}（HTTP ${res.status}）`);
  const raw = new Uint8Array(await res.arrayBuffer());
  const manifest = parseManifest(JSON.parse(new TextDecoder().decode(raw)));
  if (manifest.id !== entry.id) throw new Error(`内置作品 ${entry.id} 的 manifest.id 不一致`);
  return { manifest, raw };
}

async function applyWorkFiles(
  id: string,
  manifest: CartridgeManifest,
  manifestBytes: Uint8Array,
  writeFile: (path: string, bytes: Uint8Array) => Promise<void>,
): Promise<void> {
  const s = requireStore();
  const wanted = new Set(manifest.files.map((f) => f.path));
  // 清理旧版本遗留的零散文件
  const existing = await s.listWorkFiles(id);
  for (const p of existing) {
    if (p === 'manifest.json' || wanted.has(p)) continue;
    try {
      await s.deleteWorkFile(id, p);
    } catch {
      /* 忽略单个清理失败 */
    }
  }
  await writeFile('manifest.json', manifestBytes);
}

/** 安装/更新内置作品：逐文件从安装包读取并校验后写入本地存储，再写 manifest.json 与安装记录 */
async function installBuiltin(entry: BuiltinWorkEntry, manifest: CartridgeManifest, manifestBytes: Uint8Array): Promise<void> {
  const s = requireStore();
  // 本地已存在且 sha256 一致的文件直接复用（内置构建内容变化时只重写有变化的文件）
  const reusable = new Map<string, string>();
  try {
    const oldRaw = await s.readWorkFile(entry.id, 'manifest.json');
    if (oldRaw) {
      const oldManifest = parseManifest(JSON.parse(new TextDecoder().decode(oldRaw)));
      if (oldManifest.id === entry.id) {
        for (const f of oldManifest.files) reusable.set(f.path, f.sha256.toLowerCase());
      }
    }
  } catch {
    /* 旧清单不可读：按全量写入处理 */
  }
  const existing = await s.listWorkFiles(entry.id);
  const existingSet = new Set(existing);
  const written = new Set<string>();
  for (const f of manifest.files) {
    if (reusable.get(f.path) === f.sha256.toLowerCase() && existingSet.has(f.path)) {
      written.add(f.path);
      continue;
    }
    const res = await fetch(builtinUrl(`${entry.dir}/${f.path}`));
    if (!res.ok) throw new Error(`内置作品文件读取失败：${f.path}（HTTP ${res.status}）`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    await verifyFile(f, bytes);
    await s.writeWorkFile(entry.id, f.path, bytes);
    written.add(f.path);
    // 大文件写完后释放引用，等待下一轮 GC
    if (f.bytes > 4_000_000) await new Promise((r) => setTimeout(r, 0));
  }
  // 清理旧版本遗留文件（不在新清单中的）
  for (const p of existing) {
    if (p === 'manifest.json' || written.has(p)) continue;
    try {
      await s.deleteWorkFile(entry.id, p);
    } catch {
      /* 忽略 */
    }
  }
  await s.writeWorkFile(entry.id, 'manifest.json', manifestBytes);
  const digest = (await sha256Hex(manifestBytes)) ?? undefined;
  await setInstalledRecord({
    id: entry.id,
    version: manifest.version,
    installedAt: Date.now(),
    source: 'builtin',
    digest,
  });
}

/** 启动时同步内置作品：未安装则安装；内置构建内容（清单摘要）变化则重装；
 *  外部安装（在线更新 / 本地装载）覆盖的版本保持不动 */
async function syncBuiltinWorks(): Promise<void> {
  const s = requireStore();
  for (const entry of builtinEntries) {
    try {
      const index = await s.readInstalled();
      const rec = index.works[entry.id];
      if (rec && rec.source !== 'builtin') continue;
      const { manifest, raw } = await fetchBuiltinManifest(entry);
      if (rec) {
        const existingManifest = await s.readWorkFile(entry.id, 'manifest.json');
        if (existingManifest !== null) {
          const digest = await sha256Hex(raw);
          // 有摘要按内容判断（旧版本安装没有摘要 → 视为需重装一次以补齐）；
          // 拿不到摘要时退回版本号比较
          const unchanged =
            digest !== null
              ? rec.digest === digest
              : rec.digest === undefined && compareVersions(manifest.version, rec.version) <= 0;
          if (unchanged) continue;
        }
      }
      await installBuiltin(entry, manifest, raw);
    } catch (err) {
      console.warn(`[cartridge] 同步内置作品 ${entry.id} 失败`, err);
    }
  }
}

/* ---------------- 已安装作品加载 ---------------- */

async function loadAllInstalled(): Promise<void> {
  const s = requireStore();
  const index = await s.readInstalled();
  const next = new Map<string, WorkRuntime>();
  for (const [id, rec] of Object.entries(index.works)) {
    try {
      const rt = await loadRuntimeFromStore(id);
      if (rt) next.set(id, rt);
    } catch (err) {
      console.warn(`[cartridge] 加载作品 ${id} 失败`, err);
      // 内置作品文件损坏：尝试直接重装一次
      const entry = builtinEntries.find((e) => e.id === id);
      if (entry && rec.source === 'builtin') {
        try {
          const { manifest, raw } = await fetchBuiltinManifest(entry);
          await installBuiltin(entry, manifest, raw);
          const rt = await loadRuntimeFromStore(id);
          if (rt) next.set(id, rt);
        } catch (retryErr) {
          console.warn(`[cartridge] 重装内置作品 ${id} 失败`, retryErr);
        }
      }
    }
  }
  for (const old of runtimes.values()) disposeRuntime(old);
  runtimes = next;
}

/** 宿主启动入口：初始化存储、迁移旧存档、同步内置作品、加载全部已安装作品并刷新目录 */
export async function initCartridges(): Promise<void> {
  const s = requireStore();
  installSdkBridge((workId) => {
    const sdk = sdkByWork.get(workId);
    if (!sdk) throw new Error(`作品「${workId}」尚未加载，无法获取 SDK`);
    return sdk;
  });
  await initSaves(s);
  builtinEntries = await fetchBuiltinIndex();
  await syncBuiltinWorks();
  await loadAllInstalled();
  refreshCatalog();
}

/* ---------------- 对外查询 ---------------- */

export function getWorkRuntimes(): WorkRuntime[] {
  return orderedRuntimes();
}

export function getWorkRuntime(id: string): WorkRuntime | undefined {
  return runtimes.get(id);
}

export function getBuiltinEntries(): BuiltinWorkEntry[] {
  return [...builtinEntries];
}

export function isBuiltinWork(id: string): boolean {
  return builtinEntries.some((e) => e.id === id);
}

export function subscribeWorks(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** 目录刷新序号：每次安装/卸载/更新后递增，UI 可用它判断是否过期 */
export function getCatalogRevision(): number {
  return refreshSeq;
}

export async function readInstalledIndex(): Promise<Record<string, InstalledWorkRecord>> {
  try {
    return (await requireStore().readInstalled()).works;
  } catch {
    return {};
  }
}

/* ---------------- 安装 / 卸载 / 更新 ---------------- */

async function writeWorkFiles(
  id: string,
  manifest: CartridgeManifest,
  manifestBytes: Uint8Array,
  files: Map<string, Uint8Array>,
): Promise<void> {
  const s = requireStore();
  for (const [path, bytes] of files) {
    await s.writeWorkFile(id, path, bytes);
  }
  await applyWorkFiles(id, manifest, manifestBytes, async (path, bytes) => {
    await s.writeWorkFile(id, path, bytes);
  });
}

async function activateAfterInstall(id: string): Promise<void> {
  const rt = await loadRuntimeFromStore(id);
  replaceRuntime(rt, id);
  refreshCatalog();
}

function encodeManifest(manifest: CartridgeManifest): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(manifest, null, 2));
}

async function assertNewerVersion(id: string, nextVersion: string): Promise<string | null> {
  const cur = (await requireStore().readInstalled()).works[id];
  if (!cur) return null;
  if (compareVersions(nextVersion, cur.version) <= 0) {
    throw new Error(`已安装 v${cur.version}，仅支持安装更高版本（当前包为 v${nextVersion}）`);
  }
  return cur.version;
}

/** 本地 zip 装载：校验清单与文件哈希后解包安装到同一作品目录（只支持更高版本或全新作品） */
export async function installWorkFromZip(data: Uint8Array): Promise<{ id: string; version: string }> {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(data);
  } catch {
    throw new Error('不是有效的 zip 文件');
  }
  const names = Object.keys(entries).filter((n) => !n.endsWith('/'));
  let prefix = '';
  if (!names.includes('manifest.json')) {
    const candidates = names.filter((n) => n.endsWith('/manifest.json') && n.split('/').length === 2);
    if (candidates.length !== 1) {
      throw new Error('zip 根目录（或唯一一级目录内）缺少 manifest.json');
    }
    prefix = candidates[0].slice(0, -'manifest.json'.length);
  }
  const manifestRaw = entries[`${prefix}manifest.json`];
  if (!manifestRaw) throw new Error('zip 中缺少 manifest.json');
  let manifest: CartridgeManifest;
  try {
    manifest = parseManifest(JSON.parse(new TextDecoder().decode(manifestRaw)));
  } catch (err) {
    throw new Error(`卡带清单不合法：${err instanceof Error ? err.message : String(err)}`);
  }
  await assertNewerVersion(manifest.id, manifest.version);

  const files = new Map<string, Uint8Array>();
  for (const f of manifest.files) {
    const bytes = entries[`${prefix}${f.path}`];
    if (!bytes) throw new Error(`zip 中缺少文件：${f.path}`);
    await verifyFile(f, bytes);
    files.set(f.path, bytes);
  }
  await writeWorkFiles(manifest.id, manifest, encodeManifest(manifest), files);
  await setInstalledRecord({ id: manifest.id, version: manifest.version, installedAt: Date.now(), source: 'upload' });
  await activateAfterInstall(manifest.id);
  return { id: manifest.id, version: manifest.version };
}

export interface RemoteUpdateResult {
  id: string;
  version: string;
  /** 本次新下载的文件数 */
  downloaded: number;
  /** 命中本地同哈希文件而跳过的文件数 */
  skipped: number;
}

function dirnameOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

/** 从 Gitee 发行仓库安装/增量更新作品：按文件 sha256 只下载有变化的文件，全部校验通过后再落盘 */
export async function installRemoteEntry(
  entry: CatalogEntry,
  repoInput: RepoSettings,
  onProgress?: (message: string) => void,
): Promise<RemoteUpdateResult> {
  const s = requireStore();
  const repo = normalizeRepoSettings(repoInput);
  const manifestBytes = await fetchGiteeFile(repo, entry.manifest);
  let manifest: CartridgeManifest;
  try {
    manifest = parseManifest(JSON.parse(new TextDecoder().decode(manifestBytes)));
  } catch (err) {
    throw new Error(`远端卡带清单不合法：${err instanceof Error ? err.message : String(err)}`);
  }
  if (manifest.id !== entry.id) throw new Error('远端清单与目录条目的作品 id 不一致');
  await assertNewerVersion(manifest.id, manifest.version);

  // 当前本地已装版本的文件哈希（内置或之前安装的版本），用于文件级增量
  const installedHashes = new Map<string, string>();
  const oldManifestBytes = await s.readWorkFile(manifest.id, 'manifest.json');
  if (oldManifestBytes) {
    try {
      const oldManifest = parseManifest(JSON.parse(new TextDecoder().decode(oldManifestBytes)));
      for (const f of oldManifest.files) installedHashes.set(f.path, f.sha256);
    } catch {
      /* 旧清单损坏则全量下载 */
    }
  }

  const dir = dirnameOf(entry.manifest);
  const staged = new Map<string, Uint8Array>();
  let downloaded = 0;
  let skipped = 0;
  const total = manifest.files.length;
  for (let i = 0; i < total; i++) {
    const f = manifest.files[i];
    if (installedHashes.get(f.path) === f.sha256) {
      const local = await s.readWorkFile(manifest.id, f.path);
      if (local && local.byteLength === f.bytes) {
        skipped++;
        continue;
      }
    }
    onProgress?.(`正在下载 ${f.path}（${i + 1}/${total}）`);
    const repoPath = dir ? `${dir}/${f.path}` : f.path;
    const bytes = await fetchGiteeFile(repo, repoPath);
    await verifyFile(f, bytes);
    staged.set(f.path, bytes);
    downloaded++;
  }

  onProgress?.('正在写入本地存储…');
  await writeWorkFiles(manifest.id, manifest, manifestBytes, staged);
  await setInstalledRecord({ id: manifest.id, version: manifest.version, installedAt: Date.now(), source: 'remote' });
  await activateAfterInstall(manifest.id);
  return { id: manifest.id, version: manifest.version, downloaded, skipped };
}

async function rollbackToBuiltin(id: string): Promise<void> {
  const s = requireStore();
  const entry = builtinEntries.find((e) => e.id === id);
  if (!entry) throw new Error('没有可恢复的内置版本');
  disposeRuntime(runtimes.get(id));
  runtimes.delete(id);
  await removeInstalledRecord(id);
  try {
    await deleteWorkSave(s, id);
  } catch {
    /* 忽略 */
  }
  const { manifest, raw } = await fetchBuiltinManifest(entry);
  await installBuiltin(entry, manifest, raw);
  await activateAfterInstall(id);
}

/** 恢复某作品的内置版本（删除外部安装的版本与存档后重新安装内置卡带） */
export async function restoreBuiltinWork(id: string): Promise<void> {
  if (!builtinEntries.some((e) => e.id === id)) throw new Error('没有可恢复的内置版本');
  await rollbackToBuiltin(id);
}

/** 卸载外部安装的作品（内置版本不能被卸载）；若它覆盖了内置作品则自动恢复内置版本 */
export async function uninstallWork(id: string): Promise<void> {
  const s = requireStore();
  const rec = (await s.readInstalled()).works[id];
  if (!rec) return;
  if (rec.source === 'builtin') throw new Error('内置作品不可卸载');
  if (builtinEntries.some((e) => e.id === id)) {
    await rollbackToBuiltin(id);
    return;
  }
  disposeRuntime(runtimes.get(id));
  runtimes.delete(id);
  await removeInstalledRecord(id);
  try {
    await deleteWorkSave(s, id);
  } catch {
    /* 忽略 */
  }
  refreshCatalog();
}

/** 检查发行仓库是否有可用更新：返回 index.json 与每个作品的版本比较结果 */
export interface RemoteCheckItem {
  entry: CatalogEntry;
  installedVersion: string | null;
  installedSource: WorkSourceKind | null;
  updateAvailable: boolean;
}

export interface RemoteCheckResult {
  index: CatalogIndex;
  items: RemoteCheckItem[];
}

export async function checkRemoteUpdates(repo: RepoSettings): Promise<RemoteCheckResult> {
  const s = requireStore();
  const index = await fetchRemoteIndex(repo);
  const installed = (await s.readInstalled()).works;
  const items: RemoteCheckItem[] = index.works.map((entry) => {
    const rec = installed[entry.id] ?? null;
    return {
      entry,
      installedVersion: rec?.version ?? null,
      installedSource: rec?.source ?? null,
      updateAvailable: !rec || compareVersions(entry.version, rec.version) > 0,
    };
  });
  return { index, items };
}
