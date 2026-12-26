/**
 * 纯享模式（纯欣赏）：集齐某作品全部道具后再次进入时，可跳过所有剧情与互动环节，
 * 直接进入最终画面自由欣赏。
 * 由宿主的通用入场流程根据作品 manifest.entryRules.purePrompt 自动触发；
 * 作品在构造详情实例时通过 SDK 的 takePureModeEntry() 取走进入标记。
 */

import { getCatalogWorks } from '../cartridge/catalog';
import { hasGift } from './backpack';

/** 该作品目录里的全部道具是否都已获得（本机背包判定） */
export function workAllPropsObtained(workId: string): boolean {
  const work = getCatalogWorks().find((w) => w.id === workId);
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
export function askPureModeBeforeScene(
  workTitle: string,
  onChosen: (pure: boolean) => void,
): PurePromptHandle {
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
  desc.textContent = `纯享模式会跳过所有剧情与互动环节，直接进入《${workTitle}》的最终画面，可自由旋转欣赏；选择「正常体验」则照常从头游玩。`;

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
