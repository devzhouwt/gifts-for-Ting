import type { Rect, Stage } from '../core/stage';
import { detailQualityName, reducedMotion } from '../core/quality';
import { THUMB_RADIUS, thumbSlotId, type Gallery } from './gallery';
import type { ParticleScene } from '../scenes/types';
import { goGallery } from './router';
import { setActiveWork } from './backpack';

const SLOT = 'detail';
const OPEN_S = 0.56;
const CLOSE_S = 0.42;
/** 触屏设备（手机/平板）没有 hover 也没有 Esc，操作提示换成对应的说法 */
const COARSE_POINTER = matchMedia('(pointer: coarse)').matches;

const easeOut = (x: number) => 1 - Math.pow(1 - x, 3);
const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

function lerpRect(a: Rect, b: Rect, t: number): Rect {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    w: a.w + (b.w - a.w) * t,
    h: a.h + (b.h - a.h) * t,
  };
}

/**
 * 详情页不是「另一个页面」，而是同一个 slot 把矩形从卡片位置补间到整个视口。
 * 因为列表和详情共用一块画布，这个放大过程是真正的画面放大，而不是淡入淡出。
 */
export class Detail {
  static readonly SLOT = SLOT;

  private el: HTMLElement;
  private chrome: HTMLElement;
  private titleEl: HTMLElement;
  private subEl: HTMLElement;
  private hintEl: HTMLElement;
  private t = 0;
  private mode: 'closed' | 'opening' | 'open' | 'closing' = 'closed';
  private from: Rect = { x: 0, y: 0, w: 1, h: 1 };
  private thumbId: string | null = null;
  private sceneId: string | null = null;
  private settledTimer = 0;

  constructor(
    private stage: Stage,
    private gallery: Gallery,
  ) {
    const el = document.createElement('div');
    el.className = 'detail';
    el.hidden = true;
    el.innerHTML = /* html */ `
      <p class="detail__hint"></p>
    `;
    // 顶栏独立挂在 body 上并高于对话/奖励等浮层：无论场景播到哪一步都能点返回
    const chrome = document.createElement('div');
    chrome.className = 'detail__chrome';
    chrome.hidden = true;
    chrome.innerHTML = /* html */ `
      <button type="button" class="detail__back">← 返回画廊</button>
      <div class="detail__title">
        <h2></h2>
        <p></p>
      </div>
    `;
    document.body.append(el, chrome);
    this.el = el;
    this.chrome = chrome;
    this.titleEl = chrome.querySelector('.detail__title h2') as HTMLElement;
    this.subEl = chrome.querySelector('.detail__title p') as HTMLElement;
    this.hintEl = el.querySelector('.detail__hint') as HTMLElement;

    chrome.querySelector('.detail__back')!.addEventListener('click', () => goGallery());
    addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.mode !== 'closed') goGallery();
    });
  }

  isShowing(id: string): boolean {
    return (this.mode === 'open' || this.mode === 'opening') && this.sceneId === id;
  }

  get active(): boolean {
    return this.mode !== 'closed';
  }

  open(scene: ParticleScene, from: Rect | null): void {
    if (this.mode !== 'closed') this.stage.removeSlot(SLOT);
    this.sceneId = scene.meta.id;
    // 此刻起场景里弹出的奖励都记到这件作品名下
    setActiveWork(scene.meta.id);
    this.from = from ?? this.stage.viewport;
    this.thumbId = from ? thumbSlotId(scene.meta.id) : null;

    this.titleEl.textContent = scene.meta.title;
    this.subEl.textContent = scene.meta.subtitle;
    this.hintEl.textContent = COARSE_POINTER
      ? `${scene.meta.hintTouch ?? scene.meta.hint} · 点左上角返回`
      : `${scene.meta.hint} · Esc 返回`;
    this.el.style.setProperty('--accent', scene.meta.accent);

    this.stage.addSlot(SLOT, scene, detailQualityName(), {
      rect: this.from,
      radius: THUMB_RADIUS,
      alpha: 0,
    });
    this.stage.focus = SLOT;
    this.stage.attachInput(this.el);

    this.el.hidden = false;
    this.chrome.hidden = false;
    this.el.classList.remove('is-settled');
    this.chrome.classList.remove('is-settled');
    document.documentElement.classList.add('is-immersive');
    this.gallery.setHidden(true);
    this.t = 0;
    this.mode = 'opening';
    // 有出场仪式的场景先让画面演完，再淡入返回按钮/标题/操作提示
    window.clearTimeout(this.settledTimer);
    const intro = reducedMotion ? 0 : (scene.meta.intro ?? 0);
    const settle = () => {
      this.el.classList.add('is-settled');
      this.chrome.classList.add('is-settled');
    };
    if (intro > 0) {
      this.settledTimer = window.setTimeout(settle, intro * 1000);
    } else {
      settle();
    }
  }

  close(): void {
    if (this.mode === 'closed' || this.mode === 'closing') return;
    this.mode = 'closing';
    this.t = 1;
    window.clearTimeout(this.settledTimer);
    this.gallery.resumeThumbs();
    if (this.sceneId) this.gallery.keepThumb(this.sceneId);
    this.gallery.setHidden(false);
    this.el.classList.remove('is-settled');
    this.chrome.classList.remove('is-settled');
  }

  private finish(): void {
    this.stage.removeSlot(SLOT);
    this.stage.attachInput(null);
    this.stage.focus = null;
    this.el.hidden = true;
    this.chrome.hidden = true;
    document.documentElement.classList.remove('is-immersive');
    this.gallery.resetThumbs();
    this.mode = 'closed';
    this.sceneId = null;
    this.thumbId = null;
    setActiveWork(null);
  }

  update(dt: number): void {
    if (this.mode === 'closed') return;
    const dur = this.mode === 'closing' ? CLOSE_S : OPEN_S;
    const step = dt / dur;
    this.t = clamp01(this.t + (this.mode === 'closing' ? -step : step));
    const p = this.mode === 'closing' ? easeInOut(this.t) : easeOut(this.t);

    const rect = lerpRect(this.from, this.stage.viewport, p);
    const radius = THUMB_RADIUS * (1 - p);
    this.stage.setRect(SLOT, rect);
    this.stage.setRadius(SLOT, radius);
    this.stage.setAlpha(SLOT, p);

    if (this.thumbId) {
      this.stage.setRect(this.thumbId, rect);
      this.stage.setRadius(this.thumbId, radius);
      this.stage.setAlpha(this.thumbId, 1 - p);
    }

    if (this.mode === 'opening' && this.t >= 1) {
      this.mode = 'open';
      if (this.thumbId) {
        this.stage.setAlpha(this.thumbId, 1);
        this.thumbId = null;
      }
      this.gallery.pauseThumbs();
    }
    if (this.mode === 'closing' && this.t <= 0) this.finish();
  }
}
