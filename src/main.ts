import './styles.css';
import { Stage, type Rect } from './core/stage';
import type { ParticleScene } from './scenes/types';
import {
  getWorkRuntime,
  getWorkRuntimes,
  initCartridges,
  subscribeWorks,
  type WorkRuntime,
} from './cartridge/registry';
import { setEntryState } from './sdk/runtime';
import { openAssetLoading, type AssetLoadingUI } from './ui/assetLoading';
import { Gallery, type GalleryWork } from './ui/gallery';
import { Detail } from './ui/detail';
import { getRoute, goGallery, goScene, onRoute, type Route } from './ui/router';
import { closeBackpack, hasGift, openBackpack } from './ui/backpack';
import { askGuideBeforeScene, type EntryPromptHandle } from './ui/guide';
import { askPureModeBeforeScene, workAllPropsObtained } from './ui/pureMode';
import { closeStore, openStore } from './ui/store';

const canvas = document.getElementById('gl') as HTMLCanvasElement | null;
const app = document.getElementById('app');
const veil = document.getElementById('veil');
const fallback = document.getElementById('fallback');

function fail(msg?: string): void {
  if (fallback) {
    fallback.hidden = false;
    if (msg) {
      const p = fallback.querySelector('p');
      if (p) p.textContent = msg;
    }
  }
  veil?.classList.add('gone');
}

if (!canvas || !app) {
  fail('页面结构未就绪。');
} else {
  boot(canvas, app).catch((err) => {
    console.error(err);
    fail(String((err as Error)?.message ?? err));
  });
}

/** 已安装卡带 → 画廊卡片数据 */
function buildGalleryWorks(): GalleryWork[] {
  return getWorkRuntimes().map((rt) => {
    const coverMode = rt.manifest.thumbnail === 'cover';
    const live = Boolean(rt.scene) && (!coverMode || !rt.coverUrl);
    return {
      id: rt.id,
      title: rt.manifest.title,
      subtitle: rt.manifest.subtitle,
      accent: rt.manifest.accent,
      scene: rt.scene,
      coverUrl: rt.coverUrl,
      live,
      error: rt.error,
    };
  });
}

