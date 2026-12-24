import './styles.css';
import { Stage } from './core/stage';
import { SCENES, findScene } from './scenes';
import { Gallery } from './ui/gallery';
import { Detail } from './ui/detail';
import { getRoute, goGallery, goScene, onRoute, type Route } from './ui/router';
import { closeBackpack, hasGiftInAnyWork, openBackpack } from './ui/backpack';
import { askGuideBeforeScene, setGuideEntryChoice, type EntryPromptHandle } from './ui/guide';
import { PURE_MODE_WORK, askPureModeBeforeScene, setPureModeEntry, workAllPropsObtained } from './ui/pureMode';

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
  try {
    boot(canvas, app);
  } catch (err) {
    console.error(err);
    fail(String((err as Error)?.message ?? err));
  }
}

function boot(canvas: HTMLCanvasElement, app: HTMLElement): void {
  const stage = new Stage(canvas);
  if (import.meta.env.DEV) (window as unknown as { __stage: Stage }).__stage = stage;
  stage.onContextLost = () => fail('画面中断了，刷新一下就好。');

  const gallery = new Gallery(stage, SCENES, (scene) => goScene(scene.meta.id));
  gallery.mount(app);
  gallery.addSlots();
  gallery.syncRects();

  const detail = new Detail(stage, gallery);
  stage.bindEvents();

  let firstRoute = true;
  // 带引导询问的场景：弹窗选择之前先不进入场景，选完再打开详情
  let pendingEntry: EntryPromptHandle | null = null;
  const cancelPendingEntry = () => {
    pendingEntry?.cancel();
    pendingEntry = null;
  };

  function applyRoute(r: Route): void {
    const wasFirst = firstRoute;
    firstRoute = false;
    if (r.name === 'backpack') {
      // 背包是独立全屏页面（#/backpack）：盖住画廊；从详情页跳来时先收起详情
      cancelPendingEntry();
      if (detail.active) detail.close();
      openBackpack();
    } else if (r.name === 'scene') {
      closeBackpack();
      const scene = findScene(r.id);
      if (!scene) {
        cancelPendingEntry();
        goGallery();
        return;
      }
      if (detail.isShowing(scene.meta.id)) {
        cancelPendingEntry();
        return;
      }
      cancelPendingEntry();
      const enter = () => {
        // 直接以 #/s/xxx 打开时没有起点矩形，跳过放大转场
        detail.open(scene, wasFirst ? null : gallery.rectOf(scene.meta.id));
      };
      if (scene.meta.guidePrompt) {
        // 开发直达：URL 带 ?pure=1 直接以纯享模式进入（不弹询问、不要求已集齐道具）
        if (r.pure && scene.meta.id === PURE_MODE_WORK) {
          setPureModeEntry(true);
          setGuideEntryChoice(false);
          enter();
          return;
        }
        // 进入带引导的场景：先决定引导是否开启（弹窗选择之前不创建场景）
        const askGuideOrEnter = () => {
          // 通关保护礼盒小游戏（集齐徽章「诞」「快」）后才可自由选择是否开启引导；
          // 未通关前一律默认开启，不弹询问
          const clearedProtectGame = hasGiftInAnyWork('badge-dan') && hasGiftInAnyWork('badge-kuai');
          if (!clearedProtectGame) {
            setGuideEntryChoice(true);
            enter();
            return;
          }
          pendingEntry = askGuideBeforeScene(() => {
            pendingEntry = null;
            enter();
          });
        };
        // 圣诞树 13 集齐全部道具后：先在引导询问之前问是否进入纯享模式（跳过所有剧情互动）
        if (scene.meta.id === PURE_MODE_WORK && workAllPropsObtained(PURE_MODE_WORK)) {
          pendingEntry = askPureModeBeforeScene((pure) => {
            pendingEntry = null;
            if (pure) {
              setPureModeEntry(true);
              setGuideEntryChoice(false);
              enter();
              return;
            }
            askGuideOrEnter();
          });
          return;
        }
        askGuideOrEnter();
        return;
      }
      enter();
    } else {
      cancelPendingEntry();
      closeBackpack();
      if (detail.active) detail.close();
    }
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
