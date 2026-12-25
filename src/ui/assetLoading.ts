import type { AssetProgress } from '../core/sceneAssets';

export interface AssetLoadingUI {
  /** 进入失败态：显示错误文案与「重试」按钮，点击重试调用 onRetry */
  showError(onRetry: () => void): void;
  /** 从失败态回到加载态（开始重试时调用） */
  clearError(): void;
  /** 关闭并移除遮罩（幂等） */
  close(): void;
}

const MB = 1_000_000;

function fmtMb(bytes: number): string {
  return (bytes / MB).toFixed(1);
}

/**
 * 进入场景前的全屏加载态「正在赶来的路上…」：
 * 每帧根据 getProgress 刷新进度条、百分比与已下载/总 MB；
 * 加载中可点「返回画廊」或按 Esc 离开（由调用方把路由切回画廊，下载在后台继续）。
 */
export function openAssetLoading(getProgress: () => AssetProgress, onBack: () => void): AssetLoadingUI {
  const root = document.createElement('div');
  root.className = 'asset-loading';
  root.innerHTML = /* html */ `
    <div class="asset-loading__box" role="status" aria-live="polite">
      <p class="asset-loading__title">正在赶来的路上…</p>
      <p class="asset-loading__hint">首次进入需要先备好场景资源，之后会保存在本机</p>
      <div class="asset-loading__progress">
        <div class="asset-loading__head">
          <span class="asset-loading__pct">0%</span>
          <span class="asset-loading__mb">0.0 / 0.0 MB</span>
        </div>
        <div class="asset-loading__bar"><i class="asset-loading__fill"></i></div>
      </div>
      <p class="asset-loading__error" hidden>加载失败了，检查一下网络再试试</p>
      <div class="asset-loading__actions">
        <button type="button" class="asset-loading__retry" hidden>重试</button>
        <button type="button" class="asset-loading__back">返回画廊</button>
      </div>
    </div>
  `;
  document.body.appendChild(root);

  const box = root.querySelector('.asset-loading__box') as HTMLElement;
  const pctEl = root.querySelector('.asset-loading__pct') as HTMLElement;
  const mbEl = root.querySelector('.asset-loading__mb') as HTMLElement;
  const fillEl = root.querySelector('.asset-loading__fill') as HTMLElement;
  const progressEl = root.querySelector('.asset-loading__progress') as HTMLElement;
  const errorEl = root.querySelector('.asset-loading__error') as HTMLElement;
  const retryEl = root.querySelector('.asset-loading__retry') as HTMLButtonElement;
  const backEl = root.querySelector('.asset-loading__back') as HTMLButtonElement;

  let closed = false;
  let raf = 0;
  let retryFn: (() => void) | null = null;

  const tick = (): void => {
    if (closed) return;
    const p = getProgress();
    const ratio = p.total > 0 ? Math.min(1, p.loaded / p.total) : 0;
    fillEl.style.width = `${(ratio * 100).toFixed(1)}%`;
    pctEl.textContent = `${Math.floor(ratio * 100)}%`;
    mbEl.textContent = `${fmtMb(p.loaded)} / ${fmtMb(p.total)} MB`;
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    onBack();
  };
  addEventListener('keydown', onKey);
  backEl.addEventListener('click', () => onBack());
  retryEl.addEventListener('click', () => {
    const fn = retryFn;
    if (fn) fn();
  });

  return {
    showError(onRetry: () => void): void {
      retryFn = onRetry;
      box.classList.add('is-error');
      progressEl.hidden = true;
      errorEl.hidden = false;
      retryEl.hidden = false;
      retryEl.focus();
    },
    clearError(): void {
      retryFn = null;
      box.classList.remove('is-error');
      progressEl.hidden = false;
      errorEl.hidden = true;
      retryEl.hidden = true;
    },
    close(): void {
      if (closed) return;
      closed = true;
      cancelAnimationFrame(raf);
      removeEventListener('keydown', onKey);
      root.remove();
    },
  };
}
