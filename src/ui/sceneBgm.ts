/**
 * 通用作品 BGM：按作品 manifest 的 bgm 配置（音频资源路径 / 曲名 / 解锁道具）挂载。
 * 解锁后详情页右上角出现旋转的音乐标志，循环播放；点击可暂停/继续，
 * 暂停偏好记在该作品自己的存档里（默认自动播放）。
 * 页面尚未有过用户交互时浏览器会拦截自动播放，此时等待第一次点击/按键后再开始播放。
 * 音频本体与背包里的道具试听共用 bgmAudio.ts 的同一个 Audio。
 */
import {
  isBgmPlaying,
  pauseBgm,
  playBgm,
  resetBgm,
  subscribeBgm,
} from './bgmAudio';
import { hasGift, subscribeBackpack } from './backpack';
import { saveGet, saveSet } from '../cartridge/saves';
import type { CartridgeManifest } from '../cartridge/types';
import type { WorkAudioController } from '../cartridge/catalog';

const PAUSED_KEY = 'gifts-for-Ting:bgm-paused';

export interface SceneBgmHandle {
  readonly active: boolean;
  dispose: () => void;
}

/** 挂载 BGM 所需的最小作品信息 */
export interface WorkBgmContext {
  readonly id: string;
  readonly manifest: CartridgeManifest;
  url(path: string): string;
}

/** 作品 BGM 的公共播放入口：场景挂载与道具试听共用 */
export function createWorkAudio(ctx: WorkBgmContext): WorkAudioController | undefined {
  const bgm = ctx.manifest.bgm;
  if (!bgm) return undefined;
  const trackUrl = ctx.url(bgm.audio);
  return {
    trackName: bgm.trackName,
    unlockProp: bgm.unlockProp,
    play: (restart = false) => playBgm(trackUrl, restart),
    pause: () => pauseBgm(),
    reset: () => resetBgm(),
    isPlaying: () => isBgmPlaying(),
    subscribe: (cb) => subscribeBgm(cb),
  };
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

/** 在详情实例里挂载该作品的 BGM：只有已解锁（或未设置解锁道具）时才真正出现并播放 */
export function mountWorkBgm(ctx: WorkBgmContext): SceneBgmHandle {
  const audioCtl = createWorkAudio(ctx);
  const bgm = ctx.manifest.bgm;
  const workId = ctx.id;
  let disposed = false;
  let active = false;
  let userPaused = saveGet(workId, PAUSED_KEY) === '1';
  let btn: HTMLButtonElement | null = null;
  let gestureBound = false;
  if (!audioCtl || !bgm) {
    return { get active() { return false; }, dispose: () => {} };
  }
  const ctl = audioCtl;

  const paint = (): void => {
    if (!btn) return;
    const on = isBgmPlaying();
    btn.classList.toggle('is-playing', on);
    btn.dataset.state = on ? 'playing' : 'paused';
    const label = on
      ? `场景 BGM 播放中 · ${bgm.trackName}（点击暂停）`
      : `场景 BGM 已暂停（点击播放）`;
    btn.setAttribute('aria-label', label);
    btn.title = label;
  };

  // 自动播放被浏览器拦下时，等用户第一次交互（点场景/按键）再开始
  const onGesture = (e: Event): void => {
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
    void ctl.play(false).then((ok) => {
      if (disposed || !active) return;
      if (ok) unbindGesture();
      else bindGesture();
      paint();
    });
  }

  const activate = (): void => {
    if (active || disposed) return;
    active = true;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'bgm-toggle';
    button.dataset.role = 'bgm-toggle';
    button.innerHTML = NOTE_SVG;
    button.addEventListener('click', () => {
      if (isBgmPlaying()) {
        ctl.pause();
        userPaused = true;
        saveSet(workId, PAUSED_KEY, '1');
        unbindGesture();
        paint();
      } else {
        userPaused = false;
        saveSet(workId, PAUSED_KEY, '0');
        tryPlay();
      }
    });
    btn = button;
    document.body.appendChild(button);
    paint();

    if (!userPaused) {
      // 每次进入场景都从头播放
      ctl.reset();
      const hasActivation = navigator.userActivation?.hasBeenActive !== false;
      if (hasActivation) tryPlay();
      else bindGesture();
    }
  };

  const deactivate = (): void => {
    if (!active) return;
    active = false;
    unbindGesture();
    ctl.pause();
    btn?.remove();
    btn = null;
  };

  const isUnlocked = (): boolean =>
    !bgm.unlockProp || hasGift(workId, bgm.unlockProp);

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
