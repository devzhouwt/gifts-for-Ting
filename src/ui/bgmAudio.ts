/**
 * 圣诞唱片 BGM 的共享音频：圣诞树 13 场景 BGM 与「我的背包」唱片试听共用同一个 Audio，
 * 保证任意时刻只有一路音乐，播放状态（播放/暂停）全局一致。
 * 音频文件来自道具库《We Wish You a Merry Christmas》。
 */

import bgmUrl from '../assets/audio/we-wish-you-a-merry-christmas.mp3?url';

/** 解锁场景 BGM / 背包唱片试听对应的道具 */
export const BGM_UNLOCK_ITEM = 'record-christmas';
export const BGM_TRACK_NAME = 'We Wish You a Merry Christmas';

const BGM_VOLUME = 0.8;

let audio: HTMLAudioElement | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const cb of listeners) cb();
}

/** 懒创建全局唯一的 BGM 音频元素（循环播放） */
export function ensureBgmAudio(): HTMLAudioElement {
  if (audio) return audio;
  const el = new Audio(bgmUrl);
  el.loop = true;
  el.preload = 'auto';
  el.volume = BGM_VOLUME;
  for (const ev of ['play', 'pause', 'ended'] as const) el.addEventListener(ev, notify);
  audio = el;
  return el;
}

export function isBgmPlaying(): boolean {
  return Boolean(audio && !audio.paused && !audio.ended);
}

/** 回到开头：进入圣诞树 13 场景或重新点开唱片试听时从头播放 */
export function resetBgm(): void {
  if (!audio) return;
  try {
    audio.currentTime = 0;
  } catch {
    /* 尚未加载时设置 currentTime 可能抛错，忽略即可 */
  }
}

/**
 * 播放 BGM；restart 为 true 时从开头播放。
 * 自动播放被浏览器拦截时不抛错，返回 false，由调用方决定是否等首次交互再试。
 */
export function playBgm(restart = false): Promise<boolean> {
  const el = ensureBgmAudio();
  if (restart) {
    try {
      el.currentTime = 0;
    } catch {
      /* 同上 */
    }
  }
  try {
    const p = el.play();
    if (p && typeof p.then === 'function') {
      return p.then(
        () => {
          notify();
          return true;
        },
        () => {
          notify();
          return false;
        },
      );
    }
    notify();
    return Promise.resolve(true);
  } catch {
    notify();
    return Promise.resolve(false);
  }
}

export function pauseBgm(): void {
  if (!audio || audio.paused) return;
  audio.pause();
  notify();
}

/** 订阅播放/暂停状态变化，返回取消订阅函数 */
export function subscribeBgm(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
