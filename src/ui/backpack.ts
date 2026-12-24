/**
 * 我的背包：各作品获得的道具收集记录（保存在本机浏览器）+ 背包面板。
 *
 * 记录键为 `workId:itemId`，按作品分开统计；同一件道具在不同作品里分别算一件。
 * 写入入口统一在 giftReward.ts 的 showGiftReward()：弹窗展示 = 已经获得。
 * 关闭阶段时自动补发的礼盒不弹奖励窗，因此不会进背包。
 */

import artZhouUrl from '../assets/art-words/zhou.webp?url';
import { goGallery } from './router';
import { closeItemZoom, isItemZoomOpen, openItemZoom } from './itemZoom';
import { BGM_UNLOCK_ITEM } from './bgmAudio';
import artTingUrl from '../assets/art-words/ting.webp?url';
import artYiUrl from '../assets/art-words/yi.webp?url';
import artWenUrl from '../assets/art-words/wen.webp?url';
import artTaoUrl from '../assets/art-words/tao.webp?url';
import artYanUrl from '../assets/art-words/yan.webp?url';
import badgeShengUrl from '../assets/badges/sheng.webp?url';
import badgeDanUrl from '../assets/badges/dan.webp?url';
import badgeKuaiUrl from '../assets/badges/kuai.webp?url';
import badgeLeUrl from '../assets/badges/le.webp?url';
import pendantYanYiTingUrl from '../assets/rewards/pendant-yan-yi-ting.webp?url';
import pendantZhouWenTaoUrl from '../assets/rewards/pendant-zhou-wen-tao.webp?url';
import recordChristmasUrl from '../assets/rewards/christmas-record.webp?url';

export type PropRarity = 'common' | 'rare';

export interface PropDef {
  id: string;
  name: string;
  tag: string;
  rarity: PropRarity;
  desc: string;
  /** 稀有道具的获得方式（卡片名称下方展示，如「集齐艺术字 周、文、涛 兑换」） */
  obtain?: string;
  /** 无图道具（例如小游戏「神秘礼盒」）用代码画的礼盒图标展示 */
  image?: string;
}

export interface WorkProps {
  id: string;
  title: string;
  subtitle: string;
  props: PropDef[];
}

const ART_PROPS: PropDef[] = [
  { id: 'art-zhou', name: '周', tag: '冰雪艺术字', rarity: 'common', desc: '冰雪艺术字 · 周', image: artZhouUrl },
  { id: 'art-ting', name: '婷', tag: '圣诞艺术字', rarity: 'common', desc: '圣诞艺术字 · 婷', image: artTingUrl },
  { id: 'art-yi', name: '怡', tag: '冰雪艺术字', rarity: 'common', desc: '冰雪艺术字 · 怡', image: artYiUrl },
  { id: 'art-wen', name: '文', tag: '圣诞艺术字', rarity: 'common', desc: '圣诞艺术字 · 文', image: artWenUrl },
  { id: 'art-tao', name: '涛', tag: '圣诞艺术字', rarity: 'common', desc: '圣诞艺术字 · 涛', image: artTaoUrl },
  { id: 'art-yan', name: '闫', tag: '圣诞艺术字', rarity: 'common', desc: '圣诞艺术字 · 闫', image: artYanUrl },
];

/** 普通道具 · 圣诞徽章（道具库/艺术字）：四枚一套「圣诞快乐」 */
const BADGE_PROPS: PropDef[] = [
  { id: 'badge-sheng', name: '圣', tag: '圣诞徽章', rarity: 'common', desc: '圣诞徽章 · 圣', image: badgeShengUrl },
  { id: 'badge-dan', name: '诞', tag: '圣诞徽章', rarity: 'common', desc: '圣诞徽章 · 诞', image: badgeDanUrl },
  { id: 'badge-kuai', name: '快', tag: '圣诞徽章', rarity: 'common', desc: '圣诞徽章 · 快', image: badgeKuaiUrl },
  { id: 'badge-le', name: '乐', tag: '圣诞徽章', rarity: 'common', desc: '圣诞徽章 · 乐', image: badgeLeUrl },
];

/** 稀有道具 · 兑换商店：两枚 Q 版挂件 + 圣诞唱片，只在圣诞树 13 的兑换商店获得 */
const RARE_REWARD_PROPS: PropDef[] = [
  {
    id: 'pendant-yan-yi-ting',
    name: '闫怡婷Q版挂件',
    tag: '稀有挂件',
    rarity: 'rare',
    desc: '稀有挂件 · 集齐艺术字 闫、怡、婷 后在圣诞兑换商店兑换',
    obtain: '集齐艺术字 闫、怡、婷 兑换',
    image: pendantYanYiTingUrl,
  },
  {
    id: 'pendant-zhou-wen-tao',
    name: '周文涛Q版挂件',
    tag: '稀有挂件',
    rarity: 'rare',
    desc: '稀有挂件 · 集齐艺术字 周、文、涛 后在圣诞兑换商店兑换',
    obtain: '集齐艺术字 周、文、涛 兑换',
    image: pendantZhouWenTaoUrl,
  },
  {
    id: 'record-christmas',
    name: '圣诞唱片',
    tag: '稀有唱片',
    rarity: 'rare',
    desc: '某位神秘靓仔的吉他作品，百听不厌。',
    obtain: '集齐徽章 圣、诞、快、乐 兑换',
    image: recordChristmasUrl,
  },
];

