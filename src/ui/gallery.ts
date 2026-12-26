import type { Rect, Stage } from '../core/stage';
import type { ParticleScene } from '../scenes/types';
import { subscribeBackpack, totalProgress } from './backpack';
import { goBackpack, goStore } from './router';

export const THUMB_RADIUS = 14;

export function thumbSlotId(id: string): string {
  return `thumb:${id}`;
}

/** 画廊卡片数据：由卡带注册表（已安装作品 + manifest）生成 */
export interface GalleryWork {
  id: string;
  title: string;
  subtitle: string;
  accent: string;
  /** 作品场景工厂；脚本加载失败时缺省 */
  scene?: ParticleScene;
  /** manifest 可选静态封面（thumbnail: 'cover' 或作为加载前/失败时的展示） */
  coverUrl?: string;
  /** 是否使用实时 WebGL 缩略图（需要 scene 存在且 manifest.thumbnail !== 'cover'） */
  live: boolean;
  /** 作品脚本加载失败原因 */
  error?: string;
}

export class Gallery {
  private root!: HTMLElement;
  private grid!: HTMLElement;
  private emptyEl!: HTMLElement;
  private io: IntersectionObserver | null = null;
  private paused = false;
  private unsubBackpack: (() => void) | null = null;
  private views = new Map<string, HTMLElement>();
  private liveScenes = new Map<string, ParticleScene>();
  private inView = new Map<string, boolean>();

  constructor(
    private stage: Stage,
    private onOpen: (id: string, rect: Rect | null) => void,
  ) {}

