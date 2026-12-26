# 给婷婷的礼物集

纯代码生成的粒子图案作品集合。项目采用 **「壳 + 卡带（作品包）」** 架构：网页版与桌面 exe 只是同一个宿主壳，作品（如内置的《2026圣诞快乐呀》）以卡带的方式安装到本机后加载 —— 新作品上线后可以像换卡带一样在线增量安装，也可以手动上传 zip 装载。

> 页面上除了标题上方的 `PARTICLE GALLERY` 眉标，不出现其他技术词汇；文案只留眉标、标题、作品名和操作提示。下面的内容写给改代码的人看。

## 本地运行

```bash
npm install
npm run dev          # http://localhost:5173（predev 会先构建卡带）
npm run build        # 构建卡带 + tsc --noEmit + vite build → dist/
npm run preview      # 预览构建产物
npm run works:build  # 只构建卡带（public/cartridges/），同时输出 zip 离线包
npm run work:new -- <id> "<标题>"   # 从 works/_template 新建一部作品
npm run release      # 生成发行目录 release/（index.json + 卡带目录 + zip），用于推送到 Gitee 发行仓库
```

调试用参数：

- `?demo=3` —— 克隆出 3 张卡片，用来压测多 slot 调度和显存
- `#/store` —— 直接打开发行仓库 / 作品商店页
- 开发模式下 `window.__stage` 暴露渲染器，可直接读 `__stage.slots` 里的 rect / alpha / 内部分辨率

## 桌面应用（Tauri）

`src-tauri/` 用 Tauri 2 复用同一份 `dist/` 产物，把它包成原生桌面窗口。壳额外做三件事：按主显示器居中窗口、页面加载后禁用右键菜单与 F5 / Ctrl+R 刷新、发布版不弹控制台。同时 exe 端的卡带与存档落在真实文件目录里（见下文「存储」），并在作品商店里额外提供「本地 zip 装载」。

```bash
npm run app:dev      # 启动桌面窗口（带热更新）
npm run app:build    # 构建 exe 与 NSIS 安装包
```

Windows 下也可以直接双击项目根目录的 `build.bat`：自动同步依赖并打包，完成后打开安装包所在目录。

产物：

- `src-tauri/target/release/gifts-for-ting.exe` —— 免安装单文件，双击即可运行
- `src-tauri/target/release/bundle/nsis/GiftsForTing_0.1.0_x64-setup.exe` —— 安装包（当前用户安装，不需管理员）

体积主要来自随包自带的卡带（`public/cartridges/` 约 100 MB，大头是 tree13 的点云 `.bin`、图片与音频），安装包会相应变大；外壳本体只有几 MB。Windows 11 自带 WebView2 运行时，无需随包分发；Win10 未装 WebView2 时安装包会自动引导安装。

图标源文件是 `src-tauri/icons/app-icon.svg`，改完执行 `npx tauri icon src-tauri/icons/app-icon.svg -o src-tauri/icons` 重新生成全套图标。

构建环境需要 Rust（MSVC 工具链）和 VS Build Tools；`package.json` 里的 `@tauri-apps/cli` 只用来调起构建。

## 目录结构

