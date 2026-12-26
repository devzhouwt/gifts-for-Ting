/**
 * 我的背包：各作品获得的道具收集记录（保存在每个作品各自的存档里）+ 背包面板。
 *
 * - 作品与道具目录不再是静态表，而是由已安装卡带的 manifest 自动汇总（catalog）；
 *   装上新作品后，它的道具自动出现在背包对应作品分组下。
 * - 记录按作品分开，存在该作品自己的存档（save 键 __gifts）中；
 *   写入入口统一在 giftReward.ts 的 showGiftReward()：弹窗展示 = 已经获得。
 */

import { getCatalogWorks, type CatalogProp, type CatalogWork } from '../cartridge/catalog';
import { saveGet, saveSet } from '../cartridge/saves';
import { goGallery } from './router';
import { closeItemZoom, isItemZoomOpen, openItemZoom } from './itemZoom';

export type PropRarity = 'common' | 'rare';

export interface PropDef {
  id: string;
  name: string;
  tag: string;
  rarity: PropRarity;
  desc: string;
  obtain?: string;
  image?: string;
  mood?: string;
}

export interface WorkProps {
  id: string;
  title: string;
  subtitle: string;
  props: PropDef[];
}

const GiftsKey = '__gifts';

type Gifts = Record<string, { firstAt: number }>;

let activeWorkId: string | null = null;
const listeners = new Set<() => void>();
const giftCache = new Map<string, Gifts>();

function notify(): void {
  for (const cb of listeners) cb();
}

/** 作品目录刷新（安装/卸载/更新卡带）后通知所有背包订阅方重新统计进度 */
export function notifyBackpackChange(): void {
  notify();
}

function loadGifts(workId: string): Gifts {
  const hit = giftCache.get(workId);
  if (hit) return hit;
  let gifts: Gifts = {};
  try {
    const raw = saveGet(workId, GiftsKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        for (const [id, v] of Object.entries(parsed)) {
          const rec = v as { firstAt?: unknown } | null;
          if (!rec || typeof rec !== 'object') continue;
          gifts[id] = {
            firstAt:
              typeof rec.firstAt === 'number' && Number.isFinite(rec.firstAt) ? rec.firstAt : 0,
          };
        }
      }
    }
  } catch {
    gifts = {};
  }
  giftCache.set(workId, gifts);
  return gifts;
}

function persistGifts(workId: string, gifts: Gifts): void {
  giftCache.set(workId, gifts);
  saveSet(workId, GiftsKey, JSON.stringify(gifts));
}

export function setActiveWork(id: string | null): void {
  activeWorkId = id;
}

export function getActiveWork(): string | null {
  return activeWorkId;
}

export type RecordGiftResult = 'added' | 'duplicate' | 'ignored';

/**
 * 记录一件道具的获得。workId 缺省取当前打开的作品；作品未安装或没有该道具时忽略。
 * 每件道具每个作品只能获得一次：已有记录时返回 duplicate，不重复写入。
 */
export function recordGift(itemId: string, workId: string | null = activeWorkId): RecordGiftResult {
  if (!workId) return 'ignored';
  const work = getCatalogWorks().find((w) => w.id === workId);
  if (!work || !work.props.some((p) => p.id === itemId)) return 'ignored';
  const gifts = { ...loadGifts(workId) };
  if (gifts[itemId]) return 'duplicate';
  gifts[itemId] = { firstAt: Date.now() };
  persistGifts(workId, gifts);
  notify();
  return 'added';
}

/** 清除某作品（缺省当前打开作品）的全部已获得道具记录 */
export function clearAllGifts(workId: string | null = activeWorkId): void {
  if (!workId) return;
  persistGifts(workId, {});
  notify();
}

