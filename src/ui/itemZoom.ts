/**
 * 道具放大查看：奖励弹窗与「我的背包」里点击道具后打开的全屏灯箱。
 * 覆盖在奖励弹窗 / 背包页之上；按 Esc、点关闭按钮或点击任意位置关闭。
 * 父级弹窗的 Esc 监听需先判断 isItemZoomOpen()，避免按 Esc 时连同父级一起关闭。
 * 传 audio（该作品 BGM 的播放入口）时打开即循环播放 BGM，灯箱里提供播放/暂停，
 * 关闭灯箱自动暂停。
 */

import type { WorkAudioController } from '../cartridge/catalog';

export interface ItemZoomOptions {
  name: string;
  image?: string;
  tag?: string;
  desc?: string;
  /** 无图道具的占位图形：gift 为礼盒图标，question 为问号 */
  fallback?: 'gift' | 'question';
  /** 打开灯箱时循环播放作品 BGM 并显示播放控制，关闭时暂停 */
  audio?: WorkAudioController;
}

let activeClose: (() => void) | null = null;

export function isItemZoomOpen(): boolean {
  return Boolean(activeClose);
}

export function closeItemZoom(): void {
  activeClose?.();
}

function giftSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('aria-hidden', 'true');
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

export function openItemZoom(opts: ItemZoomOptions): void {
  activeClose?.();

  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const overlay = document.createElement('div');
  overlay.className = 'iz-overlay';
  overlay.dataset.role = 'item-zoom';
  const stop = (e: Event) => e.stopPropagation();
  for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel', 'contextmenu']) {
    overlay.addEventListener(ev, stop);
  }

  const card = document.createElement('div');
  card.className = 'iz-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-label', `${opts.name}（放大查看）`);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'iz-close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', '关闭放大查看');

  const art = document.createElement('div');
  art.className = 'iz-art';
  if (opts.image) {
    const img = document.createElement('img');
    img.src = opts.image;
    img.alt = opts.name;
    img.className = 'iz-img';
    img.draggable = false;
    art.appendChild(img);
  } else if (opts.fallback === 'gift') {
    art.appendChild(giftSvg());
  } else {
    const q = document.createElement('span');
    q.className = 'iz-q';
    q.textContent = '?';
    art.appendChild(q);
  }

  const name = document.createElement('div');
  name.className = 'iz-name';
  name.textContent = opts.name;

  const tag = document.createElement('div');
  tag.className = 'iz-tag';
  if (opts.tag && opts.tag !== opts.name) {
    tag.textContent = opts.tag;
  } else {
    tag.style.display = 'none';
  }

  const desc = document.createElement('p');
  desc.className = 'iz-desc';
  if (opts.desc) {
    desc.textContent = opts.desc;
  } else {
    desc.style.display = 'none';
  }

  const audioCtl = opts.audio;
  let playBtn: HTMLButtonElement | null = null;
  let unsubBgm: (() => void) | null = null;
  const syncPlay = (): void => {
    if (!playBtn || !audioCtl) return;
    const on = audioCtl.isPlaying();
    playBtn.classList.toggle('is-playing', on);
    playBtn.dataset.state = on ? 'playing' : 'paused';
    const label = on ? '暂停播放' : '播放音乐';
    const aria = on ? '暂停播放音乐' : '播放音乐';
    const text = playBtn.querySelector('.iz-play__label');
    if (text) text.textContent = label;
    playBtn.setAttribute('aria-label', aria);
    playBtn.title = on ? '点击暂停' : '点击循环播放';
  };
  if (audioCtl) {
    playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'iz-play';
    playBtn.dataset.role = 'item-play';
    const note = document.createElement('span');
    note.className = 'iz-play__note';
    note.setAttribute('aria-hidden', 'true');
    note.textContent = '♪';
    const label = document.createElement('span');
    label.className = 'iz-play__label';
    playBtn.append(note, label);
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!audioCtl) return;
      if (audioCtl.isPlaying()) audioCtl.pause();
      else void audioCtl.play(false);
      syncPlay();
    });
    syncPlay();
  }

  const hint = document.createElement('p');
  hint.className = 'iz-hint';
  hint.textContent = '点击任意位置或按 Esc 关闭';

  card.append(closeBtn, art, name, tag, desc);
  if (playBtn) card.appendChild(playBtn);
  card.appendChild(hint);
  overlay.appendChild(card);
  document.body.appendChild(overlay);

  if (audioCtl) {
    unsubBgm = audioCtl.subscribe(syncPlay);
    // 打开即从头播放；浏览器拦截自动播放时按钮会显示「播放音乐」，点一下即可开始
    void audioCtl.play(true).then(syncPlay);
  }

  let closed = false;
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
  };
  const close = () => {
    if (closed) return;
    closed = true;
    if (unsubBgm) {
      unsubBgm();
      unsubBgm = null;
    }
    if (audioCtl) audioCtl.pause();
    window.removeEventListener('keydown', onKey, true);
    overlay.remove();
    if (activeClose === close) activeClose = null;
  };
  activeClose = close;

  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    close();
  });
  overlay.addEventListener('click', () => close());
  window.addEventListener('keydown', onKey, true);

  if (!reduced) {
    overlay.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
    card.animate(
      [
        { opacity: 0, transform: 'scale(.9)' },
        { opacity: 1, transform: 'scale(1)' },
      ],
      { duration: 220, easing: 'cubic-bezier(.2,.9,.25,1)' },
    );
  }
}
