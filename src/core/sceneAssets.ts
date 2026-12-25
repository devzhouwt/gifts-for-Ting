/**
 * 场景资源预下载器：
 * - 资源按清单顺序走单条串行队列下载（出场资源永远排第一），避免并发拉大内存峰值；
 *   入场门控、后台静默预载、场景内读取共用同一条队列，同一资源不会重复下载；
 * - 把资源完整读入内存、校验字节数与 sha256 后再写入 Cache Storage（Cache API）；
 * - 命中缓存时同样校验，字节数/哈希不符（缓存残缺、旧版本残留）视为无效并重新下载；
 * - 记录每个资源的已下载字节，供「正在赶来的路上…」全屏加载态展示进度；
 * - Cache Storage 不可用（非安全上下文、隐私模式、配额不足）时退化为普通网络预取，不阻塞流程。
 */

export interface SceneAssetDef {
  url: string;
  bytes: number;
  sha256: string;
  /** 出场必需资源：未就绪时入场只等它；已就绪时入场要求全部资源就绪 */
  arrival?: boolean;
}

type AssetStatus = 'pending' | 'downloading' | 'ready' | 'failed';

interface AssetTask {
  def: SceneAssetDef;
  status: AssetStatus;
  loaded: number;
  /** 入队/下载期间为完成 Promise（成功 resolve，重试耗尽 reject）；未入队或已结束为 null */
  promise: Promise<void> | null;
  resolve: (() => void) | null;
  reject: ((err: Error) => void) | null;
}

export interface AssetProgress {
  loaded: number;
  total: number;
}

