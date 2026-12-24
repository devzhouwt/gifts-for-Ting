/**
 * 场景操作引导（测试版组件）。
 *
 * - 带引导的场景（meta.guidePrompt）：未通关保护礼盒小游戏前默认开启引导、不弹询问；
 *   通关保护礼盒小游戏后，每次进入前先在当前页面（画廊）上弹窗让玩家自由选择是否开启：
 *   选择「开启引导 / 暂不开启」（Esc 视为暂不开启）之后才真正进入场景；
 *   选择之前不会创建场景，期间路由变化会撤销弹窗。
 * - 场景实例创建时用 takeGuideEntryChoice() 取走刚才的选择，决定是否启用引导。
 * - 开启后，场景在特定时机调用 show(key, content)，在左上角（详情页顶栏下方）展示引导卡片。
 * - 同一时刻只展示一条；条件结束时由场景调用 hide() 收起，用户也可点 × 手动关闭。
 * - 手动关闭后，同一 key 在当前条件持续期间不再弹出；切换到其它 key 或条件结束后会重新出现。
 * - 文案全部由调用方传入，方便后续替换。
 */

export interface GuideProgress {
  /** 数值说明文字，如「当前积雪值」 */
  label: string;
  /** 0~1 的进度值 */
  value: number;
}

export interface GuideContent {
  title: string;
  text: string;
  /** 可选的实时进度（百分比 + 进度条），同一时机内可随场景状态逐帧刷新 */
  progress?: GuideProgress;
}

export interface EntryPromptHandle {
  cancel(): void;
}

/** 进入场景前弹窗里做出的选择，等场景实例创建时取走 */
let queuedEntryChoice: boolean | null = null;

/** 不弹询问直接指定本次入场后的引导状态（未通关保护礼盒小游戏时默认开启） */
export function setGuideEntryChoice(enabled: boolean): void {
  queuedEntryChoice = enabled;
}

/**
 * 进入场景前先弹窗询问是否开启引导（盖在当前页面之上，不进入场景）。
 * 用户选完后暂存选择并调用 onChosen，由调用方在回调里真正进入场景；
 * 选「暂不开启」或按 Esc 视为关闭引导。
 */
export function askGuideBeforeScene(onChosen: () => void): EntryPromptHandle {
  queuedEntryChoice = null;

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
  overlay.dataset.role = 'guide-prompt';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '操作引导');

  const card = document.createElement('div');
  card.className = 'guide-prompt__card';

  const eyebrow = document.createElement('p');
  eyebrow.className = 'guide-prompt__eyebrow';
  eyebrow.textContent = '操作引导';

  const title = document.createElement('h3');
  title.className = 'guide-prompt__title';
  title.textContent = '是否开启操作引导？';

  const desc = document.createElement('p');
  desc.className = 'guide-prompt__desc';
  desc.textContent = '开启后会在关键时机，于画面左上角提示接下来的操作方法；过程中也可以随时关闭。';

  const actions = document.createElement('div');
  actions.className = 'guide-prompt__actions';

  const yes = document.createElement('button');
  yes.type = 'button';
  yes.className = 'guide-prompt__btn guide-prompt__btn--primary';
  yes.dataset.role = 'guide-yes';
  yes.textContent = '开启引导';

  const no = document.createElement('button');
  no.type = 'button';
  no.className = 'guide-prompt__btn';
  no.dataset.role = 'guide-no';
  no.textContent = '暂不开启';

  actions.append(yes, no);
  card.append(eyebrow, title, desc, actions);
  overlay.appendChild(card);

  // 拦住指针与滚轮，避免拖动/滚动到背后的画廊页面
  const stop = (e: Event) => e.stopPropagation();
  for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    overlay.addEventListener(ev, stop);
  }
  overlay.addEventListener('wheel', (e) => e.preventDefault(), { passive: false });

  const finish = (enabled: boolean) => {
    if (closed) return;
    cleanup();
    queuedEntryChoice = enabled;
    onChosen();
  };
  yes.addEventListener('click', () => finish(true));
  no.addEventListener('click', () => finish(false));

  // 捕获阶段拦住 Esc，避免触发其它返回逻辑；Esc 视为暂不开启并继续进入场景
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