async function boot(canvas: HTMLCanvasElement, app: HTMLElement): Promise<void> {
  const stage = new Stage(canvas);
  if (import.meta.env.DEV) (window as unknown as { __stage: Stage }).__stage = stage;
  stage.onContextLost = () => fail('画面中断了，刷新一下就好。');

  const gallery = new Gallery(stage, (id) => goScene(id));
  gallery.mount(app);
  gallery.syncRects();

  const detail = new Detail(stage, gallery);
  stage.bindEvents();

  // 初始化壳：打开本地存储、迁移旧存档、同步内置卡带、加载全部已安装作品
  try {
    await initCartridges();
  } catch (err) {
    console.error('作品卡带初始化失败', err);
  }
  gallery.setWorks(buildGalleryWorks());

  // 画廊展示后静默预读各作品资源：出场资源优先，其余按清单顺序在后台补完
  window.setTimeout(() => {
    for (const rt of getWorkRuntimes()) rt.resources.start();
  }, 600);

  // 安装 / 更新 / 卸载 / 恢复内置版本后：刷新画廊卡片
  subscribeWorks(() => {
    gallery.setWorks(buildGalleryWorks());
    if (getRoute().name === 'scene') goGallery();
  });

  let firstRoute = true;
  // 进入作品前可能需要先弹窗询问（纯享模式 / 操作引导）：弹窗选择之前先不进入，选完再打开详情
  let pendingEntry: EntryPromptHandle | null = null;
  const cancelPendingEntry = () => {
    pendingEntry?.cancel();
    pendingEntry = null;
  };

  // 入场资源门控状态：entrySeq 标记当前路由请求，返回画廊后令旧的等待失效
  let entrySeq = 0;
  let loadingUI: AssetLoadingUI | null = null;
  const closeLoadingUI = () => {
    loadingUI?.close();
    loadingUI = null;
  };

  /**
   * 进入作品前的资源门控（按作品 manifest.files 清单）：
   * - 还没拿到出场资源：只等出场资源就绪即可入场，其余资源入场后按清单顺序静默读入；
   * - 出场资源已在手：必须等全部资源就绪才入场。
   * 加载中返回画廊会关闭遮罩并取消本次入场，加载在后台继续；失败时遮罩给出重试/返回。
   */
  function enterWithGate(rt: WorkRuntime, scene: ParticleScene, from: Rect | null, seq: number): void {
    const res = rt.resources;
    const scope: 'arrival' | 'all' = res.hasArrivalReady() ? 'all' : 'arrival';
    if (res.isReady(scope)) {
      detail.open(scene, from);
      return;
    }
    const ui = openAssetLoading(
      () => res.getProgress(scope),
      () => {
        if (seq === entrySeq) goGallery();
      },
    );
    loadingUI = ui;
    const run = (): void => {
      ui.clearError();
      const ready = scope === 'arrival' ? res.ensureArrival() : res.ensureAll();
      ready.then(
        () => {
          if (loadingUI !== ui) return;
          closeLoadingUI();
          if (seq !== entrySeq) return;
          detail.open(scene, from);
        },
        (err) => {
          if (loadingUI !== ui) return;
          console.warn('场景资源加载失败', err);
          ui.showError(run);
        },
      );
    };
    run();
  }

  function applyRoute(r: Route): void {
    const wasFirst = firstRoute;
    firstRoute = false;
    const seq = ++entrySeq;
    if (r.name !== 'scene') closeLoadingUI();

    if (r.name === 'backpack') {
      // 背包是独立全屏页面（#/backpack）：盖住画廊；从详情页跳来时先收起详情
      cancelPendingEntry();
      closeStore();
      if (detail.active) detail.close();
      openBackpack();
      return;
    }
    if (r.name === 'store') {
      // 作品商店（#/store）：安装/更新/卸载卡带、配置 Gitee 发行仓库
      cancelPendingEntry();
      closeBackpack();
      if (detail.active) detail.close();
      openStore();
      return;
    }
    closeBackpack();
    closeStore();
    if (r.name !== 'scene') {
      cancelPendingEntry();
      if (detail.active) detail.close();
      return;
    }

    const rt = getWorkRuntime(r.id);
    const scene = rt?.scene;
    if (!rt || !scene) {
      cancelPendingEntry();
      closeLoadingUI();
      goGallery();
      return;
    }
    if (detail.isShowing(r.id)) {
      cancelPendingEntry();
      return;
    }
    cancelPendingEntry();

    // 进入规则的通用实现：全部由作品 manifest.entryRules 声明驱动，宿主不写死任何具体作品
    const rules = rt.manifest.entryRules ?? {};
    const enter = (pure: boolean, guide: boolean | null): void => {
      setEntryState(r.id, { pure, guide });
      // 直接以 #/s/xxx 打开时没有起点矩形，跳过放大转场
      enterWithGate(rt, scene, wasFirst ? null : gallery.rectOf(r.id), seq);
    };
    // 开发直达：URL 带 ?pure=1 直接以纯享模式进入（仅对声明了 purePrompt 的作品生效）
    if (r.pure && rules.purePrompt) {
      enter(true, false);
      return;
    }
    const askGuideOrEnter = (): void => {
      if (!rules.guidePrompt) {
        enter(false, null);
        return;
      }
      const askProps = rules.guideAskProps;
      if (askProps && askProps.length > 0) {
        // 集齐指定道具后才可自由选择是否开启引导；未集齐前默认开启、不弹询问
        const cleared = askProps.every((id) => hasGift(r.id, id));
        if (!cleared) {
          enter(false, true);
          return;
        }
      }
      pendingEntry = askGuideBeforeScene((enabled) => {
        pendingEntry = null;
        enter(false, enabled);
      });
    };
    if (rules.purePrompt && workAllPropsObtained(r.id)) {
      // 集齐全部道具后：先在引导询问之前问是否进入纯享模式（跳过所有剧情互动）
      pendingEntry = askPureModeBeforeScene(rt.manifest.title, (pure) => {
        pendingEntry = null;
        if (pure) {
          enter(true, false);
          return;
        }
        askGuideOrEnter();
      });
      return;
    }
    askGuideOrEnter();
  }

  onRoute(applyRoute);
  applyRoute(getRoute());

  addEventListener('resize', () => stage.resize());

  let time = 0;
  let last = performance.now();
  let running = true;
  let revealed = false;
  let acc = 0;
  let frames = 0;
  let lowStreak = 0;

  function frame(now: number): void {
    if (!running) return;
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    time += dt;

    gallery.syncRects();
    detail.update(dt);
    stage.render(time, dt);

    if (!revealed) {
      revealed = true;
      veil?.classList.add('gone');
    }

    // 连续偏卡就降 DPR，优先保流畅
    acc += dt;
    frames++;
    if (acc >= 1) {
      const fps = frames / acc;
      lowStreak = fps < 42 ? lowStreak + 1 : 0;
      if (lowStreak >= 2 && stage.pixelRatio > 1) {
        stage.setDprCap(1);
        lowStreak = 0;
      }
      acc = 0;
      frames = 0;
    }
  }
  requestAnimationFrame(frame);

  document.addEventListener('visibilitychange', () => {
    running = !document.hidden;
    if (running) {
      last = performance.now();
      requestAnimationFrame(frame);
    }
  });
}
