/**
 * 礼盒奖励公共逻辑：作品里的礼盒被任何互动方式（点击/拖拽/碰撞等）获得并打开后，
 * 统一走这里取该作品 manifest 声明的道具配置并弹出奖励窗口。
 * 聊天/场景只负责「礼盒怎么打开」的视觉动画，拿到礼物后调用 showGiftReward(target, itemId)。
 *
 * 作品侧通过 SDK（@gift/sdk）的 showGiftReward(itemId, opts) 调用，SDK 自动绑定当前作品。
 */

import { recordGift, type PropDef } from './backpack';
import { closeItemZoom, isItemZoomOpen, openItemZoom } from './itemZoom';
import type { CartridgeBgm } from '../cartridge/types';
import type { WorkAudioController } from '../cartridge/catalog';

export interface GiftItem {
  id: string;
  name: string;
  desc: string;
  /** 礼物图片 URL；留空时显示占位框 */
  image?: string;
  /** 稀有度/类型标签，可选 */
  tag?: string;
  /** 奖励弹窗描述文字的专属动效名（styles.css 的 .gift-desc--<mood>） */
  mood?: string;
}

/** 奖励弹窗的兜底礼物配置（道具未在 manifest 中声明时展示） */
export const PLACEHOLDER_GIFT_ITEM: GiftItem = {
  id: 'placeholder',
  name: '神秘礼物',
  desc: '礼盒中的游戏礼物展示位，正式素材与文案待补充。',
  tag: '待揭晓',
};

export interface GiftRewardTarget {
  /** 作品 id：获得记录记在该作品自己的存档里 */
  id: string;
  /** 作品标题（BGM 解锁说明里展示） */
  title: string;
  /** 该作品 manifest 声明的道具（image 已解析为可用 URL） */
  props: PropDef[];
  /** 道具放大灯箱里试听的作品 BGM 控制器 */
  audio?: WorkAudioController;
  /** 作品 BGM 配置（用于展示 BGM 解锁提示） */
  bgm?: CartridgeBgm;
}

export function getGiftItem(target: GiftRewardTarget, id: string): GiftItem {
  const prop = target.props.find((p) => p.id === id);
  if (prop) {
    return {
      id: prop.id,
      name: prop.name,
      desc: prop.desc,
      tag: prop.tag,
      image: prop.image,
      mood: prop.mood,
    };
  }
  return { ...PLACEHOLDER_GIFT_ITEM, id };
}

export interface GiftRewardHandle {
  readonly open: boolean;
  close: () => void;
  dispose: () => void;
}

export interface GiftRewardOptions {
  /** 弹窗顶部小标题，默认「获得礼物」 */
  title?: string;
  /** 覆盖礼物配置里的描述，用于按获取方式说明达成条件 */
  desc?: string;
  onClose?: () => void;
}

let activeHandle: GiftRewardHandle | null = null;