/** 场景实例创建时取走进入前的引导选择；没有选择记录时返回 null */
export function takeGuideEntryChoice(): boolean | null {
  const choice = queuedEntryChoice;
  queuedEntryChoice = null;
  return choice;
}

/** 切换引导时旧卡片滑出屏幕动画的时长（毫秒）；等旧卡片滑走后新卡片再从左侧滑入 */
const GUIDE_SWAP_MS = 250;

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export class SceneGuide {
  private enabled: boolean;
  private activeKey: string | null = null;
  private dismissedKey: string | null = null;
  private card: HTMLElement | null = null;
  private titleEl: HTMLElement | null = null;
  private textEl: HTMLElement | null = null;
  private progressEl: HTMLElement | null = null;
  private progressLabelEl: HTMLElement | null = null;
  private progressPctEl: HTMLElement | null = null;
  private progressFillEl: HTMLElement | null = null;
  private progressSig = '';
  /** 切换到新 key 时等待旧卡片退场结束的过渡状态 */
  private pendingTimer: number | null = null;
  private pendingKey: string | null = null;
  private pendingContent: GuideContent | null = null;

  constructor(enabled = false) {
    this.enabled = enabled;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * 条件命中时展示（或更新）引导卡片：
   * 同一 key 保持卡片仅刷新实时进度；切换到新 key 时先让旧卡片退场消失，再弹出新卡片，
   * 让用户能明确感知出现了新的提示，而不是文案悄悄变化。
   */
  show(key: string, content: GuideContent): void {
    if (!this.enabled) return;
    if (this.dismissedKey === key) return;

    if (this.activeKey === key) {
      if (this.pendingKey === key) {
        // 正处于切换过渡：记录最新内容，等新卡片弹出时使用
        this.pendingContent = content;
      } else if (this.card) {
        this.setProgress(content.progress);
      } else {
        // 卡片已被清掉但 key 未变：直接补建
        this.buildCard();
        this.fillContent(key, content);
        this.setProgress(content.progress);
      }
      return;
    }

    // 切换到新的引导
    this.dismissedKey = null;
    this.activeKey = key;
    this.pendingKey = key;
    this.pendingContent = content;

    if (!this.card) {
      // 之前没有卡片：直接弹出（入场动画）
      this.cancelSwap();
      this.buildCard();
      this.fillContent(key, content);
      this.setProgress(content.progress);
      return;
    }
    // 已有卡片：先播放退场动画，消失后再弹出新卡片
    this.startSwap();
  }

  /** 当前时机结束（或没有引导可显示）：收起卡片并清除手动关闭记录，供下次时机重新提示 */
  hide(): void {
    this.hideCard();
    this.dismissedKey = null;
  }

  /** 场景销毁：移除卡片 */
  destroy(): void {
    this.hideCard();
    this.enabled = false;
    this.dismissedKey = null;
  }

  private buildCard(): void {
    const card = document.createElement('aside');
    card.className = 'guide-card';
    card.dataset.role = 'guide-card';
    card.setAttribute('aria-live', 'polite');
    card.setAttribute('aria-label', '操作引导');

    const head = document.createElement('div');
    head.className = 'guide-card__head';

    const dot = document.createElement('span');
    dot.className = 'guide-card__dot';
    dot.setAttribute('aria-hidden', 'true');

    const eyebrow = document.createElement('span');
    eyebrow.className = 'guide-card__eyebrow';
    eyebrow.textContent = '操作引导';

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'guide-card__close';
    close.dataset.role = 'guide-close';
    close.setAttribute('aria-label', '关闭这条引导');
    close.textContent = '×';
    close.addEventListener('click', () => {
      // 正在退场替换的旧卡片不再响应关闭，避免误把新引导也关掉
      if (card.classList.contains('is-leaving')) return;
      if (this.activeKey) this.dismissedKey = this.activeKey;
      this.hideCard();
    });

    head.append(dot, eyebrow, close);

    const title = document.createElement('p');
    title.className = 'guide-card__title';

    const text = document.createElement('p');
    text.className = 'guide-card__text';

    // 实时进度（可选）：标题 + 百分比 + 进度条，用于同步展示积雪等数值
    const progress = document.createElement('div');
    progress.className = 'guide-card__progress';
    progress.dataset.role = 'guide-progress';
    progress.hidden = true;

    const progressHead = document.createElement('div');
    progressHead.className = 'guide-card__progress-head';

    const progressLabel = document.createElement('span');
    progressLabel.className = 'guide-card__progress-label';

    const progressPct = document.createElement('span');
    progressPct.className = 'guide-card__progress-pct';

    progressHead.append(progressLabel, progressPct);

    const bar = document.createElement('div');
    bar.className = 'guide-card__bar';
    const barFill = document.createElement('i');
    barFill.className = 'guide-card__bar-fill';
    bar.appendChild(barFill);

    progress.append(progressHead, bar);

    card.append(head, title, text, progress);
    document.body.appendChild(card);
    this.card = card;
    this.titleEl = title;
    this.textEl = text;
    this.progressEl = progress;
    this.progressLabelEl = progressLabel;
    this.progressPctEl = progressPct;
    this.progressFillEl = barFill;
    this.progressSig = '';
  }

  /** 把引导 key 与文案写入当前卡片 */
  private fillContent(key: string, content: GuideContent): void {
    const card = this.card;
    if (!card || !this.titleEl || !this.textEl) return;
    card.dataset.guideKey = key;
    this.titleEl.textContent = content.title;
    this.textEl.textContent = content.text;
  }

  /** 旧卡片播放退场动画，结束后替换为 pendingKey 对应的新卡片 */
  private startSwap(): void {
    if (this.pendingTimer !== null) return;
    if (this.card) this.card.classList.add('is-leaving');
    const delay = prefersReducedMotion() ? 0 : GUIDE_SWAP_MS;
    this.pendingTimer = window.setTimeout(() => {
      this.pendingTimer = null;
      const key = this.pendingKey;
      const content = this.pendingContent;
      this.pendingKey = null;
      this.pendingContent = null;
      if (!key || !content || !this.enabled || this.activeKey !== key) {
        this.removeCard();
        this.activeKey = null;
        return;
      }
      this.removeCard();
      this.buildCard();
      this.fillContent(key, content);
      this.setProgress(content.progress);
    }, delay);
  }

  private cancelSwap(): void {
    if (this.pendingTimer !== null) {
      window.clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    this.pendingKey = null;
    this.pendingContent = null;
  }

  /** 刷新实时进度；只在文字或整数百分比变化时写 DOM */
  private setProgress(progress?: GuideProgress): void {
    const el = this.progressEl;
    if (!el || !this.progressLabelEl || !this.progressPctEl || !this.progressFillEl) return;
    if (!progress) {
      if (!el.hidden) el.hidden = true;
      this.progressSig = '';
      return;
    }
    const pct = Math.round(Math.min(1, Math.max(0, progress.value)) * 100);
    const sig = `${progress.label}|${pct}`;
    if (sig === this.progressSig) return;
    this.progressSig = sig;
    el.hidden = false;
    this.progressLabelEl.textContent = progress.label;
    this.progressPctEl.textContent = `${pct}%`;
    this.progressFillEl.style.width = `${pct}%`;
  }

  private removeCard(): void {
    this.card?.remove();
    this.card = null;
    this.titleEl = null;
    this.textEl = null;
    this.progressEl = null;
    this.progressLabelEl = null;
    this.progressPctEl = null;
    this.progressFillEl = null;
    this.progressSig = '';
  }

  private hideCard(): void {
    this.cancelSwap();
    this.removeCard();
    this.activeKey = null;
  }
}
