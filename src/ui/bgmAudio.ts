/**
 * 通用 BGM 共享音频：任意作品的场景 BGM 与背包道具试听共用同一个 Audio，
 * 保证任意时刻只有一路音乐，播放/暂停状态全局一致。
 * 曲目地址由作品 manifest 的 bgm 配置指定，经作品资源服务解析后传入。
 */

const BGM_VOLUME = 0.8;

let audio: HTMLAudioElement | null = null;
let currentUrl = '';
const listeners = new Set<() => void>();

function notify(): void {
  for (const cb of listeners) cb();
}

function ensureAudio(url: string): HTMLAudioElement {
  if (!audio) {
    audio = new Audio();
    audio.loop = true;
    audio.preload = 'auto';
    audio.volume = BGM_VOLUME;
    for (const ev of ['play', 'pause', 'ended'] as const) audio.addEventListener(ev, notify);
  }
  if (currentUrl !== url) {
    currentUrl = url;
    audio.src = url;
    try {
      audio.load();
    } catch {
      /* 某些环境 load 可能抛错，交给 play 处理 */
    }
  }
  return audio;
}

export function isBgmPlaying(): boolean {
  return Boolean(audio && !audio.paused && !audio.ended);
}

/** 回到开头 */
export function resetBgm(): void {
  if (!audio) return;
  try {
    audio.currentTime = 0;
  } catch {
    /* 尚未加载时设置 currentTime 可能抛错，忽略即可 */
  }
}

/**
 * 播放指定曲目的 BGM；restart 为 true 时从头播放。
 * 自动播放被浏览器拦截时不抛错，返回 false，由调用方决定是否等首次交互再试。
 */
export function playBgm(url: string, restart = false): Promise<boolean> {
  const el = ensureAudio(url);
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
