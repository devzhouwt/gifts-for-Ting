# 作品卡带模板（`__ID__` · `__TITLE__`）

由 `npm run work:new -- <id> "<标题>"` 从 `works/_template` 复制生成。

## 目录结构

```
works/<id>/
  cartridge.json      作品元信息：标题、道具 props、BGM、入场规则、资源加载顺序（构建脚本据此生成 manifest.json）
  src/index.ts        作品入口：export default class XxxWork extends BaseWork { createScene(q) { ... } }
  assets/             作品资源（图片 / 音频 / 点云 .bin 等；构建时全部打进卡带并计算 sha256）
```

## 常用命令

- `npm run work:new -- mywork "我的新作品"` 创建新作品目录
- `npm run works:build -- --id mywork` 构建单个作品卡带到 `public/cartridges/mywork/`（加 `--zip` 同时生成可手动装载的 zip）
- `npm run dev` 开发预览（启动前自动构建全部作品）
- `npm run release` 生成 `release/` 发行目录（`index.json` + 各作品目录 + zip），把 `release/` 里的内容推到 Gitee 发行仓库即可在线分发

## 接入要点

- **道具**：在 `cartridge.json` 的 `props` 里声明（id/name/tag/rarity/desc/obtain/image/mood），
  宿主自动把它们汇总进「我的背包」；`image` 指向 `assets/` 下的文件即可。
- **获得道具**：`this.showReward('道具 id')`（首次弹奖励弹窗并自动记入本作品存档的 `__gifts`，重复只给提示）；
  查询：`this.hasGift(id)` / `hasGiftInAnyWork(id)`；清空：`this.clearGifts()`。
- **资源**：`this.assetUrl('assets/xxx.webp')` 同步拿可用 URL（图片/音频等小文件）；
  `await this.fetchAsset('assets/xxx.bin')` / `resources.fetchAsset(...)` 读取二进制；
  作品内 `import img from '../assets/x.webp?url'` 会被构建脚本转换成 `assetUrl`。
  大文件按 `cartridge.json` 的 `arrival` / `assetOrder` 排序，进入作品前由宿主按清单门控。
- **BGM**：在 `cartridge.json` 的 `bgm` 里声明 `{ audio, trackName, unlockProp }`，场景构造时 `this.mountBgm()` 挂载即可
  （持有解锁道具后才出现音乐标志并播放；暂停偏好存作品存档）。
- **对话气泡**：`showDialog({ speaker, lines, choices, onChoose, tailFrac })`（多句台词 + 选项，逐句点击推进）、
  `showBubble(text, { speaker })`（非阻塞单句气泡）。
- **操作引导**：`this.createGuide(enabled)` 得到 `SceneGuide`，`guide.show(key, { title, text, progress })` / `guide.hide()`；
  `cartridge.json` 的 `entryRules.guidePrompt` 控制进入前是否询问引导，`guideAskProps` 指定集齐哪些道具后才询问。
- **纯享模式**：`entryRules.purePrompt: true` 时，集齐全部道具后进入前会询问是否纯享；场景里 `this.isPureMode()` 取标记。
- **独立存档**：`this.save.get(key)` / `this.save.set(key, value)` / `this.save.remove(key)`（底层自动持久化到本作品自己的存档）。
- **返回画廊**：`this.goGallery()`。
- **画质档位**：`createScene(q)` 会以 `thumb`（首页缩略图）、`full` / `low`（详情页）多次调用，按 `q.particleScale` 缩放粒子数。
  如果只想用静态封面图，在 `cartridge.json` 里设置 `"thumbnail": "cover"` 并提供 `"cover": "assets/cover.webp"`。
