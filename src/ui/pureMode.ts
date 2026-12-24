/**
 * 纯享模式：集齐圣诞树 13 全部道具后再次进入时可选择跳过所有剧情与互动环节，
 * 直接进入最终的圣诞树画面（满雪亮树、装饰礼盒遍布、可自由旋转欣赏）。
 *
 * - 进入场景前（在是否开启操作引导的询问之前）弹窗询问是否进入纯享模式；
 * - 选择「进入纯享模式」时把入场标记存给 tree13 实例（构造时由 takePureModeEntry 取走），
 *   不再询问是否开启操作引导；
 * - 选择「正常体验」（或按 Esc）则按原流程继续（可能再弹引导询问）。
 * - 开发直达：URL 带 ?pure=1（如 #/s/tree13?pure=1）时跳过询问与集齐判定，直接以纯享模式进入；
 *   纯享模式下 tree13 的调参面板才会出现（含进入保护礼盒 / 圣诞高尔夫 / 返回纯享场景三个按钮）。
 */

import { BACKPACK_WORKS, hasGift } from './backpack';

/** 可开启纯享模式的作品 */
export const PURE_MODE_WORK = 'tree13';

/** 进入场景前做出的纯享模式选择，等场景实例创建时取走 */
let queuedEntry = false;

/** 指定下一次创建详情场景时是否以纯享模式进入 */
export function setPureModeEntry(enabled: boolean): void {
  queuedEntry = enabled;
}

/** 场景实例创建时取走纯享模式入场标记（取走即清空） */
export function takePureModeEntry(): boolean {
  const v = queuedEntry;
  queuedEntry = false;
  return v;
}

/** 该作品目录里的全部道具是否都已获得（本机背包判定） */
export function workAllPropsObtained(workId: string): boolean {
  const work = BACKPACK_WORKS.find((w) => w.id === workId);
  if (!work || work.props.length === 0) return false;
  return work.props.every((p) => hasGift(work.id, p.id));
}

export interface PurePromptHandle {
  cancel(): void;
}

/**
 * 进入场景前弹窗询问是否进入纯享模式：选「进入纯享模式」传 true，选「正常体验」或按 Esc 传 false。
 * 选完自动移除弹窗并调用 onChosen，由调用方决定后续（进入场景 / 继续引导询问）。
 */
export function askPureModeBeforeScene(onChosen: (pure: boolean) => void): PurePromptHandle {
  let closed = false;
  let promptEl: HTMLElement | null = null;
  let keyHandler: ((e: KeyboardEvent) => void) | null = null;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (keyHandler) {
      window.removeEventListener('keydown', keyHandler, true);
      keyHandler = null;
    }
    if (promptEl) {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && promptEl.contains(focused)) focused.blur();
      promptEl.remove();
      promptEl = null;
    }
  };

  const overlay = document.createElement('div');
  overlay.className = 'guide-prompt';
  overlay.dataset.role = 'pure-prompt';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '纯享模式');

  const card = document.createElement('div');
  card.className = 'guide-prompt__card';

  const eyebrow = document.createElement('p');
  eyebrow.className = 'guide-prompt__eyebrow';
  eyebrow.textContent = '纯享模式';

  const title = document.createElement('h3');
  title.className = 'guide-prompt__title';
  title.textContent = '已集齐全部道具，是否进入纯享模式？';

  const desc = document.createElement('p');
  desc.className = 'guide-prompt__desc';
  desc.textContent =
    '纯享模式会跳过所有剧情与互动环节，直接进入最终的圣诞树画面，可自由旋转欣赏；选择「正常体验」则照常从头游玩。';

  const actions = document.createElement('div');
  actions.className = 'guide-prompt__actions';

  const yes = document.createElement('button');
  yes.type = 'button';
  yes.className = 'guide-prompt__btn guide-prompt__btn--primary';
  yes.dataset.role = 'pure-yes';
  yes.textContent = '进入纯享模式';

  const no = document.createElement('button');
  no.type = 'button';
  no.className = 'guide-prompt__btn';
  no.dataset.role = 'pure-no';
  no.textContent = '正常体验';

  actions.append(yes, no);
  card.append(eyebrow, title, desc, actions);
  overlay.appendChild(card);

  // 拦住指针与滚轮，避免拖动/滚动到背后的画廊页面
  const stop = (e: Event) => e.stopPropagation();
  for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    overlay.addEventListener(ev, stop);
  }
  overlay.addEventListener('wheel', (e) => e.preventDefault(), { passive: false });

  const finish = (pure: boolean) => {
    if (closed) return;
    cleanup();
    onChosen(pure);
  };
  yes.addEventListener('click', () => finish(true));
  no.addEventListener('click', () => finish(false));

  // 捕获阶段拦住 Esc：Esc 视为「正常体验」，继续后续流程
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    finish(false);
  };
  keyHandler = onKey;
  window.addEventListener('keydown', onKey, true);

  document.body.appendChild(overlay);
  promptEl = overlay;
  yes.focus();

  return { cancel: cleanup };
}
