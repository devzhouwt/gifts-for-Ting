// 作品卡带构建脚本：把 works/<id>/ 的源码与资源打包成宿主可直接装载的卡带。
//
//   works/<id>/cartridge.json   作品元信息、道具、BGM、入场规则、资源配置（产物 manifest 的模板）
//   works/<id>/src/**.ts        作品源码（esbuild 打成单文件 CJS，外部依赖 three，@gift/sdk 由宿主注入）
//   works/<id>/assets/**        作品资源（点云 / 图片 / 音频等）
//
// 产物（默认输出到 public/cartridges/，Vite 会原样拷进 dist，网页版与 exe 都能直接取到）：
//   <out>/<id>/manifest.json    完整卡带清单（含每个文件的 bytes / sha256 / 顺序）
//   <out>/<id>/code/index.js    作品脚本
//   <out>/<id>/assets/**        作品资源
//   <out>/<id>.zip              可手动装载 / 分发的 zip 包（--zip 时生成）
//   <out>/index.json            内置作品索引（哪些卡带随安装包自带）
//
// 用法：node scripts/build-works.mjs [--zip] [--id <workId>]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { zipSync } from 'fflate';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const worksRoot = path.join(root, 'works');
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/i;

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function walkFiles(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(abs, base));
    else out.push(toPosix(path.relative(base, abs)));
  }
  return out.sort();
}