/** 重复获得：不弹奖励卡片，只给一条短暂提示「该道具此前已获得」 */
function showDuplicateNotice(item: GiftItem, onClose?: () => void): GiftRewardHandle {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const layer = document.createElement('div');
  layer.style.cssText =
    'position:fixed;inset:0;z-index:96;display:flex;align-items:flex-start;justify-content:center;' +
    'padding:76px 16px 0;box-sizing:border-box;pointer-events:none;' +
    'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;';

  const toast = document.createElement('div');
  toast.setAttribute('role', 'status');
  toast.dataset.role = 'gift-duplicate';
  toast.style.cssText =
    'pointer-events:auto;max-width:min(340px,100%);padding:12px 22px;border-radius:14px;text-align:center;' +
    'background:linear-gradient(165deg,rgba(12,24,18,.97),rgba(5,10,8,.98));' +
    'border:1px solid rgba(255,217,138,.42);color:#f3fff8;font-size:13px;letter-spacing:.08em;' +
    'box-shadow:0 18px 50px rgba(0,0,0,.6),inset 0 0 0 1px rgba(255,217,138,.06);';

  const main = document.createElement('div');
  main.textContent = '该道具此前已获得';

  const sub = document.createElement('div');
  sub.textContent = item.tag ? `${item.name} · ${item.tag}` : item.name;
  sub.style.cssText = 'margin-top:4px;color:#9fc4b1;font-size:11px;letter-spacing:.06em;';

  toast.append(main, sub);
  layer.appendChild(toast);
  document.body.appendChild(layer);

  let closed = false;
  let timer = 0;
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
  };
  const close = () => {
    if (closed) return;
    closed = true;
    window.clearTimeout(timer);
    window.removeEventListener('keydown', onKey, true);
    layer.remove();
    if (activeHandle === handle) activeHandle = null;
    onClose?.();
  };
  const handle: GiftRewardHandle = {
    get open() {
      return !closed;
    },
    close,
    dispose: close,
  };
  activeHandle = handle;

  // 提示不拦操作：点提示本身可提前关掉，其余位置照常玩
  toast.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    close();
  });
  window.addEventListener('keydown', onKey, true);
  timer = window.setTimeout(close, reduced ? 3000 : 3600);

  if (!reduced) {
    toast.animate(
      [
        { opacity: 0, transform: 'translateY(-8px) scale(.96)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' },
      ],
      { duration: 220, easing: 'cubic-bezier(.2,.9,.25,1)' },
    );
  }

  return handle;
}

