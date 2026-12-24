import type { Rect, Stage } from '../core/stage';
import type { ParticleScene } from '../scenes/types';
import { subscribeBackpack, totalProgress } from './backpack';
import { goBackpack } from './router';

export const THUMB_RADIUS = 14;

export function thumbSlotId(id: string): string {
  return `thumb:${id}`;
}

export class Gallery {
  private root!: HTMLElement;
  private views = new Map<string, HTMLElement>();
  private inView = new Map<string, boolean>();
  private io: IntersectionObserver | null = null;
  private paused = false;
  private unsubBackpack: (() => void) | null = null;

  constructor(
    private stage: Stage,
    private scenes: ParticleScene[],
    private onOpen: (scene: ParticleScene, rect: Rect) => void,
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

    root.appendChild(this.backpackButton());

    const grid = document.createElement('ul');
    grid.className = 'grid';
    for (const s of this.scenes) grid.appendChild(this.card(s));
    root.appendChild(grid);

    host.appendChild(root);
    this.root = root;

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
    for (const el of this.views.values()) this.io.observe(el);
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

  private card(scene: ParticleScene): HTMLLIElement {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'card';
    btn.dataset.id = scene.meta.id;
    btn.style.setProperty('--accent', scene.meta.accent);
    btn.setAttribute('aria-label', `查看《${scene.meta.title}》全屏效果`);

    const view = document.createElement('span');
    view.className = 'card__view';
    view.dataset.id = scene.meta.id;

    const body = document.createElement('span');
    body.className = 'card__body';

    const title = document.createElement('span');
    title.className = 'card__title';
    title.textContent = scene.meta.title;

    const sub = document.createElement('span');
    sub.className = 'card__sub';
    sub.textContent = scene.meta.subtitle;

    const cta = document.createElement('span');
    cta.className = 'card__cta';
    cta.textContent = '全屏查看';
    const arrow = document.createElement('span');
    arrow.className = 'card__arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '→';
    cta.appendChild(arrow);

    body.append(title, sub, cta);
    btn.append(view, body);
    btn.addEventListener('click', () => {
      const r = view.getBoundingClientRect();
      this.onOpen(scene, { x: r.left, y: r.top, w: r.width, h: r.height });
    });

    this.views.set(scene.meta.id, view);
    this.inView.set(scene.meta.id, true);
    li.appendChild(btn);
    return li;
  }

  /** 每帧把卡片窗口的位置同步给对应 slot */
  syncRects(): void {
    for (const [id, el] of this.views) {
      const r = el.getBoundingClientRect();
      if (r.width < 1) continue;
      this.stage.setRect(thumbSlotId(id), { x: r.left, y: r.top, w: r.width, h: r.height });
    }
  }

  addSlots(): void {
    for (const s of this.scenes) {
      this.stage.addSlot(thumbSlotId(s.meta.id), s, 'thumb', { radius: THUMB_RADIUS, alpha: 1 });
    }
  }

  rectOf(id: string): Rect | null {
    const el = this.views.get(id);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return r.width < 1 ? null : { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  private applyVisibility(id: string): void {
    this.stage.setVisible(thumbSlotId(id), !this.paused && (this.inView.get(id) ?? false));
  }

  /** 详情页稳定后，缩略图被完全盖住，不必再渲染 */
  pauseThumbs(): void {
    this.paused = true;
    for (const id of this.views.keys()) this.applyVisibility(id);
  }

  resumeThumbs(): void {
    this.paused = false;
    for (const id of this.views.keys()) this.applyVisibility(id);
  }

  /** 转场期间让某张缩略图强制参与渲染，用于和详情页交叉淡入淡出 */
  keepThumb(id: string | null): void {
    for (const other of this.views.keys()) {
      if (other === id) this.stage.setVisible(thumbSlotId(other), true);
    }
  }

  setHidden(hidden: boolean): void {
    this.root?.classList.toggle('is-hidden', hidden);
  }

  resetThumbs(): void {
    for (const id of this.views.keys()) {
      this.stage.setAlpha(thumbSlotId(id), 1);
      this.stage.setRadius(thumbSlotId(id), THUMB_RADIUS);
    }
  }

  destroy(): void {
    this.io?.disconnect();
    this.unsubBackpack?.();
    this.unsubBackpack = null;
    this.root?.remove();
    this.views.clear();
    this.inView.clear();
  }
}
