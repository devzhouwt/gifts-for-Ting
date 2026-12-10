# 婷婷的礼物合集

纯代码生成的粒子图案集合，没有任何贴图。首页每张卡片里的画面就是实时渲染的本体，点进去是同一个画面放大到全屏。

> 页面上除了标题上方的 `PARTICLE GALLERY` 眉标，不出现其他技术词汇；文案只留眉标、标题、图案名和操作提示。下面的内容写给改代码的人看。

## 本地运行

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # tsc --noEmit + vite build → dist/
npm run preview  # 预览构建产物
```

调试用参数：

- `?demo=3` —— 克隆出 3 张卡片，用来压测多 slot 调度和显存
- 开发模式下 `window.__stage` 暴露渲染器，可直接读 `__stage.slots` 里的 rect / alpha / 内部分辨率

## 架构

全站只有**一个** `WebGLRenderer` 和一个 `<canvas>`（`position: fixed` 铺满视口，`pointer-events: none`）。每张卡片是一个 **slot**：

1. 场景渲染进 slot 自己的 `WebGLRenderTarget`（HalfFloat，保留 HDR 给辉光用）
2. 自研两级 bloom（亮部提取 → 可分离高斯 → 降采样再来一级）
3. 作为一块带圆角 SDF 遮罩的 quad 合成到共享画布上

这样做的原因是浏览器对 WebGL 上下文有硬上限（实测 Chromium 约 16 个，iOS Safari 更少）。如果每张卡片各起一个 renderer，卡片数量就被这个上限卡死了；单上下文多视口则只受显存约束。代价是圆角不能用 CSS 裁，必须在合成 shader 里算。

详情页也不是另一个页面，而是同一个 slot 把矩形从卡片位置补间到整个视口，转场期间缩略图 slot 与详情 slot 交叉淡入 —— 所以放大是真·放大，不是切换。

```
src/
  core/
    stage.ts     slot 调度 + 合成 shader（圆角、色调映射、暗角、抖动）
    bloom.ts     两级辉光，所有 slot 共用一组 scratch RT
    quality.ts   质量档位（粒子数、辉光、内部分辨率、动画速度）
  scenes/
    types.ts     ParticleScene 接口 —— 新增图案只要实现它
    tree.ts      圣诞树 01（已验收的效果备份，渲染参数不再改动）
    tree2.ts     圣诞树 02（当前在调的版本）
    index.ts     注册表
  ui/
    gallery.ts   卡片 DOM、IntersectionObserver 可见性、rect 同步
    detail.ts    放大 / 收缩转场
    router.ts    hash 路由（GitHub Pages 没有 SPA fallback，必须用 hash）
```

## 新增一个图案

1. 在 `src/scenes/` 下新建文件，实现接口：

```ts
export interface ParticleScene {
  meta: { id: string; title: string; subtitle: string; accent: string; hint: string; intro?: number };
  create(q: Quality): SceneInstance; // { scene, camera, update(ctx), dispose() }
}
```

`update(ctx)` 里能拿到 `time / dt / width / height / active / input`。`width`、`height` 是当前 slot 的内部分辨率，**所有和像素尺寸相关的量（点大小、屏幕空间渐变）都要按它算**，否则缩略图和全屏会不一致。`active` 为 false 表示这是卡片缩略图，应该走自动旋转而不是等用户交互。`meta.intro` 是可选的出场时长（秒）：这段时间里详情页只放画面、不显示返回按钮和提示文字。

2. 在 `src/scenes/index.ts` 的 `REGISTRY` 数组里加一行。

卡片、路由、转场、按需渲染（滚出视口就停）都会自动接上，不用改 UI 层代码。

3. 记得在 `dispose()` 里释放自己创建的 geometry / material / texture。

## 效果版本备份

动效调参容易连带改味，所以已验收的效果用**复制模块文件**的方式冻结保留：`cp src/scenes/tree2.ts src/scenes/tree3.ts`，把 `meta.id` 和 `meta.title` 的编号一起递增（`tree3` / `圣诞树 03`），旧文件从此不再动渲染参数，所有调整只落在最新一份上。`REGISTRY` 按编号升序排列，首页从左到右就是版本时间线。

## 质量档位

| 档位 | 用途 | 粒子系数 | 辉光 | 内部宽度上限 |
| --- | --- | --- | --- | --- |
| `thumb` | 卡片缩略图 | 0.38 | 单级 | 460 |
| `full` | 桌面全屏 | 1.0 | 两级 | 2400 |
| `low` | 触屏 / 弱机 / 减少动效 | 0.42 | 关 | 1400 |

详情页选档看的是设备能力（coarse pointer、`navigator.deviceMemory`）而不是窗口宽度——窄窗口的像素量本来就少，没必要降画质。另外连续 2 秒低于 42fps 会把 DPR 压到 1。

## 部署到 GitHub Pages

仓库 Settings → Pages → Build source 选 **GitHub Actions**，然后：

```bash
git init
git add .
git commit -m "Particle gallery"
git branch -M main
git remote add origin https://github.com/<user>/<repo>.git
git push -u origin main
```

推 `main` 就会触发 `.github/workflows/deploy.yml`。`vite.config.ts` 里的 `base: './'` 让产物用相对路径，项目站（`/仓库名/`）和根站都能直接跑，改仓库名也不用动配置。

## 已知取舍

- 共享画布上的圆角、暗角、色调映射都在 shader 里做，CSS 只负责布局
- `bloom` 的 scratch RT 按见过的最大 slot 分配，之后不会缩小（避免反复重建）
- iOS Safari 的上下文上限和 HalfFloat 渲染目标支持情况没有真机验证过，`low` 档是为此留的退路
- 滚动时每帧读一次卡片 `getBoundingClientRect`，几十张卡片以内没问题，再多就该换成缓存 + ResizeObserver