```
src/                       宿主壳（不含任何具体作品的业务代码）
  core/                    单上下文多视口渲染：stage / bloom / quality
  scenes/types.ts          ParticleScene / SceneInstance / FrameCtx 等契约
  sdk/
    index.ts               @gift/sdk 类型契约（作品源码里 import 的就是它）
    runtime.ts             宿主提供的 SDK 实现 + BaseWork 基类 + 资源预加载器
  cartridge/
    types.ts               manifest / 安装记录 / 发行目录 / 仓库设置类型
    store.ts               CartridgeStore：网页端 IndexedDB、exe 端真实目录（统一接口）
    saves.ts               每部作品独立存档 + 旧 localStorage 数据迁移
    remote.ts              Gitee 发行仓库只读客户端（raw / OpenAPI contents）
    registry.ts            卡带注册表：内置同步、加载、zip 安装、远程增量、卸载、恢复内置
    catalog.ts             作品目录（背包 / 奖励弹窗 / 商店共用的道具与 BGM 视图）
  ui/                      画廊、详情转场、路由、背包、作品商店、奖励弹窗、引导、纯享模式、对话、BGM
  main.ts                  启动：initCartridges() → 画廊 → 路由
works/                     各部作品（源码 + 资源 + 卡带配置），彼此独立
  tree13/                  内置作品《2026圣诞快乐呀》
    cartridge.json         作品元信息、道具、BGM、入场规则、资源配置
    src/tree13.ts          场景、剧情阶段机、互动礼盒、两个小游戏、兑换商店、调参面板
    src/sleighData.ts
    assets/                点云 .bin、图片 .webp、音频 .mp3
  _template/               新作品模板（cartridge.json + src/index.ts + README）
scripts/
  build-works.mjs          卡带构建：esbuild 打包入口脚本 + 生成 manifest（bytes/sha256）+ 输出目录 / zip / index.json
  new-work.mjs             从模板创建作品
  release.mjs              生成发行目录 release/
src-tauri/                 桌面壳（窗口润色 + cartridge_* 文件读写命令）
```

## 卡带架构

### 卡带长什么样

一部作品 = `works/<id>/cartridge.json` + 入口源码 + `assets/`。构建后的卡带目录是**清单式目录**：

```
<id>/manifest.json     完整清单：id / 版本 / 标题 / 道具 / 入口 / entryRules / files[{path,bytes,sha256,arrival?}]
<id>/code/index.js     作品入口脚本（CJS，three 外置，@gift/sdk 由宿主注入）
<id>/assets/…          作品资源
<id>.zip               可离线分发 / 手动装载的 zip（--zip 或 release 时生成）
index.json             内置作品索引（随 dist 一起打包，决定哪些卡带是「内置」）
```

- 宿主保证 **同一套加载流程**：内置作品也在首次启动时从 `cartridges/index.json` 读取安装包，逐文件校验 sha256 后写入本机存储，再从存储加载运行；不存在绕过存储的特例。
- `thumbnail: 'live'` 用实时 WebGL 缩略图渲染卡片；`thumbnail: 'cover'` 且声明了 `cover` 时用静态封面。
- `entryRules` 驱动进入场景前的规则：`guidePrompt`（是否询问操作指南）、`guideAskProps`（拥有这些道具后才询问）、`purePrompt`（集齐全部道具后是否询问是否进入纯享模式）。
- 目前作品代码与宿主**同上下文信任运行**（不是 iframe 沙箱），只安装你信任来源的卡带。

### 作品 SDK（@gift/sdk）

works 里的代码 `import ... from '@gift/sdk'`，构建时由 `build-works.mjs` 的 esbuild 插件替换成宿主注入的 `globalThis.__GIFT_SHELL__.sdk("<id>")`。`BaseWork` 继承写法类似 Java 继承：宿主基类提供通用能力，作品只需实现 `createScene(q)`，按需覆写或直接调用：

- 场景与资源：`resources`（按清单顺序预读、进度、`hasArrivalReady/ensureArrival/ensureAll/fetchAsset`）、`assetUrl(path)`、`motionOf()`、`reducedMotion`
- 道具与背包：`findProp`、`hasGift`、`hasGiftInAnyWork`、`clearAllGifts`、`showGiftReward`（奖励弹窗并自动入背包）
- 交互 UI：`showDialog`、`showBubble`、`SceneGuide`、`takeGuideEntryChoice`、`takePureModeEntry`、`mountBgm`、`goGallery`
- 独立存档：`saveGet / saveSet / saveRemove`（每部作品各自一份存档）

模板见 `works/_template/`，里面有完整注释与 README。

### 新建一部作品