/** 作品目录：圣诞树 06–12 已删除，只保留圣诞树 13；稀有档为兑换商店三件道具 */
export const BACKPACK_WORKS: WorkProps[] = [
  { id: 'tree13', title: '2026圣诞快乐呀', subtitle: '暗夜荧光 · 灯串与飘雪', props: [...ART_PROPS, ...BADGE_PROPS, ...RARE_REWARD_PROPS] },
];

const STORAGE_KEY = 'gifts-for-Ting:backpack';
/** v1 曾带 count 计数；v2 起只记录是否获得（firstAt），道具不可重复获得 */
const STORAGE_VERSION = 2;

interface PropRecord {
  firstAt: number;
}

type Store = Record<string, PropRecord>;

function loadStore(): Store {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { v?: number; items?: unknown };
    if (!parsed || (parsed.v !== 1 && parsed.v !== STORAGE_VERSION) || !parsed.items || typeof parsed.items !== 'object') return {};
    const out: Store = {};
    for (const [key, val] of Object.entries(parsed.items as Record<string, unknown>)) {
      const r = val as { count?: unknown; firstAt?: unknown } | null;
      if (!r || typeof r !== 'object') continue;
      // 旧版 count >= 1 的记录保留为「已获得」；新版缺失记录直接跳过
      const had = typeof r.count === 'number' ? r.count >= 1 : typeof r.firstAt === 'number';
      if (!had) continue;
      out[key] = { firstAt: typeof r.firstAt === 'number' && Number.isFinite(r.firstAt) ? r.firstAt : 0 };
    }
    return out;
  } catch {
    return {};
  }
}

function saveStore(store: Store): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: STORAGE_VERSION, items: store }));
  } catch {
    /* 隐私模式等场景写不进去就算了，本次会话内仍可正常查看 */
  }
}

let records: Store = loadStore();
let activeWorkId: string | null = null;
const listeners = new Set<() => void>();

export function setActiveWork(id: string | null): void {
  activeWorkId = id;
}

function findWork(workId: string): WorkProps | undefined {
  return BACKPACK_WORKS.find((w) => w.id === workId);
}

function recordKey(workId: string, itemId: string): string {
  return `${workId}:${itemId}`;
}

export type RecordGiftResult = 'added' | 'duplicate' | 'ignored';

/**
 * 记录一件道具的获得。workId 缺省取当前打开的作品；目录里没有的组合直接忽略。
 * 每件道具每个作品只能获得一次：已有记录时返回 duplicate，不重复写入。
 */
export function recordGift(itemId: string, workId: string | null = activeWorkId): RecordGiftResult {
  if (!workId) return 'ignored';
  const work = findWork(workId);
  if (!work || !work.props.some((p) => p.id === itemId)) return 'ignored';
  const key = recordKey(workId, itemId);
  if (records[key]) return 'duplicate';
  records = { ...records, [key]: { firstAt: Date.now() } };
  saveStore(records);
  for (const cb of listeners) cb();
  return 'added';
}

/** 调参面板「清除已获得道具」：清空本机全部获得记录并通知订阅方（画廊进度角标等）刷新 */
export function clearAllGifts(): void {
  records = {};
  saveStore(records);
  for (const cb of listeners) cb();
}

export function subscribeBackpack(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function findProp(itemId: string): PropDef | undefined {
  for (const work of BACKPACK_WORKS) {
    const hit = work.props.find((p) => p.id === itemId);
    if (hit) return hit;
  }
  return undefined;
}

export function hasGift(workId: string, itemId: string): boolean {
  return Boolean(records[recordKey(workId, itemId)]);
}

/** 任意作品里是否获得过该道具：用于跨作品继承的判定（兼容历史上其它作品/旧记录里已获得的道具） */
export function hasGiftInAnyWork(itemId: string): boolean {
  const suffix = `:${itemId}`;
  return Object.keys(records).some((key) => key.endsWith(suffix));
}

export interface Progress {
  owned: number;
  total: number;
}

export function workProgress(work: WorkProps): Progress {
  let owned = 0;
  for (const p of work.props) if (hasGift(work.id, p.id)) owned++;
  return { owned, total: work.props.length };
}

export function totalProgress(): Progress {
  let owned = 0;
  let total = 0;
  for (const w of BACKPACK_WORKS) {
    const p = workProgress(w);
    owned += p.owned;
    total += p.total;
  }
  return { owned, total };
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
  const playsAudio = prop.id === BGM_UNLOCK_ITEM;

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
        audio: playsAudio,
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
    empty.textContent = '稀有道具 · 待揭晓';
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
  for (const work of BACKPACK_WORKS) works.appendChild(workSection(work));
  body.appendChild(works);

  const foot = document.createElement('p');
  foot.className = 'bp-foot';
  foot.textContent = '道具记录保存在本机浏览器 · 收下奖励后自动收入背包';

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