export function subscribeBackpack(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function propToDef(p: CatalogProp): PropDef {
  return {
    id: p.id,
    name: p.name,
    tag: p.tag,
    rarity: p.rarity,
    desc: p.desc,
    obtain: p.obtain,
    image: p.image,
    mood: p.mood,
  };
}

function catalogWorkToProps(w: CatalogWork): WorkProps {
  return { id: w.id, title: w.title, subtitle: w.subtitle, props: w.props.map(propToDef) };
}

/** 当前已安装作品（含 manifest 声明的道具）→ 背包分组列表 */
export function listBackpackWorks(): WorkProps[] {
  return getCatalogWorks().map(catalogWorkToProps);
}

export function findProp(itemId: string): PropDef | undefined {
  for (const w of getCatalogWorks()) {
    const p = w.props.find((x) => x.id === itemId);
    if (p) return propToDef(p);
  }
  return undefined;
}

export function hasGift(workId: string, itemId: string): boolean {
  return Boolean(loadGifts(workId)[itemId]);
}

/** 任意作品里是否获得过该道具（跨作品判定用） */
export function hasGiftInAnyWork(itemId: string): boolean {
  return getCatalogWorks().some((w) => Boolean(loadGifts(w.id)[itemId]));
}

export interface Progress {
  owned: number;
  total: number;
}

export function workProgress(work: WorkProps): Progress {
  const gifts = loadGifts(work.id);
  let owned = 0;
  for (const p of work.props) if (gifts[p.id]) owned++;
  return { owned, total: work.props.length };
}

export function totalProgress(): Progress {
  let owned = 0;
  let total = 0;
  for (const w of listBackpackWorks()) {
    const p = workProgress(w);
    owned += p.owned;
    total += p.total;
  }
  return { owned, total };
}

/** 作品 BGM 的试听控制器：该作品有 bgm 配置时提供（供道具放大灯箱使用） */
function audioForProp(workId: string, propId: string) {
  const work = getCatalogWorks().find((w) => w.id === workId);
  if (!work?.audio) return undefined;
  if (work.audio.unlockProp && work.audio.unlockProp !== propId) return undefined;
  return work.audio;
}

// ---------------- 面板 ----------------

let openOverlay: HTMLElement | null = null;
let closeActive: (() => void) | null = null;

/** 关闭当前打开的面板（如果有） */
export function closeBackpack(): void {
  closeActive?.();
}

function giftGlyph(owned: boolean): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('bp-item__glyph');
  if (!owned) svg.classList.add('is-silhouette');
  const add = (tag: string, attrs: Record<string, string>) => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.appendChild(el);
  };
  add('rect', { x: '11', y: '25', width: '42', height: '29', rx: '4' });
  add('rect', { x: '8', y: '18', width: '48', height: '11', rx: '3' });
  add('rect', { x: '29', y: '18', width: '6', height: '36' });
  add('path', { d: 'M32 18c-5-9-16-10-17-3-0.6 5 8 4 17 3Zm0 0c5-9 16-10 17-3 0.6 5-8 4-17 3Z' });
  return svg;
}

function itemCard(workId: string, prop: PropDef): HTMLLIElement {
  const owned = hasGift(workId, prop.id);
  const audio = owned ? audioForProp(workId, prop.id) : undefined;
  const playsAudio = Boolean(audio);

  const li = document.createElement('li');
  const card = document.createElement('div');
  card.className = `bp-item${owned ? ' is-owned is-zoomable' : ''}`;
  card.dataset.item = prop.id;
  card.dataset.state = owned ? 'owned' : 'unowned';
  card.title = owned
    ? playsAudio
      ? `点击放大查看并播放 · ${prop.desc}`
      : `点击放大查看 · ${prop.desc}`
    : '尚未获得';
  if (owned) {
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');
    card.setAttribute('aria-label', playsAudio ? `${prop.name}，点击放大查看并播放` : `${prop.name}，点击放大查看`);
    const openZoom = () =>
      openItemZoom({
        name: prop.name,
        image: prop.image,
        tag: prop.tag,
        desc: prop.desc,
        fallback: prop.image ? undefined : 'gift',
        audio,
      });
    card.addEventListener('click', openZoom);
    card.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      openZoom();
    });
  }

  const art = document.createElement('div');
  art.className = 'bp-item__art';
  if (owned) {
    if (prop.image) {
      const img = document.createElement('img');
      img.src = prop.image;
      img.alt = prop.name;
      img.className = 'bp-item__img';
      art.appendChild(img);
    } else {
      art.appendChild(giftGlyph(true));
    }
  } else if (prop.image) {
    const img = document.createElement('img');
    img.src = prop.image;
    img.alt = '';
    img.className = 'bp-item__img is-silhouette';
    art.appendChild(img);
    const q = document.createElement('span');
    q.className = 'bp-item__q';
    q.textContent = '?';
    art.appendChild(q);
  } else {
    art.appendChild(giftGlyph(false));
    const q = document.createElement('span');
    q.className = 'bp-item__q';
    q.textContent = '?';
    art.appendChild(q);
  }

  const name = document.createElement('div');
  name.className = 'bp-item__name';
  name.textContent = owned ? prop.name : '？？';

  const state = document.createElement('div');
  state.className = 'bp-item__state';
  state.textContent = owned ? '已获得' : '未获得';

  if (prop.rarity === 'rare' && prop.obtain) {
    // 稀有道具：名称下方只展示获得方式（不再显示通用类型标签）
    const obtain = document.createElement('div');
    obtain.className = 'bp-item__obtain';
    obtain.textContent = prop.obtain;
    card.append(art, name, obtain, state);
    li.appendChild(card);
    return li;
  }

  const tag = document.createElement('div');
  tag.className = 'bp-item__tag';
  tag.textContent = prop.tag;

  card.append(art, name, tag, state);
  li.appendChild(card);
  return li;
}