export function showGiftReward(
  target: GiftRewardTarget,
  itemId: string,
  opts: GiftRewardOptions = {},
): GiftRewardHandle {
  activeHandle?.close();
  const item = getGiftItem(target, itemId);
  // 弹窗展示 = 首次获得：统一在这里记入「我的背包」（记到该作品自己的存档里）
  // 每件道具同一作品只能获得一次；重复获得只提示「该道具此前已获得」
  const record = recordGift(itemId, target.id);
  if (record === 'duplicate') return showDuplicateNotice(item, opts.onClose);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const overlay = document.createElement('div');
  overlay.style.cssText =
    'position:fixed;inset:0;z-index:97;display:flex;align-items:center;justify-content:center;' +
    'padding:20px;box-sizing:border-box;background:rgba(2,6,4,.58);backdrop-filter:blur(5px);' +
    '-webkit-backdrop-filter:blur(5px);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;';
  // 和调参面板一样挡掉冒泡到 window 的指针事件，弹窗里操作不带动树旋转/视差
  overlay.addEventListener('pointermove', (e) => e.stopPropagation());
  overlay.addEventListener('pointerdown', (e) => e.stopPropagation());

  const dialog = document.createElement('div');
  dialog.dataset.role = 'gift-reward';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.style.cssText =
    'position:relative;width:min(360px,100%);box-sizing:border-box;padding:26px 24px 22px;text-align:center;' +
    'border-radius:18px;background:linear-gradient(165deg,rgba(12,24,18,.97),rgba(5,10,8,.98));' +
    'border:1px solid rgba(95,227,161,.36);color:#e6f5ec;' +
    'box-shadow:0 24px 70px rgba(0,0,0,.66),inset 0 0 0 1px rgba(255,217,138,.06);';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', '关闭');
  closeBtn.style.cssText =
    'position:absolute;top:10px;right:12px;width:28px;height:28px;padding:0;border-radius:999px;' +
    'border:1px solid rgba(95,227,161,.3);background:rgba(95,227,161,.06);color:#9fd8bd;' +
    'font:16px/1 ui-monospace,monospace;cursor:pointer;transition:color .18s,border-color .18s,background .18s;';
  closeBtn.addEventListener('pointerenter', () => {
    closeBtn.style.color = '#eafff4';
    closeBtn.style.borderColor = 'rgba(95,227,161,.7)';
    closeBtn.style.background = 'rgba(95,227,161,.14)';
  });
  closeBtn.addEventListener('pointerleave', () => {
    closeBtn.style.color = '#9fd8bd';
    closeBtn.style.borderColor = 'rgba(95,227,161,.3)';
    closeBtn.style.background = 'rgba(95,227,161,.06)';
  });

  const eyebrow = document.createElement('div');
  eyebrow.textContent = opts.title ?? '获得礼物';
  eyebrow.style.cssText =
    'margin-bottom:16px;color:#5fe3a1;font-size:14px;font-weight:600;letter-spacing:.2em;';

  // 道具放大灯箱：只有解锁该 BGM 的道具（或未设解锁道具的作品）才附带试听
  const zoomAudio =
    target.audio && (!target.audio.unlockProp || target.audio.unlockProp === itemId)
      ? target.audio
      : undefined;

  const visual = document.createElement('div');
  visual.setAttribute('role', 'button');
  visual.setAttribute('tabindex', '0');
  visual.setAttribute('aria-label', `${item.name}，点击放大查看`);
  visual.title = '点击放大查看';
  visual.style.cssText =
    'width:112px;height:112px;margin:0 auto 16px;display:flex;align-items:center;justify-content:center;cursor:zoom-in;' +
    'border-radius:22px;background:radial-gradient(circle at 35% 28%,rgba(255,217,138,.24),rgba(95,227,161,.08) 56%,rgba(5,10,8,.5));' +
    'border:1px solid rgba(255,217,138,.4);box-shadow:0 0 26px rgba(255,217,138,.12),inset 0 0 18px rgba(95,227,161,.08);overflow:hidden;';
  const openZoom = () =>
    openItemZoom({
      name: item.name,
      image: item.image,
      tag: item.tag,
      desc: opts.desc ?? item.desc,
      fallback: item.image ? undefined : 'question',
      audio: zoomAudio,
    });
  visual.addEventListener('click', openZoom);
  visual.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    openZoom();
  });
  if (item.image) {
    const img = document.createElement('img');
    img.src = item.image;
    img.alt = item.name;
    img.style.cssText = 'width:100%;height:100%;object-fit:contain;display:block;';
    img.addEventListener('error', () => {
      img.remove();
      const fallback = document.createElement('span');
      fallback.textContent = '?';
      fallback.style.cssText = 'font:46px/1 Georgia,serif;color:#ffd98a;text-shadow:0 0 18px rgba(255,217,138,.45);';
      visual.appendChild(fallback);
    });
    visual.appendChild(img);
  } else {
    const glyph = document.createElement('span');
    glyph.textContent = '?';
    glyph.style.cssText = 'font:46px/1 Georgia,serif;color:#ffd98a;text-shadow:0 0 18px rgba(255,217,138,.45);';
    visual.appendChild(glyph);
  }

  const tag = document.createElement('div');
  tag.textContent = item.tag ?? '';
  tag.style.cssText =
    'display:inline-block;margin-bottom:8px;padding:2px 10px;border-radius:999px;' +
    'border:1px solid rgba(255,217,138,.4);color:#ffd98a;font-size:10px;letter-spacing:.12em;';
  tag.style.display = item.tag ? 'inline-block' : 'none';

  const name = document.createElement('h3');
  name.textContent = item.name;
  name.style.cssText = 'margin:0 0 8px;font-size:19px;font-weight:600;letter-spacing:.04em;color:#f3fff8;';

  const descText = opts.desc ?? item.desc;
  const descMood = item.mood;
  const desc = document.createElement(descMood ? 'div' : 'p');
  desc.textContent = descText;
  if (descMood) {
    // 个性化说明：方框 + 每件道具专属的配色和动态效果（样式见 styles.css .gift-desc--*）
    desc.className = `gift-desc gift-desc--${descMood}`;
    desc.dataset.mood = descMood;
  } else {
    desc.style.cssText = 'margin:0 0 20px;color:#9fc4b1;font-size:12px;line-height:1.75;';
  }

  const okBtn = document.createElement('button');
  okBtn.type = 'button';
  okBtn.textContent = '收下礼物';
  okBtn.style.cssText =
    'width:100%;padding:10px 16px;border-radius:10px;border:1px solid rgba(95,227,161,.55);' +
    'background:rgba(95,227,161,.14);color:#dffbec;font:12px/1.2 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;' +
    'letter-spacing:.14em;cursor:pointer;transition:background .18s,border-color .18s;';
  okBtn.addEventListener('pointerenter', () => {
    okBtn.style.background = 'rgba(95,227,161,.24)';
    okBtn.style.borderColor = 'rgba(95,227,161,.85)';
  });
  okBtn.addEventListener('pointerleave', () => {
    okBtn.style.background = 'rgba(95,227,161,.14)';
    okBtn.style.borderColor = 'rgba(95,227,161,.55)';
  });

  const addedNote = record === 'added' ? document.createElement('p') : null;
  if (addedNote) {
    addedNote.textContent = '已收入「我的背包」';
    addedNote.style.cssText = 'color:#7fbfa3;font-size:11px;letter-spacing:.08em;';
  }

  const bgm = target.bgm;
  const unlockText =
    record === 'added' && bgm && bgm.unlockProp === itemId
      ? `解锁场景 BGM · ${bgm.trackName}`
      : undefined;
  let unlockNote: HTMLDivElement | null = null;
  if (unlockText) {
    unlockNote = document.createElement('div');
    unlockNote.dataset.role = 'bgm-unlock';
    unlockNote.style.cssText =
      'display:flex;flex-direction:column;gap:3px;margin:-8px 0 16px;padding:10px 13px;border-radius:12px;text-align:left;' +
      'border:1px solid rgba(255,217,138,.46);background:linear-gradient(160deg,rgba(255,217,138,.15),rgba(255,217,138,.04));' +
      'box-shadow:inset 0 0 18px rgba(255,217,138,.07);';
    const unlockMain = document.createElement('div');
    unlockMain.textContent = `♪ ${unlockText}`;
    unlockMain.style.cssText = 'color:#ffe6a8;font-size:12px;font-weight:600;letter-spacing:.06em;line-height:1.55;';
    const unlockTip = document.createElement('div');
    unlockTip.textContent = '请记得打开浏览器和设备扬声器哦！';
    unlockTip.style.cssText = 'color:#ffe6a8;font-size:12px;font-weight:600;letter-spacing:.05em;line-height:1.55;';
    const unlockSub = document.createElement('div');
    unlockSub.textContent = `进入「${target.title}」场景后自动循环播放，右上角音乐标志可暂停 / 继续`;
    unlockSub.style.cssText = 'color:#b9d8c8;font-size:10.5px;letter-spacing:.04em;line-height:1.6;';
    unlockNote.append(unlockMain, unlockTip, unlockSub);
    if (addedNote) addedNote.style.margin = '0 0 16px';
  } else if (addedNote) {
    addedNote.style.margin = '-12px 0 16px';
  }

  const zoomHint = document.createElement('div');
  zoomHint.textContent = '点击图片放大查看';
  zoomHint.style.cssText = 'margin:-10px 0 12px;color:#9ccdb6;font-size:12.5px;letter-spacing:.08em;';

  dialog.append(closeBtn, eyebrow, visual, zoomHint, tag, name, desc);
  if (unlockNote) dialog.appendChild(unlockNote);
  if (addedNote) dialog.appendChild(addedNote);
  dialog.appendChild(okBtn);
  overlay.appendChild(dialog);
  document.body.appendChild(overlay);

  let closed = false;
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    // 放大灯箱打开时 Esc 只关灯箱，不关闭奖励弹窗
    if (isItemZoomOpen()) return;
    // 捕获阶段拦下，避免详情页的 Esc 监听直接返回画廊
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
  };
  const close = () => {
    if (closed) return;
    closed = true;
    closeItemZoom();
    window.removeEventListener('keydown', onKey, true);
    overlay.remove();
    if (activeHandle === handle) activeHandle = null;
    opts.onClose?.();
  };
  const handle: GiftRewardHandle = {
    get open() {
      return !closed;
    },
    close,
    dispose: close,
  };
  activeHandle = handle;

  closeBtn.addEventListener('click', close);
  okBtn.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  window.addEventListener('keydown', onKey, true);

  if (!reduced) {
    overlay.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
    dialog.animate(
      [
        { opacity: 0, transform: 'translateY(10px) scale(.92)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' },
      ],
      { duration: 280, easing: 'cubic-bezier(.2,.9,.25,1)' },
    );
  }

  return handle;
}
