/**
 * 圣诞老人停稳后的对话气泡：三句台词逐句点击推进，第三句给三个主题选项。
 * 气泡为 DOM 浮层，由场景每帧把圣诞老人的屏幕坐标喂给 setAnchor 跟随定位；
 * 全屏透明挡板拦截指针事件，对话期间不带动树旋转/视差。
 */

export type SantaDialogChoice = 'purple' | 'pink' | 'keep';

export interface SantaDialogOptions {
  onChoose?: (choice: SantaDialogChoice) => void;
  /** 尾巴在气泡内的横向位置（0~1，默认 0.5 居中）：调小则气泡整体偏到锚点右侧 */
  tailFrac?: number;
}

export interface SantaDialogHandle {
  readonly open: boolean;
  readonly step: number;
  setAnchor: (x: number, y: number) => void;
  /** 接管台词；传 onClick 时整气泡可点并显示「点击继续 ▸」提示（等待确认下一步） */
  setLine: (text: string, onClick?: () => void) => void;
  close: () => void;
  dispose: () => void;
}

export interface SantaFarewellHandle {
  readonly open: boolean;
  /** 更新气泡屏幕锚点与不透明度（0~1，<=0 视为隐藏）；由场景逐帧驱动 */
  update: (x: number, y: number, alpha: number) => void;
  close: () => void;
}

/** 非阻塞告别气泡：与对话同样的外观，但不带挡板、不需点击、不拦截指针，锚点与显隐由场景逐帧驱动 */
export function showSantaFarewell(text: string): SantaFarewellHandle {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const bubble = document.createElement('div');
  bubble.setAttribute('role', 'status');
  bubble.setAttribute('aria-live', 'polite');
  bubble.style.cssText =
    'position:fixed;left:0;top:0;z-index:80;width:432px;max-width:calc(100vw - 24px);box-sizing:border-box;' +
    'padding:16px 24px 16px;border-radius:20px;text-align:left;pointer-events:none;opacity:0;visibility:hidden;' +
    'background:linear-gradient(165deg,rgba(12,26,20,.97),rgba(5,11,8,.98));' +
    'border:1px solid rgba(255,217,138,.42);color:#e6f5ec;' +
    'box-shadow:0 18px 48px rgba(0,0,0,.58),inset 0 0 0 1px rgba(95,227,161,.05);' +
    'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;user-select:none;-webkit-user-select:none;';

  const tail = document.createElement('div');
  tail.style.cssText =
    'position:absolute;bottom:-10px;width:18px;height:18px;background:#060c09;' +
    'border-right:1px solid rgba(255,217,138,.42);border-bottom:1px solid rgba(255,217,138,.42);' +
    'transform:rotate(45deg);';

  const eyebrow = document.createElement('div');
  eyebrow.textContent = '圣诞老人';
  eyebrow.style.cssText = 'margin-bottom:6px;color:#ffd98a;font-size:14px;letter-spacing:.18em;';

  const textEl = document.createElement('div');
  textEl.textContent = text;
  textEl.style.cssText = 'font-size:20px;line-height:1.55;color:#e9f8f0;';

  bubble.append(tail, eyebrow, textEl);
  document.body.appendChild(bubble);

  let closed = false;
  let shown = false;
  let anchorX = 0;
  let anchorY = 0;
  const place = () => {
    const bw = bubble.offsetWidth || 432;
    const bh = bubble.offsetHeight || 104;
    const maxLeft = Math.max(12, window.innerWidth - bw - 12);
    const maxTop = Math.max(12, window.innerHeight - bh - 12);
    const left = Math.min(Math.max(anchorX - bw * 0.5, 12), maxLeft);
    const top = Math.min(Math.max(anchorY - bh - 18, 12), maxTop);
    bubble.style.left = left + 'px';
    bubble.style.top = top + 'px';
    tail.style.left = Math.min(Math.max(anchorX - left - 9, 22), bw - 40) + 'px';
  };
  const handle: SantaFarewellHandle = {
    get open() {
      return !closed;
    },
    update(x, y, alpha) {
      if (closed) return;
      const a = Math.min(1, Math.max(0, alpha));
      if (a <= 0.001) {
        bubble.style.visibility = 'hidden';
        return;
      }
      if (!shown) {
        shown = true;
        if (!reduced) {
          bubble.animate(
            [
              { transform: 'translateY(10px) scale(.94)' },
              { transform: 'translateY(0) scale(1)' },
            ],
            { duration: 240, easing: 'cubic-bezier(.2,.9,.25,1)' },
          );
        }
      }
      anchorX = x;
      anchorY = y;
      bubble.style.opacity = String(a);
      bubble.style.visibility = 'visible';
      place();
    },
    close() {
      if (closed) return;
      closed = true;
      bubble.remove();
    },
  };
  return handle;
}