```bash
npm run work:new -- mywork "我的新作品"
```

会从 `works/_template` 复制出 `works/mywork/`（替换 id / 标题、清空脚手架资源）。然后：

1. 改 `works/mywork/cartridge.json`：标题、`props`（道具清单，`image` 指向 `assets/` 下的图片）、`bgm`、`entryRules` 等；
2. 改 `works/mywork/src/index.ts`，继承 `BaseWork` 实现 `createScene`；
3. `npm run dev` 或 `npm run build`，卡带自动构建到 `public/cartridges/mywork/`，主页出现卡片，道具自动进入背包分组。

## 存储与迁移

| | 网页版 | exe（Tauri） |
| --- | --- | --- |
| 卡带文件 | IndexedDB `gifts-shell` → `files` 仓库，键 `${workId}/${path}` | `<exe 所在目录>/app-data/cartridges/<id>/…` |
| 安装记录 / 设置 / 存档 | IndexedDB `kv`：`installed`、`settings`、`save:<id>` | `app-data/shell/installed.json`、`app-data/shell/settings.json`、`app-data/saves/<id>/save.json` |

- exe 端数据全部放在**程序目录内部的 `app-data/`**（与 exe 同级，便携管理；WebView2 的页面缓存也在其中），不占用 C 盘用户目录。若 exe 所在目录不可写（例如装进 Program Files），会自动回退到系统默认的 `%APPDATA%\com.gifts4ting.app`。
- 从旧版本升级时，首次启动会把原先放在 `%APPDATA%\com.gifts4ting.app` 的卡带与存档搬到 `app-data/`，并清理旧的 `%LOCALAPPDATA%\com.gifts4ting.app` 缓存目录。
- 双端共用 `CartridgeStore` 接口（`src/cartridge/store.ts`），注册表与 UI 不需要区分平台。
- 每部作品存档独立：`save:<id>`（exe 为 `saves/<id>/save.json`）。背包道具存在该作品的 `__gifts` 键下，作品自己的进度键（如 tree13 的面板设置、关卡进度）也各归各的。
- 首次升级自动迁移旧版本 localStorage：`gifts-for-Ting:backpack` 拆回各自作品的 `__gifts`，`tree13-panel` / `tree10-level` / `bgm-paused` 迁到 tree13 存档；迁移只执行一次（`settings['legacy.migrated'] = '1'`）。
- 卸载外部作品会同时删除它自己的存档与文件，不影响其他作品；卸载被外部版本覆盖的内置作品会自动恢复内置版本。

## 作品商店（#/store）

主页右上角「作品商店」进入：

- **已安装的作品**：显示来源标签（内置卡带 / 在线更新 / 本地装载）、版本、道具与文件数；外部版本可「恢复内置版本」（仅内置作品）或「卸载」。
- **在线获取新作品（Gitee 发行仓库）**：填写仓库拥有者、仓库名、分支、私人令牌（公开仓库可留空；私有仓库需要令牌），保存在本机。点「检查更新 / 获取作品目录」拉取仓库根目录的 `index.json`，列出可安装 / 可增量更新的作品。
  - 有令牌走 OpenAPI `contents` 接口（支持私有仓库）；无令牌走 `raw` 直链。
  - 增量更新：先取远端 `manifest.json`，逐个文件比对本地清单的 sha256，只下载有变化的文件；全部校验（大小 + sha256）通过后才写入本地，并清理旧版本遗留的零散文件。
  - 同 id 作品的远端版本高于本机版本时，可以直接覆盖内置版本；之后可在已安装列表里「恢复内置版本」。
- **本地 zip 装载**：正式版只在 exe 端提供（开发模式下网页也会显示，便于调试）。zip 根目录或唯一一级目录内需有 `manifest.json`，同样校验每个文件的 sha256；同 id 仅允许用更高版本覆盖。

### 发布发行仓库（Gitee）

```bash
npm run release
```

