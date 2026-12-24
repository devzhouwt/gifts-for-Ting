/**
 * 圣诞树 13 场景 BGM：兑换获得「圣诞唱片」后解锁。
 * 解锁后场景右上角出现旋转的音乐标志，循环播放道具库里的
 * 《We Wish You a Merry Christmas》；点击标志可暂停/继续，
 * 暂停偏好记在本机浏览器（默认自动播放）。
 * 页面尚未有过用户交互（例如直接打开 #/s/tree13）时浏览器会拦截自动播放，
 * 此时等待第一次点击/按键后再开始播放。
 * 音频本体与背包里的唱片试听共用 bgmAudio.ts 的同一个 Audio。
 */

import {
  BGM_TRACK_NAME,
  BGM_UNLOCK_ITEM,
  ensureBgmAudio,
  isBgmPlaying,
  pauseBgm,
  playBgm,
  resetBgm,
  subscribeBgm,
} from './bgmAudio';
import { hasGiftInAnyWork, subscribeBackpack } from './backpack';

const PAUSED_KEY = 'gifts-for-Ting:bgm-paused';

export interface SceneBgmHandle {
  readonly active: boolean;
  dispose: () => void;
}

function isUnlocked(): boolean {
  return hasGiftInAnyWork(BGM_UNLOCK_ITEM);
}

function readPausedPref(): boolean {
  try {
    return window.localStorage.getItem(PAUSED_KEY) === '1';
  } catch {
    return false;
  }
}

function writePausedPref(paused: boolean): void {
  try {
    window.localStorage.setItem(PAUSED_KEY, paused ? '1' : '0');
  } catch {
    /* 隐私模式写不进去也不影响本次播放 */
  }
}

/** 双音符标志：外圈虚线 + 实心音符，播放时整体慢慢旋转 */
const NOTE_SVG = /* html */ `
  <svg class="bgm-toggle__disc" viewBox="0 0 48 48" aria-hidden="true">
    <circle cx="24" cy="24" r="21" fill="none" stroke="currentColor" stroke-opacity=".38" stroke-width="1.3" stroke-dasharray="2 5" stroke-linecap="round" />
    <circle cx="24" cy="24" r="16.6" fill="none" stroke="currentColor" stroke-opacity=".2" stroke-width="1" />
    <g fill="currentColor">
      <ellipse cx="18.6" cy="32.4" rx="4.3" ry="3.3" transform="rotate(-22 18.6 32.4)" />
      <ellipse cx="30.8" cy="29.4" rx="4.3" ry="3.3" transform="rotate(-22 30.8 29.4)" />
      <rect x="21.3" y="14.8" width="1.9" height="17.8" rx=".95" />
      <rect x="33.5" y="12.2" width="1.9" height="17.4" rx=".95" />
      <path d="M21.3 14.8 35.4 12.2v3.9L21.3 18.7Z" />
    </g>
  </svg>
`;

/** 在圣诞树 13 详情实例里挂载 BGM：只有已解锁「圣诞唱片」时才真正出现并播放 */
export function mountChristmasBgm(): SceneBgmHandle {
  let disposed = false;
  let active = false;
  let userPaused = readPausedPref();
  let btn: HTMLButtonElement | null = null;
  let gestureBound = false;

  const paint = (): void => {
    if (!btn) return;
    const on = isBgmPlaying();
    btn.classList.toggle('is-playing', on);
    btn.dataset.state = on ? 'playing' : 'paused';
    const label = on ? `场景 BGM 播放中 · ${BGM_TRACK_NAME}（点击暂停）` : `场景 BGM 已暂停（点击播放）`;
    btn.setAttribute('aria-label', label);
    btn.title = label;
  };

  // 自动播放被浏览器拦下时，等用户第一次交互（点场景/按键）再开始
  const onGesture = (e: Event): void => {
    // 点音乐标志本身交给 click 处理，避免这里先播放又被 click 判成暂停
    if (btn && e.target instanceof Node && btn.contains(e.target)) return;
    if (userPaused || isBgmPlaying()) return;
    tryPlay();
  };
  const bindGesture = (): void => {
    if (gestureBound) return;
    gestureBound = true;
    window.addEventListener('pointerdown', onGesture, true);
    window.addEventListener('keydown', onGesture, true);
  };
  const unbindGesture = (): void => {
    if (!gestureBound) return;
    gestureBound = false;
    window.removeEventListener('pointerdown', onGesture, true);
    window.removeEventListener('keydown', onGesture, true);
  };

  function tryPlay(): void {
    void playBgm(false).then((ok) => {
      if (disposed || !active) return;
      if (ok) unbindGesture();
      else bindGesture();
      paint();
    });
  }

  const activate = (): void => {
    if (active || disposed) return;
    active = true;
    ensureBgmAudio();

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'bgm-toggle';
    button.dataset.role = 'bgm-toggle';
    button.innerHTML = NOTE_SVG;
    button.addEventListener('click', () => {
      if (isBgmPlaying()) {
        pauseBgm();
        userPaused = true;
        writePausedPref(true);
        unbindGesture();
        paint();
      } else {
        userPaused = false;
        writePausedPref(false);
        tryPlay();
      }
    });
    btn = button;
    document.body.appendChild(button);
    resetBgm();
    paint();

    if (!userPaused) {
      // 页面已经有过点击（例如从画廊进来、刚点过兑换）：直接播放；
      // 否则先等第一次交互，避免控制台报自动播放被拦截
      const hasActivation = navigator.userActivation?.hasBeenActive !== false;
      if (hasActivation) tryPlay();
      else bindGesture();
    }
  };

  const deactivate = (): void => {
    if (!active) return;
    active = false;
    unbindGesture();
    pauseBgm();
    btn?.remove();
    btn = null;
  };

  const syncUnlock = (): void => {
    if (disposed) return;
    if (isUnlocked()) activate();
    else deactivate();
    paint();
  };

  const unsubscribeBackpack = subscribeBackpack(syncUnlock);
  const unsubscribeBgm = subscribeBgm(paint);
  syncUnlock();

  return {
    get active() {
      return active;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unsubscribeBackpack();
      unsubscribeBgm();
      deactivate();
    },
  };
}