function categoryBlock(label: string, rarity: PropRarity, work: WorkProps): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'bp-cat';

  const head = document.createElement('div');
  head.className = `bp-cat__label bp-cat__label--${rarity}`;
  head.textContent = label;
  wrap.appendChild(head);

  const grid = document.createElement('ul');
  grid.className = 'bp-grid';
  const props = work.props.filter((p) => p.rarity === rarity);
  if (props.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'bp-empty-slot';
    empty.textContent = rarity === 'rare' ? '稀有道具 · 待揭晓' : '暂无普通道具';
    grid.appendChild(empty);
  } else {
    for (const p of props) grid.appendChild(itemCard(work.id, p));
  }
  wrap.appendChild(grid);
  return wrap;
}

function workSection(work: WorkProps): HTMLElement {
  const sec = document.createElement('section');
  sec.className = 'bp-work';
  sec.dataset.work = work.id;

  const prog = workProgress(work);
  const head = document.createElement('header');
  head.className = 'bp-work__head';
  head.innerHTML = /* html */ `
    <div class="bp-work__title">
      <h3></h3>
      <p></p>
    </div>
    <span class="bp-work__count">已获得 ${prog.owned} / ${prog.total}</span>
  `;
  (head.querySelector('h3') as HTMLElement).textContent = work.title;
  (head.querySelector('p') as HTMLElement).textContent = work.subtitle;
  sec.appendChild(head);
  sec.append(categoryBlock('普通道具', 'common', work), categoryBlock('稀有道具', 'rare', work));
  return sec;
}

/** 打开全屏「我的背包」页面；重复打开会先关掉旧页面 */
export function openBackpack(): void {
  closeActive?.();

  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const overlay = document.createElement('div');
  overlay.className = 'bp-overlay';
  overlay.dataset.role = 'backpack';
  overlay.addEventListener('pointermove', (e) => e.stopPropagation());
  overlay.addEventListener('pointerdown', (e) => e.stopPropagation());
  overlay.addEventListener('wheel', (e) => e.stopPropagation());

  const page = document.createElement('div');
  page.className = 'bp-page';
  page.setAttribute('role', 'dialog');
  page.setAttribute('aria-modal', 'true');
  page.setAttribute('aria-label', '我的背包');

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'bp-back';
  backBtn.textContent = '← 返回';
  backBtn.setAttribute('aria-label', '返回画廊');
  backBtn.addEventListener('click', () => goGallery());

  const head = document.createElement('header');
  head.className = 'bp-bar';
  const all = totalProgress();
  head.innerHTML = /* html */ `
    <div class="bp-bar__lead">
      <p class="bp-eyebrow">MY BACKPACK</p>
      <h2>我的背包</h2>
    </div>
    <p class="bp-sum">已获得 <b>${all.owned}</b> / ${all.total} 件道具</p>
  `;
  head.prepend(backBtn);

  const body = document.createElement('div');
  body.className = 'bp-body';
  const works = document.createElement('div');
  works.className = 'bp-works';
  const list = listBackpackWorks();
  if (list.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'bp-foot';
    empty.textContent = '还没有安装任何作品，去「作品商店」装载一部吧。';
    works.appendChild(empty);
  }
  for (const work of list) works.appendChild(workSection(work));
  body.appendChild(works);

  const foot = document.createElement('p');
  foot.className = 'bp-foot';
  foot.textContent = '每个作品的道具与存档独立保存在本机 · 收下奖励后自动收入背包';

  page.append(head, body, foot);
  overlay.appendChild(page);
  document.body.appendChild(overlay);
  openOverlay = overlay;

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    if (isItemZoomOpen()) return;
    // 捕获阶段拦下，避免详情页的 Esc 监听顺手返回画廊；背包页按 Esc 与「返回」一致
    e.preventDefault();
    e.stopImmediatePropagation();
    goGallery();
  };

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    closeItemZoom();
    window.removeEventListener('keydown', onKey, true);
    overlay.remove();
    if (openOverlay === overlay) openOverlay = null;
    if (closeActive === close) closeActive = null;
  };
  closeActive = close;

  window.addEventListener('keydown', onKey, true);

  if (!reduced) {
    overlay.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
    page.animate(
      [
        { opacity: 0, transform: 'translateY(10px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 260, easing: 'cubic-bezier(.2,.9,.25,1)' },
    );
  }
}