生成 `release/`：`index.json`（作品目录）+ `works/<id>/…`（每个卡带的全部文件）+ `works/<id>.zip`（离线包）。新建一个**独立的发行仓库**（不要和源码仓库混在一起），把 `release/` 里的内容推上去，然后在作品商店里填写该仓库信息即可。

注意：Gitee 的 `raw` / OpenAPI 接口在浏览器里可能受跨域策略限制（网页版尤其明显），exe 端没有浏览器跨域限制；若网页版读取失败，优先使用公开仓库 + 无令牌（raw 直链），或改用 exe 端 / 同源静态托管。令牌只保存在本机设置里，不会上传到其他地方。

## 渲染架构

全站只有**一个** `WebGLRenderer` 和一个 `<canvas>`（`position: fixed` 铺满视口，`pointer-events: none`）。每张卡片 / 详情是一个 **slot**：

1. 场景渲染进 slot 自己的 `WebGLRenderTarget`（HalfFloat，保留 HDR 给辉光用）
2. 自研两级 bloom（亮部提取 → 可分离高斯 → 降采样再来一级）
3. 作为一块带圆角 SDF 遮罩的 quad 合成到共享画布上

这样做的原因是浏览器对 WebGL 上下文有硬上限（实测 Chromium 约 16 个，iOS Safari 更少）。如果每张卡片各起一个 renderer，卡片数量就被这个上限卡死了；单上下文多视口则只受显存约束。代价是圆角不能用 CSS 裁，必须在合成 shader 里算。

详情页也不是另一个页面，而是同一个 slot 把矩形从卡片位置补间到整个视口，转场期间缩略图 slot 与详情 slot 交叉淡入 —— 所以放大是真·放大，不是切换。

`update(ctx)` 里能拿到 `time / dt / width / height / active / input`。`width`、`height` 是当前 slot 的内部分辨率，**所有和像素尺寸相关的量（点大小、屏幕空间渐变）都要按它算**，否则缩略图和全屏会不一致。`active` 为 false 表示这是卡片缩略图，应该走自动旋转而不是等用户交互。`meta.intro` 是可选的出场时长（秒）：这段时间里详情页只放画面、不显示返回按钮和提示文字。

## 质量档位

| 档位 | 用途 | 粒子系数 | 辉光 | 内部宽度上限 |
| --- | --- | --- | --- | --- |
| `thumb` | 卡片缩略图 | 0.38 | 单级 | 460 |
| `full` | 桌面全屏 | 1.0 | 两级 | 2400 |
| `low` | 触屏 / 弱机 / 减少动效 | 0.42 | 关 | 1400 |

详情页选档看的是设备能力（coarse pointer、`navigator.deviceMemory`）而不是窗口宽度——窄窗口的像素量本来就少，没必要降画质。另外连续 2 秒低于 42fps 会把 DPR 压到 1。

## 部署到 GitHub Pages

仓库 Settings → Pages → Build source 选 **GitHub Actions**，然后推 `main` 即可触发 `.github/workflows/deploy.yml`。`vite.config.ts` 里的 `base: './'` 让产物用相对路径，项目站（`/仓库名/`）和根站都能直接跑。卡带产物在 `dist/cartridges/` 里，随构建一起发布。

## 已知取舍

- 共享画布上的圆角、暗角、色调映射都在 shader 里做，CSS 只负责布局
- `bloom` 的 scratch RT 按见过的最大 slot 分配，之后不会缩小（避免反复重建）
- 作品与宿主同上下文信任运行，没有沙箱隔离
- 内置作品同步与远程更新均在页面启动 / 点击「检查更新」时手动触发，不做后台轮询
- iOS Safari 的上下文上限和 HalfFloat 渲染目标支持情况没有真机验证过，`low` 档是为此留的退路
- 滚动时每帧读一次卡片 `getBoundingClientRect`，几十张卡片以内没问题，再多就该换成缓存 + ResizeObserver