  mount(host: HTMLElement): void {
    const root = document.createElement('div');
    root.className = 'gallery';

    const head = document.createElement('header');
    head.className = 'masthead';
    head.innerHTML = /* html */ `
      <p class="eyebrow">PARTICLE GALLERY</p>
      <h1>给婷婷的礼物集</h1>
    `;
    root.appendChild(head);

    // 右上角功能入口：作品商店 + 我的背包（进入详情页随画廊一起淡出）
    const actions = document.createElement('div');
    actions.className = 'top-actions';
    actions.append(this.storeButton(), this.backpackButton());
    root.appendChild(actions);

    const empty = document.createElement('p');
    empty.className = 'gallery__empty';
    empty.textContent = '还没有装载任何作品，点击右上角「作品商店」安装一部卡带吧。';
    empty.hidden = true;
    root.appendChild(empty);

    const grid = document.createElement('ul');
    grid.className = 'grid';
    root.appendChild(grid);

    host.appendChild(root);
    this.root = root;
    this.grid = grid;
    this.emptyEl = empty;

    this.io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.id;
          if (!id) continue;
          this.inView.set(id, e.isIntersecting);
          this.applyVisibility(id);
        }
      },
      { rootMargin: '120px 0px' },
    );
  }

  /** 首页「作品商店」入口 */
  private storeButton(): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'backpack-fab store-fab';
    btn.setAttribute('aria-label', '打开作品商店');
    btn.innerHTML = /* html */ `
      <span class="backpack-fab__icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 8.5 5.2 5h13.6L20 8.5" />
          <path d="M4 8.5h16v2.2a2.4 2.4 0 0 1-4 1.6 2.4 2.4 0 0 1-4 0 2.4 2.4 0 0 1-4 0 2.4 2.4 0 0 1-4-1.6Z" />
          <path d="M5.5 12.8V19h13v-6.2" />
          <path d="M10 19v-3.6h4V19" />
        </svg>
      </span>
      <span>作品商店</span>
    `;
    btn.addEventListener('click', () => goStore());
    return btn;
  }

  /** 首页右上角「我的背包」入口，带收集进度角标；进入详情页随画廊一起淡出 */
  private backpackButton(): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'backpack-fab';
    btn.setAttribute('aria-label', '打开我的背包');
    btn.innerHTML = /* html */ `
      <span class="backpack-fab__icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <path d="M9 6V5a3 3 0 0 1 6 0v1" />
          <rect x="5" y="6" width="14" height="15" rx="4" />
          <path d="M5 12h14" />
          <path d="M12 12v4" />
        </svg>
      </span>
      <span>我的背包</span>
      <span class="backpack-fab__count"></span>
    `;
    const count = btn.querySelector('.backpack-fab__count') as HTMLElement;
    const sync = () => {
      const p = totalProgress();
      count.textContent = `${p.owned}/${p.total}`;
      btn.classList.toggle('has-items', p.owned > 0);
    };
    sync();
    this.unsubBackpack = subscribeBackpack(sync);
    btn.addEventListener('click', () => goBackpack());
    return btn;
  }

  /** 刷新画廊卡片（安装/更新/卸载作品后调用）：按卡带列表重建卡片与实时缩略图 slot */
  setWorks(works: GalleryWork[]): void {
    for (const id of this.liveScenes.keys()) this.stage.removeSlot(thumbSlotId(id));
    this.liveScenes.clear();
    this.views.clear();
    this.inView.clear();
    this.grid.replaceChildren();
    this.emptyEl.hidden = works.length > 0;

    for (const w of works) {
      const li = this.card(w);
      this.grid.appendChild(li);
      const view = li.querySelector<HTMLElement>('.card__view') ?? li;
      this.views.set(w.id, view);
    }
    for (const w of works) {
      if (!w.live || !w.scene) continue;
      const scene = w.scene;
      this.liveScenes.set(w.id, scene);
      this.stage.addSlot(thumbSlotId(w.id), scene, 'thumb', {
        radius: THUMB_RADIUS,
        alpha: 1,
        visible: !this.paused,
      });
      const view = this.views.get(w.id);
      if (view) {
        this.inView.set(w.id, true);
        this.io?.observe(view);
      }
      this.applyVisibility(w.id);
    }
  }

  private card(work: GalleryWork): HTMLElement {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'card';
    btn.dataset.id = work.id;
    btn.style.setProperty('--accent', work.accent);
    btn.setAttribute('aria-label', `查看《${work.title}》全屏效果`);

    const useLive = work.live && Boolean(work.scene);
    let view: HTMLElement;
    if (useLive) {
      const span = document.createElement('span');
      span.className = 'card__view';
      span.dataset.id = work.id;
      view = span;
    } else if (work.coverUrl) {
      const img = document.createElement('img');
      img.className = 'card__view card__view--cover';
      img.src = work.coverUrl;
      img.alt = '';
      img.loading = 'lazy';
      view = img;
    } else {
      const span = document.createElement('span');
      span.className = 'card__view card__view--empty';
      span.textContent = work.error ? '作品加载失败' : '预览生成中';
      view = span;
    }

    const body = document.createElement('span');
    body.className = 'card__body';

    const title = document.createElement('span');
    title.className = 'card__title';
    title.textContent = work.title;

    const sub = document.createElement('span');
    sub.className = 'card__sub';
    sub.textContent = work.subtitle;

    const cta = document.createElement('span');
    cta.className = 'card__cta';
    cta.textContent = work.scene ? '全屏查看' : '作品暂不可用';
    if (work.scene) {
      const arrow = document.createElement('span');
      arrow.className = 'card__arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '→';
      cta.appendChild(arrow);
    }
    if (work.error) btn.title = `作品脚本加载失败：${work.error}`;

    body.append(title, sub, cta);
    btn.append(view, body);
    btn.disabled = !work.scene;
    if (work.scene) {
      btn.addEventListener('click', () => {
        const r = view.getBoundingClientRect();
        this.onOpen(work.id, { x: r.left, y: r.top, w: r.width, h: r.height });
      });
    }
    li.appendChild(btn);
    return li;
  }

  /** 每帧把卡片窗口的位置同步给对应 slot */
  syncRects(): void {
    for (const [id, el] of this.views) {
      if (!this.liveScenes.has(id)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1) continue;
      this.stage.setRect(thumbSlotId(id), { x: r.left, y: r.top, w: r.width, h: r.height });
    }
  }

  rectOf(id: string): Rect | null {
    const el = this.views.get(id);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return r.width < 1 || r.height < 1 ? null : { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  private applyVisibility(id: string): void {
    if (!this.liveScenes.has(id)) return;
    this.stage.setVisible(thumbSlotId(id), !this.paused && (this.inView.get(id) ?? false));
  }

  /** 详情页稳定后，缩略图被完全盖住，不必再渲染 */
  pauseThumbs(): void {
    this.paused = true;
    for (const id of this.liveScenes.keys()) this.applyVisibility(id);
  }

  resumeThumbs(): void {
    this.paused = false;
    for (const id of this.liveScenes.keys()) this.applyVisibility(id);
  }

  /** 转场期间让某张缩略图强制参与渲染，用于和详情页交叉淡入淡出 */
  keepThumb(id: string | null): void {
    if (id && this.liveScenes.has(id)) this.stage.setVisible(thumbSlotId(id), true);
  }

  setHidden(hidden: boolean): void {
    this.root?.classList.toggle('is-hidden', hidden);
  }

  resetThumbs(): void {
    for (const id of this.liveScenes.keys()) {
      this.stage.setAlpha(thumbSlotId(id), 1);
      this.stage.setRadius(thumbSlotId(id), THUMB_RADIUS);
    }
  }

  destroy(): void {
    this.io?.disconnect();
    this.unsubBackpack?.();
    this.unsubBackpack = null;
    for (const id of this.liveScenes.keys()) this.stage.removeSlot(thumbSlotId(id));
    this.liveScenes.clear();
    this.root?.remove();
    this.views.clear();
    this.inView.clear();
  }
}
