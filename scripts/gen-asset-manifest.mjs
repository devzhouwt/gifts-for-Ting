// 扫描 src/assets 下需要预加载的静态资源（点云 .bin / 音频 .mp3 / 图片 .webp），
// 生成带字节数与 sha256 的清单，供入场前的资源预下载与完整性校验使用。
// 由 npm run predev / prebuild 自动执行，产物：src/scenes/assetManifest.generated.ts
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const assetRoot = path.join(root, 'src', 'assets');
const outFile = path.join(root, 'src', 'scenes', 'assetManifest.generated.ts');
const EXTS = new Set(['.bin', '.mp3', '.webp']);

/** @type {[string, { bytes: number; sha256: string }][]} */
const entries = [];

function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p);
    else if (EXTS.has(path.extname(ent.name).toLowerCase())) {
      const buf = fs.readFileSync(p);
      const key = path.relative(assetRoot, p).split(path.sep).join('/');
      entries.push([key, { bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') }]);
    }
  }
}

walk(assetRoot);
entries.sort((a, b) => a[0].localeCompare(b[0]));

const lines = entries.map(
  ([k, v]) => `  ${JSON.stringify(k)}: { bytes: ${v.bytes}, sha256: ${JSON.stringify(v.sha256)} },`,
);
const content = `// 本文件由 scripts/gen-asset-manifest.mjs 自动生成（npm run predev / prebuild），请勿手改。
// key 为相对 src/assets 的路径，值为对应原始文件的字节数与 sha256（打包后文件内容不变，仅文件名带哈希）。
const MANIFEST: Record<string, { bytes: number; sha256: string }> = {
${lines.join('\n')}
};

export default MANIFEST;
`;
fs.writeFileSync(outFile, content);
console.log(`[asset-manifest] ${entries.length} files -> ${path.relative(root, outFile)}`);
