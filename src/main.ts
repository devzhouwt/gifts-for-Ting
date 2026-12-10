import './styles.css';
import { Stage } from './core/stage';
import { SCENES, findScene } from './scenes';
import { Gallery } from './ui/gallery';
import { Detail } from './ui/detail';
import { getRoute, goGallery, goScene, onRoute, type Route } from './ui/router';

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
  stage.onContextLost = () => fail('WebGL 上下文已丢失，请刷新页面。');

  const gallery = new Gallery(stage, SCENES, (scene) => goScene(scene.meta.id));
  gallery.mount(app);
  gallery.addSlots();
  gallery.syncRects();

  const detail = new Detail(stage, gallery);
  stage.bindEvents();

  let firstRoute = true;
  function applyRoute(r: Route): void {
    if (r.name === 'scene') {
      const scene = findScene(r.id);
      if (!scene) {
        goGallery();
        return;
      }
      if (detail.isShowing(scene.meta.id)) return;
      // 直接以 #/s/xxx 打开时没有起点矩形，跳过放大转场
      detail.open(scene, firstRoute ? null : gallery.rectOf(scene.meta.id));
    } else if (detail.active) {
      detail.close();
    }
    firstRoute = false;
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