const LINES = [
  '哎呀呀！今天可忙坏我了！感谢你帮我清理圣诞树上的积雪。',
  '这颗圣诞树可是我花费很多心血制作的，但是总感觉·······',
  '你觉不觉得这棵树颜色有点太平淡了，我们来点花样如何？',
];

const CHOICES: Array<{ id: SantaDialogChoice; label: string; dot: string }> = [
  { id: 'purple', label: '将圣诞树颜色变成紫色', dot: '#b078ff' },
  { id: 'pink', label: '将雪花变成粉色', dot: '#ff8fc4' },
  { id: 'keep', label: '我觉得现在这样就挺好的', dot: '#8fb8a4' },
];

let activeHandle: SantaDialogHandle | null = null;

export function showSantaDialog(opts: SantaDialogOptions = {}): SantaDialogHandle {
  activeHandle?.close();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const blocker = document.createElement('div');
  blocker.style.cssText = 'position:fixed;inset:0;z-index:78;background:transparent;';
  blocker.addEventListener('pointerdown', (e) => e.stopPropagation());
  blocker.addEventListener('pointermove', (e) => e.stopPropagation());
  blocker.addEventListener('pointerup', (e) => e.stopPropagation());
  blocker.addEventListener('pointercancel', (e) => e.stopPropagation());

  const bubble = document.createElement('div');
  bubble.setAttribute('role', 'dialog');
  bubble.setAttribute('aria-live', 'polite');
  bubble.style.cssText =
    'position:fixed;left:0;top:0;z-index:80;width:326px;max-width:calc(100vw - 24px);box-sizing:border-box;' +
    'padding:12px 16px 12px;border-radius:16px;text-align:left;' +
    'background:linear-gradient(165deg,rgba(12,26,20,.97),rgba(5,11,8,.98));' +
    'border:1px solid rgba(255,217,138,.42);color:#e6f5ec;' +
    'box-shadow:0 18px 48px rgba(0,0,0,.58),inset 0 0 0 1px rgba(95,227,161,.05);' +
    'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;user-select:none;-webkit-user-select:none;';
  bubble.addEventListener('pointerdown', (e) => e.stopPropagation());
  bubble.addEventListener('pointermove', (e) => e.stopPropagation());
  bubble.addEventListener('pointerup', (e) => e.stopPropagation());
  bubble.addEventListener('pointercancel', (e) => e.stopPropagation());

  const tail = document.createElement('div');
  tail.style.cssText =
    'position:absolute;bottom:-8px;width:14px;height:14px;background:#060c09;' +
    'border-right:1px solid rgba(255,217,138,.42);border-bottom:1px solid rgba(255,217,138,.42);' +
    'transform:rotate(45deg);';

  const eyebrow = document.createElement('div');
  eyebrow.textContent = '圣诞老人';
  eyebrow.style.cssText = 'margin-bottom:5px;color:#ffd98a;font-size:11.5px;letter-spacing:.18em;';

  const textEl = document.createElement('div');
  textEl.style.cssText = 'font-size:14.5px;line-height:1.7;color:#e9f8f0;min-height:50px;';

  const actions = document.createElement('div');
  actions.style.cssText = 'margin-top:6px;';

  bubble.append(tail, eyebrow, textEl, actions);

  let closed = false;
  let step = 0;
  let lineClick: (() => void) | null = null;
  let anchorX = window.innerWidth * 0.65;
  let anchorY = window.innerHeight * 0.45;
  let bw = 326;
  let bh = 120;

  const measure = () => {
    bw = bubble.offsetWidth || 326;
    bh = bubble.offsetHeight || 120;
  };
  const tailFrac = Math.min(0.9, Math.max(0.02, opts.tailFrac ?? 0.5));
  const place = () => {
    const maxLeft = Math.max(12, window.innerWidth - bw - 12);
    const maxTop = Math.max(12, window.innerHeight - bh - 12);
    const left = Math.min(Math.max(anchorX - bw * tailFrac, 12), maxLeft);
    const top = Math.min(Math.max(anchorY - bh - 16, 12), maxTop);
    bubble.style.left = left + 'px';
    bubble.style.top = top + 'px';
    tail.style.left = Math.min(Math.max(anchorX - left - 7, 18), bw - 32) + 'px';
  };

  const renderStep = () => {
    textEl.textContent = LINES[step];
    actions.replaceChildren();
    bubble.style.cursor = step < 2 ? 'pointer' : 'default';
    if (step < 2) {
      const hint = document.createElement('div');
      hint.textContent = '点击继续 ▸';
      hint.style.cssText = 'text-align:right;color:#9fd8bd;font-size:11.5px;letter-spacing:.08em;';
      actions.appendChild(hint);
    } else {
      for (const ch of CHOICES) {
        const btn = document.createElement('button');
        btn.type = 'button';
        const dot = document.createElement('span');
        dot.style.cssText =
          `display:inline-block;width:8px;height:8px;margin-right:8px;border-radius:50%;background:${ch.dot};vertical-align:1px;`;
        const label = document.createElement('span');
        label.textContent = ch.label;
        btn.append(dot, label);
        btn.style.cssText =
          'display:block;width:100%;margin-top:6px;padding:8px 10px;box-sizing:border-box;text-align:left;' +
          'border-radius:9px;border:1px solid rgba(95,227,161,.32);background:rgba(95,227,161,.08);' +
          'color:#dffbec;font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;' +
          'letter-spacing:.02em;cursor:pointer;transition:background .16s,border-color .16s,color .16s;';
        btn.addEventListener('pointerenter', () => {
          btn.style.background = 'rgba(95,227,161,.18)';
          btn.style.borderColor = 'rgba(95,227,161,.68)';
          btn.style.color = '#ffffff';
        });
        btn.addEventListener('pointerleave', () => {
          btn.style.background = 'rgba(95,227,161,.08)';
          btn.style.borderColor = 'rgba(95,227,161,.32)';
          btn.style.color = '#dffbec';
        });
        btn.addEventListener('click', () => {
          if (closed) return;
          opts.onChoose?.(ch.id);
        });
        actions.appendChild(btn);
      }
    }
    measure();
    place();
  };

  bubble.addEventListener('click', () => {
    if (closed) return;
    if (lineClick) {
      lineClick();
      return;
    }
    if (step >= 2) return;
    step++;
    renderStep();
    if (!reduced) {
      textEl.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
    }
    place();
  });

  const close = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener('resize', place);
    bubble.remove();
    blocker.remove();
    if (activeHandle === handle) activeHandle = null;
  };
  // 选择后由场景接管气泡：保留挡板继续禁止旋转/点击，仅自动切换台词
  const setLine = (text: string, onClick?: () => void) => {
    if (closed) return;
    const changed = textEl.textContent !== text;
    lineClick = onClick ?? null;
    if (changed) {
      textEl.textContent = text;
      if (!reduced) {
        textEl.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
      }
    }
    actions.replaceChildren();
    bubble.style.cursor = lineClick ? 'pointer' : 'default';
    if (lineClick) {
      const hint = document.createElement('div');
      hint.textContent = '点击继续 ▸';
      hint.style.cssText = 'text-align:right;color:#9fd8bd;font-size:11.5px;letter-spacing:.08em;';
      actions.appendChild(hint);
    }
    measure();
    place();
  };
  const handle: SantaDialogHandle = {
    get open() {
      return !closed;
    },
    get step() {
      return step;
    },
    setAnchor(x: number, y: number) {
      if (closed) return;
      anchorX = x;
      anchorY = y;
      place();
    },
    setLine,
    close,
    dispose: close,
  };
  activeHandle = handle;

  document.body.appendChild(blocker);
  document.body.appendChild(bubble);
  renderStep();
  window.addEventListener('resize', place);

  if (!reduced) {
    bubble.animate(
      [
        { opacity: 0, transform: 'translateY(10px) scale(.94)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' },
      ],
      { duration: 240, easing: 'cubic-bezier(.2,.9,.25,1)' },
    );
  }

  return handle;
}