export type AssetScope = 'arrival' | 'all';

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 500;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null; // 非安全上下文没有 WebCrypto，退化为只校验字节数
  const digest = await subtle.digest('SHA-256', bytes as unknown as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function newTask(def: SceneAssetDef): AssetTask {
  return { def, status: 'pending', loaded: 0, promise: null, resolve: null, reject: null };
}

export class SceneAssetPreloader {
  private readonly tasks: AssetTask[];
  private readonly arrivalTask: AssetTask;
  private readonly byUrl = new Map<string, AssetTask>();
  private readonly queue: AssetTask[] = [];
  private pumping = false;
  private cachePromise: Promise<Cache | null> | null = null;
  private cacheWritable = true;
  private backgroundStarted = false;

  constructor(
    private readonly cacheName: string,
    defs: SceneAssetDef[],
  ) {
    const arrivalDef = defs.find((d) => d.arrival) ?? defs[0];
    this.arrivalTask = newTask(arrivalDef);
    this.tasks = [this.arrivalTask, ...defs.filter((d) => d !== arrivalDef).map(newTask)];
    for (const t of this.tasks) this.byUrl.set(t.def.url, t);
  }

  /** 出场资源是否已就绪（已通过校验的缓存或本次会话已下载并校验完成） */
  hasArrivalReady(): boolean {
    return this.arrivalTask.status === 'ready';
  }

  isReady(scope: AssetScope): boolean {
    if (scope === 'arrival') return this.arrivalTask.status === 'ready';
    return this.tasks.every((t) => t.status === 'ready');
  }

  /** 进度（字节）：arrival 只看当前要等的出场资源，all 看全部资源 */
  getProgress(scope: AssetScope): AssetProgress {
    const list = scope === 'arrival' ? [this.arrivalTask] : this.tasks;
    let loaded = 0;
    let total = 0;
    for (const t of list) {
      total += t.def.bytes;
      loaded += t.status === 'ready' ? t.def.bytes : t.loaded;
    }
    return { loaded, total };
  }

  /** 画廊展示后空闲时调用：按时间线顺序静默预下载并缓存（出场资源最优先）；重复调用无副作用 */
  start(): void {
    if (this.backgroundStarted) return;
    this.backgroundStarted = true;
    // 一次性按清单顺序入队（出场资源最前），之后门控/后台/场景读取都复用同一批任务，顺序不会被插队；
    // 串行下载控制内存峰值（单文件最大约 29MB）；单个失败不阻塞后续资源，重新入场时再重试
    for (const t of this.tasks) void this.schedule(t).catch(() => {});
    void this.openCache().then((cache) => {
      if (cache) void this.pruneCache(cache);
    });
  }

  /** 只确保出场资源就绪（首次入场用）；重试仍失败会抛出 */
  ensureArrival(): Promise<void> {
    this.start();
    // 失败重试时插到队首：不能被后台正在排队的其它资源拖住
    return this.schedule(this.arrivalTask, true);
  }

  /** 确保全部资源就绪（出场资源已在手时入场用）；任一资源最终失败会抛出 */
  async ensureAll(): Promise<void> {
    this.start();
    let firstErr: unknown = null;
    for (const t of this.tasks) {
      try {
        await this.schedule(t);
      } catch (err) {
        if (firstErr === null) firstErr = err;
      }
    }
    if (firstErr !== null) throw firstErr;
  }

  /** 场景内读取资源：优先 Cache Storage（已校验过的完整内容）；未就绪的资源排进同一条串行队列等待，不重复下载 */
  async fetchAsset(url: string): Promise<ArrayBuffer> {
    const task = this.byUrl.get(url);
    if (task) {
      this.start();
      await this.schedule(task);
      const cache = await this.openCache();
      if (cache) {
        try {
          const hit = await cache.match(url);
          if (hit) return await hit.arrayBuffer();
        } catch {
          /* 缓存读取失败，退回网络 */
        }
      }
    }
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.arrayBuffer();
  }

  /** 把任务排进串行队列（已在队列/已在下载/已就绪则复用同一个 Promise） */
  private schedule(t: AssetTask, front = false): Promise<void> {
    if (t.status === 'ready') return Promise.resolve();
    if (t.promise) return t.promise;
    t.promise = new Promise<void>((resolve, reject) => {
      t.resolve = resolve;
      t.reject = reject;
    });
    if (front) this.queue.unshift(t);
    else this.queue.push(t);
    void this.pump();
    return t.promise;
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    while (this.queue.length) {
      const t = this.queue.shift()!;
      t.status = 'downloading';
      t.loaded = 0;
      try {
        await this.runWithRetry(t);
        t.status = 'ready';
        t.loaded = t.def.bytes;
        t.resolve?.();
      } catch (err) {
        t.status = 'failed';
        t.loaded = 0;
        t.reject?.(err instanceof Error ? err : new Error('资源下载失败'));
      } finally {
        t.promise = null;
        t.resolve = null;
        t.reject = null;
      }
    }
    this.pumping = false;
  }

  private async runWithRetry(t: AssetTask): Promise<void> {
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      try {
        await this.run(t);
        return;
      } catch (err) {
        lastErr = err;
        t.loaded = 0;
        if (attempt < MAX_ATTEMPTS - 1) await sleep(RETRY_DELAY_MS * (attempt + 1));
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('资源下载失败');
  }

  private async run(t: AssetTask): Promise<void> {
    const cache = await this.openCache();
    if (cache) {
      const hit = await this.readCache(cache, t.def);
      if (hit === 'valid') return;
      if (hit === 'invalid') await cache.delete(t.def.url).catch(() => {});
    }
    await this.download(t, cache);
  }

  /** 命中缓存时校验存储元数据、字节数与 sha256；任一不符都算残缺/失效 */
  private async readCache(cache: Cache, def: SceneAssetDef): Promise<'missing' | 'invalid' | 'valid'> {
    let res: Response | undefined;
    try {
      res = await cache.match(def.url);
    } catch {
      return 'missing';
    }
    if (!res) return 'missing';
    if (Number(res.headers.get('x-asset-bytes')) !== def.bytes) return 'invalid';
    try {
      const buf = await res.arrayBuffer();
      if (buf.byteLength !== def.bytes) return 'invalid';
      const hash = await sha256Hex(new Uint8Array(buf));
      if (hash !== null && hash !== def.sha256) return 'invalid';
      return 'valid';
    } catch {
      return 'invalid';
    }
  }

  private async download(t: AssetTask, cache: Cache | null): Promise<void> {
    const res = await fetch(t.def.url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    let bytes: Uint8Array;
    if (res.body) {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        chunks.push(value);
        total += value.byteLength;
        t.loaded = total;
      }
      bytes = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        bytes.set(c, offset);
        offset += c.byteLength;
      }
    } else {
      const buf = await res.arrayBuffer();
      bytes = new Uint8Array(buf);
      t.loaded = bytes.byteLength;
    }
    if (bytes.byteLength !== t.def.bytes) {
      throw new Error(`资源不完整：${t.def.url}（${bytes.byteLength}/${t.def.bytes}）`);
    }
    const hash = await sha256Hex(bytes);
    if (hash !== null && hash !== t.def.sha256) throw new Error(`资源校验失败：${t.def.url}`);
    if (!cache || !this.cacheWritable) return;
    try {
      await cache.put(
        t.def.url,
        new Response(bytes as unknown as BodyInit, {
          headers: {
            'content-type': 'application/octet-stream',
            'x-asset-bytes': String(bytes.byteLength),
            'x-asset-sha256': hash ?? '',
          },
        }),
      );
    } catch {
      // 配额不足 / 隐私模式禁止写入：本次仍算就绪，场景内退回网络读取
      this.cacheWritable = false;
    }
  }

  private openCache(): Promise<Cache | null> {
    if (!this.cachePromise) {
      this.cachePromise = (async () => {
        try {
          if (typeof caches === 'undefined') return null;
          return await caches.open(this.cacheName);
        } catch {
          return null;
        }
      })();
    }
    return this.cachePromise;
  }

  /** 清掉当前版本清单之外的旧缓存（资源 URL 带内容哈希，构建更新后旧条目自动淘汰） */
  private async pruneCache(cache: Cache): Promise<void> {
    try {
      const keep = new Set(this.tasks.map((t) => new URL(t.def.url, location.href).href));
      for (const req of await cache.keys()) {
        if (!keep.has(req.url)) await cache.delete(req).catch(() => {});
      }
    } catch {
      /* 清理失败不影响预下载 */
    }
  }
}
