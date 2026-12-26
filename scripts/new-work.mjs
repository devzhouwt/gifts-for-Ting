// 从 works/_template 创建新作品目录：npm run work:new -- <id> [标题...]
// 例：npm run work:new -- birthday "生日快乐呀"
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templateDir = path.join(root, 'works', '_template');
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/i;
const TEXT_EXT = new Set(['.json', '.ts', '.md', '.txt', '.css', '.html']);

const args = process.argv.slice(2);
const id = (args[0] ?? '').trim();
if (!id) {
  console.error('用法：npm run work:new -- <id> [标题...]');
  process.exit(1);
}
if (!ID_RE.test(id) || id.startsWith('_')) {
  console.error(`作品 id 不合法：${id}（只允许字母/数字/-/_，且不能以下划线开头）`);
  process.exit(1);
}
const title = (args.slice(1).join(' ') || '新作品').trim().replace(/[\\"]/g, '');
const targetDir = path.join(root, 'works', id);
if (fs.existsSync(targetDir)) {
  console.error(`作品目录已存在：works/${id}`);
  process.exit(1);
}
if (!fs.existsSync(templateDir)) {
  console.error('找不到模板目录 works/_template');
  process.exit(1);
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, ent.name);
    const to = path.join(dest, ent.name);
    if (ent.isDirectory()) {
      copyDir(from, to);
      continue;
    }
    if (TEXT_EXT.has(path.extname(ent.name).toLowerCase())) {
      let text = fs.readFileSync(from, 'utf8');
      text = text.replaceAll('__ID__', id).replaceAll('__TITLE__', title);
      fs.writeFileSync(to, text);
    } else {
      fs.copyFileSync(from, to);
    }
  }
}

copyDir(templateDir, targetDir);
fs.mkdirSync(path.join(targetDir, 'assets'), { recursive: true });

console.log(`已创建作品：works/${id}（《${title}》）`);
console.log('接下来：');
console.log(`  1. 编辑 works/${id}/cartridge.json（道具、BGM、入场规则等）与 works/${id}/src/index.ts`);
console.log(`  2. 把资源放进 works/${id}/assets/`);
console.log(`  3. npm run works:build -- --id ${id} --zip 构建卡带`);
console.log('  4. npm run dev 预览；npm run release 生成发行目录');
