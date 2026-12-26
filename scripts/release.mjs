// 生成发行目录 release/：把 release/ 里的全部内容推送到 Gitee 发行仓库即可在线分发。
//   release/index.json         作品目录（作品商店据此检查更新）
//   release/works/<id>/...     卡带文件（manifest.json / code / assets）
//   release/works/<id>.zip     离线安装包（exe 端「本地 zip 装载」可用）
// 用法：npm run release [-- --id <workId>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWork, listWorks } from './build-works.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outRoot = path.join(root, 'release');
const args = process.argv.slice(2);
const idIdx = args.indexOf('--id');
const onlyId = idIdx >= 0 ? args[idIdx + 1] : null;
const ids = onlyId ? [onlyId] : listWorks();

if (ids.length === 0) {
  console.error('[release] 没有可发布的作品（works/<id>/cartridge.json）');
  process.exit(1);
}

fs.rmSync(outRoot, { recursive: true, force: true });
fs.mkdirSync(path.join(outRoot, 'works'), { recursive: true });

const entries = [];
for (const id of ids) {
  const t0 = Date.now();
  const res = await buildWork(id, {
    outRoot: path.join(outRoot, 'works'),
    zip: true,
    dirPrefix: 'works',
  });
  entries.push({
    id: res.id,
    version: res.version,
    name: res.title,
    subtitle: res.subtitle,
    description: res.description,
    changelog: res.changelog,
    size: res.totalBytes,
    manifest: `works/${res.id}/manifest.json`,
    zip: `works/${res.id}.zip`,
  });
  const zipMb = (fs.statSync(res.zipPath).size / 1_000_000).toFixed(1);
  console.log(
    `[release] ${id} v${res.version} · 卡带 ${(res.totalBytes / 1_000_000).toFixed(1)}MB · zip ${zipMb}MB (${Date.now() - t0}ms)`,
  );
}

fs.writeFileSync(
  path.join(outRoot, 'index.json'),
  JSON.stringify({ format: 1, updatedAt: new Date().toISOString(), works: entries }, null, 2) + '\n',
);
console.log(`[release] 已生成发行目录：${path.relative(root, outRoot)}/`);
console.log('下一步：把 release/ 目录里的全部内容（index.json、works/）提交并推送到你的 Gitee 发行仓库；');
console.log('然后在应用「作品商店 → 发行仓库设置」里填写仓库拥有者 / 仓库名 / 分支 / 私人令牌（私有仓库需要），点击「检查更新」即可。');