/** 列出 works/ 下所有可构建的作品目录 */
export function listWorks() {
  if (!fs.existsSync(worksRoot)) return [];
  return fs
    .readdirSync(worksRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_') && !d.name.startsWith('.'))
    .map((d) => d.name)
    .filter((id) => fs.existsSync(path.join(worksRoot, id, 'cartridge.json')))
    .sort();
}

/** esbuild 插件：注入绑定到该作品的 @gift/sdk，并把 `?url` 资源导入转成 assetUrl 调用 */
function giftRuntimePlugin(workId, workDir) {
  const sdkRef = `globalThis.__GIFT_SHELL__.sdk(${JSON.stringify(workId)})`;
  return {
    name: 'gift-runtime',
    setup(b) {
      b.onResolve({ filter: /^@gift\/sdk$/ }, () => ({ path: '@gift/sdk', namespace: 'gift-sdk' }));
      b.onLoad({ filter: /.*/, namespace: 'gift-sdk' }, () => ({
        contents: `module.exports = ${sdkRef};`,
        loader: 'js',
      }));
      b.onResolve({ filter: /\?url$/ }, (args) => {
        const clean = args.path.replace(/\?url$/, '');
        if (!args.importer) return { errors: [{ text: `无法解析资源导入：${args.path}` }] };
        const abs = path.resolve(path.dirname(args.importer), clean);
        const rel = toPosix(path.relative(workDir, abs));
        if (rel.startsWith('..')) return { errors: [{ text: `资源不在作品目录内：${args.path}` }] };
        return { path: rel, namespace: 'gift-asset-url' };
      });
      b.onLoad({ filter: /.*/, namespace: 'gift-asset-url' }, (args) => ({
        contents: `module.exports = ${sdkRef}.assetUrl(${JSON.stringify(args.path)});`,
        loader: 'js',
      }));
    },
  };
}

function omitUndefined(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/**
 * 构建单个作品卡带。
 * @param {string} id
 * @param {{ outRoot: string, zip?: boolean, dirPrefix?: string }} opts
 */
export async function buildWork(id, opts) {
  if (!ID_RE.test(id)) throw new Error(`作品 id 不合法：${id}`);
  const workDir = path.join(worksRoot, id);
  const cfgPath = path.join(workDir, 'cartridge.json');
  if (!fs.existsSync(cfgPath)) throw new Error(`找不到 ${cfgPath}`);
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  if (cfg.id !== id) throw new Error(`cartridge.json 的 id（${cfg.id}）与目录名（${id}）不一致`);
  if (!cfg.source) throw new Error('cartridge.json 缺少 source（作品入口源码）');
  if (!cfg.entry) throw new Error('cartridge.json 缺少 entry');
  const version = String(cfg.version ?? '0.0.1');

  // 1. 打包作品脚本（CJS，three 外置，@gift/sdk 为宿主注入的虚拟模块）
  const entryAbs = path.join(workDir, cfg.source);
  if (!fs.existsSync(entryAbs)) throw new Error(`找不到作品入口源码：${cfg.source}`);
  const result = await build({
    entryPoints: [entryAbs],
    absWorkingDir: workDir,
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    target: ['es2022'],
    external: ['three'],
    write: false,
    minify: true,
    legalComments: 'none',
    logLevel: 'silent',
    plugins: [giftRuntimePlugin(id, workDir)],
  });
  const codeBytes = new Uint8Array(result.outputFiles[0].contents);

  // 2. 收集资源
  const assetsDir = path.join(workDir, 'assets');
  const assetSet = new Set(walkFiles(assetsDir, assetsDir).map((p) => `assets/${p}`));
  const order = [];
  const pushAsset = (p, why) => {
    if (!assetSet.has(p)) throw new Error(`cartridge.json 的 ${why} 指向不存在的资源：${p}`);
    if (!order.includes(p)) order.push(p);
  };
  if (cfg.arrival) pushAsset(cfg.arrival, 'arrival');
  for (const p of cfg.assetOrder ?? []) pushAsset(p, 'assetOrder');
  if (cfg.cover) pushAsset(cfg.cover, 'cover');
  if (cfg.bgm?.audio) pushAsset(cfg.bgm.audio, 'bgm.audio');
  for (const prop of cfg.props ?? []) {
    if (prop.image) pushAsset(prop.image, `props[${prop.id}].image`);
  }
  for (const p of [...assetSet].sort()) if (!order.includes(p)) order.push(p);

  // 3. 生成 manifest（files：入口脚本 + 资源，按加载顺序）
  const files = [];
  const readAsset = (p) => new Uint8Array(fs.readFileSync(path.join(workDir, p)));
  files.push({ path: cfg.entry, bytes: codeBytes.byteLength, sha256: sha256(codeBytes) });
  for (const p of order) {
    const bytes = readAsset(p);
    const f = { path: p, bytes: bytes.byteLength, sha256: sha256(bytes) };
    if (cfg.arrival && p === cfg.arrival) f.arrival = true;
    files.push(f);
  }

  const manifest = omitUndefined({
    format: 1,
    id,
    title: cfg.title ?? id,
    subtitle: cfg.subtitle ?? '',
    accent: cfg.accent ?? '#5fe3a1',
    hint: cfg.hint ?? '',
    hintTouch: cfg.hintTouch,
    intro: cfg.intro,
    version,
    description: cfg.description,
    changelog: cfg.changelog,
    entry: cfg.entry,
    props: cfg.props ?? [],
    bgm: cfg.bgm,
    entryRules: cfg.entryRules,
    cover: cfg.cover,
    thumbnail: cfg.thumbnail,
    files,
  });
  const manifestBytes = new Uint8Array(Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'));

  // 4. 写出卡带目录
  const outRoot = opts.outRoot;
  const siteRelDir = opts.dirPrefix ? `${opts.dirPrefix.replace(/\/+$/, '')}/${id}` : id;
  const workOut = path.join(outRoot, id);
  fs.rmSync(workOut, { recursive: true, force: true });
  fs.mkdirSync(path.join(workOut, 'code'), { recursive: true });
  for (const f of files) {
    const dest = path.join(workOut, ...f.path.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (f.path === cfg.entry) fs.writeFileSync(dest, codeBytes);
    else fs.copyFileSync(path.join(workDir, ...f.path.split('/')), dest);
  }
  fs.writeFileSync(path.join(workOut, 'manifest.json'), manifestBytes);

  // 5. 可选 zip（离线包 / 手动上传装载用）
  let zipPath = null;
  if (opts.zip) {
    const entries = {
      'manifest.json': [manifestBytes, { level: 6 }],
      [cfg.entry]: [codeBytes, { level: 6 }],
    };
    for (const p of order) {
      const bytes = readAsset(p);
      entries[p] = [bytes, { level: bytes.byteLength > 1_000_000 ? 1 : 6 }];
    }
    const zipped = zipSync(entries, { mtime: new Date('2026-01-01T00:00:00Z') });
    zipPath = path.join(outRoot, `${id}.zip`);
    fs.writeFileSync(zipPath, zipped);
  } else {
    // 未要求 zip 时顺手清掉上次遗留的旧 zip，避免它被打进 dist
    fs.rmSync(path.join(outRoot, `${id}.zip`), { force: true });
  }

  const totalBytes = files.reduce((n, f) => n + f.bytes, 0);
  return {
    id,
    version,
    title: manifest.title,
    subtitle: manifest.subtitle,
    description: manifest.description,
    changelog: manifest.changelog,
    manifest,
    manifestBytes,
    files,
    totalBytes,
    siteRelDir,
    outDir: workOut,
    zipPath,
  };
}

/** 写出内置作品索引 public/cartridges/index.json（合并保留本次未重建的作品条目） */
export function writeBuiltinIndex(outRoot, builtWorks, dirPrefix = 'cartridges') {
  const indexPath = path.join(outRoot, 'index.json');
  let prev = [];
  try {
    const j = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    if (j && j.format === 1 && Array.isArray(j.works)) prev = j.works;
  } catch {
    prev = [];
  }
  const map = new Map(prev.map((w) => [w.id, w]));
  for (const b of builtWorks) map.set(b.id, { id: b.id, version: b.version, dir: b.siteRelDir });
  // 只保留磁盘上仍存在的卡带
  const works = [...map.values()].filter((w) => fs.existsSync(path.join(outRoot, w.id, 'manifest.json')));
  fs.writeFileSync(indexPath, JSON.stringify({ format: 1, works }, null, 2) + '\n');
  return indexPath;
}

async function main() {
  const args = process.argv.slice(2);
  const wantZip = args.includes('--zip');
  const idIdx = args.indexOf('--id');
  const onlyId = idIdx >= 0 ? args[idIdx + 1] : null;
  const quiet = args.includes('--quiet');
  const outRoot = path.join(root, 'public', 'cartridges');
  fs.mkdirSync(outRoot, { recursive: true });
  const ids = onlyId ? [onlyId] : listWorks();
  if (ids.length === 0) {
    console.warn('[works] 没有找到任何作品（works/<id>/cartridge.json）');
    return;
  }
  const built = [];
  for (const id of ids) {
    const t0 = Date.now();
    const res = await buildWork(id, { outRoot, zip: wantZip, dirPrefix: 'cartridges' });
    built.push(res);
    if (!quiet) {
      const mb = (res.totalBytes / 1_000_000).toFixed(1);
      const zipNote = res.zipPath ? `, zip ${(fs.statSync(res.zipPath).size / 1_000_000).toFixed(1)}MB` : '';
      console.log(`[works] ${id} v${res.version} · ${res.files.length} 个文件 ${mb}MB${zipNote} (${Date.now() - t0}ms)`);
    }
  }
  const idx = writeBuiltinIndex(outRoot, built, 'cartridges');
  if (!quiet) console.log(`[works] 内置索引 -> ${path.relative(root, idx)}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error('[works] 构建失败：', err);
    process.exit(1);
  });
}
