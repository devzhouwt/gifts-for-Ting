/**
 * 作品商店（#/store）：管理已安装的卡带、配置 Gitee 发行仓库、在线增量更新、exe 端本地 zip 装载。
 * 所有安装/更新/卸载都走 cartridge/registry，完成后画廊、背包、作品目录自动刷新。
 */
import type { RepoSettings, WorkSourceKind } from '../cartridge/types';
import { getStore } from '../cartridge/store';
import {
  checkRemoteUpdates,
  compareVersions,
  getBuiltinEntries,
  getWorkRuntimes,
  installRemoteEntry,
  installWorkFromZip,
  readInstalledIndex,
  restoreBuiltinWork,
  subscribeWorks,
  uninstallWork,
  type RemoteCheckItem,
} from '../cartridge/registry';
import { normalizeRepoSettings } from '../cartridge/remote';
import { goGallery } from './router';

const MB = 1_000_000;
const fmtMb = (n: number): string => `${(n / MB).toFixed(1)} MB`;

const SOURCE_LABEL: Record<WorkSourceKind, string> = {
  builtin: '内置卡带',
  remote: '在线更新',
  upload: '本地装载',
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function loadRepoSettings(): Promise<RepoSettings> {
  try {
    const s = await getStore().readSettings();
    return normalizeRepoSettings({
      owner: s['repo.owner'] ?? '',
      repo: s['repo.repo'] ?? '',
      branch: s['repo.branch'] ?? 'master',
      token: s['repo.token'] ?? '',
    });
  } catch {
    return normalizeRepoSettings({ owner: '', repo: '', branch: 'master', token: '' });
  }
}

async function saveRepoSettings(repo: RepoSettings): Promise<void> {
  const store = getStore();
  const s = await store.readSettings();
  s['repo.owner'] = repo.owner;
  s['repo.repo'] = repo.repo;
  s['repo.branch'] = repo.branch;
  s['repo.token'] = repo.token;
  await store.writeSettings(s);
}

let closeActive: (() => void) | null = null;

/** 关闭作品商店页面（如果正开着） */
export function closeStore(): void {
  closeActive?.();
}

/** 打开全屏「作品商店」页面；重复打开会先关掉旧页面 */
export function openStore(): void {
  closeActive?.();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const overlay = el('div', 'store-overlay');
  overlay.dataset.role = 'work-store';
  overlay.addEventListener('pointermove', (e) => e.stopPropagation());
  overlay.addEventListener('pointerdown', (e) => e.stopPropagation());
  overlay.addEventListener('wheel', (e) => e.stopPropagation());

  const page = el('div', 'store-page');
  page.setAttribute('role', 'dialog');
  page.setAttribute('aria-modal', 'true');
  page.setAttribute('aria-label', '作品商店');

  // 顶栏
  const bar = el('header', 'store-bar');
  const backBtn = el('button', 'bp-back', '← 返回');
  backBtn.type = 'button';
  backBtn.setAttribute('aria-label', '返回画廊');
  backBtn.addEventListener('click', () => goGallery());
  const barLead = el('div', 'bp-bar__lead');
  barLead.innerHTML = /* html */ `<p class="bp-eyebrow">CARTRIDGE STORE</p><h2>作品商店</h2>`;
  bar.append(backBtn, barLead);

  const body = el('div', 'store-body');
  const statusEl = el('p', 'store-status');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  const setStatus = (text: string, kind: 'info' | 'ok' | 'error' = 'info'): void => {
    statusEl.textContent = text;
    statusEl.dataset.kind = kind;
  };

  /* ---------- 已安装作品 ---------- */
  const installedSec = el('section', 'store-sec');
  installedSec.append(el('h3', 'store-sec__title', '已安装的作品'));
  const installedList = el('div', 'store-list');
  installedSec.append(installedList);

  const renderInstalled = async (): Promise<void> => {
    installedList.replaceChildren();
    const records = await readInstalledIndex();
    const runtimes = new Map(getWorkRuntimes().map((rt) => [rt.id, rt]));
    const builtin = new Map(getBuiltinEntries().map((e) => [e.id, e]));
    const ids = [...new Set([...Object.keys(records), ...runtimes.keys()])];
    // 内置顺序在前，其余按安装时间
    ids.sort((a, b) => {
      const ba = builtin.has(a) ? 0 : 1;
      const bb = builtin.has(b) ? 0 : 1;
      if (ba !== bb) return ba - bb;
      return (records[a]?.installedAt ?? 0) - (records[b]?.installedAt ?? 0) || a.localeCompare(b);
    });
    if (ids.length === 0) {
      installedList.append(el('p', 'store-empty', '还没有安装任何作品。'));
      return;
    }
    for (const id of ids) {
      const rec = records[id];
      const rt = runtimes.get(id);
      const bEntry = builtin.get(id);
      const card = el('article', 'store-card');
      card.dataset.work = id;

      const info = el('div', 'store-card__info');
      const head = el('div', 'store-card__head');
      const title = rt?.manifest.title ?? id;
      head.append(el('strong', 'store-card__title', title));
      if (rec) head.append(el('span', `store-tag store-tag--${rec.source}`, SOURCE_LABEL[rec.source]));
      head.append(el('span', 'store-card__ver', `v${rec?.version ?? rt?.manifest.version ?? '?'}`));
      info.append(head);

      const sub = rt?.manifest.subtitle ?? '';
      if (sub) info.append(el('p', 'store-card__sub', sub));
      if (rt?.manifest.description) info.append(el('p', 'store-card__desc', rt.manifest.description));

      const metaBits: string[] = [];
      if (rt) metaBits.push(`${rt.manifest.props.length} 件道具`);
      if (rt) metaBits.push(`${rt.manifest.files.length} 个文件`);
      if (bEntry && rec && rec.source !== 'builtin') metaBits.push(`内置版本 v${bEntry.version}`);
      if (bEntry && rt && rec && rec.source !== 'builtin' && compareVersions(rec.version, bEntry.version) <= 0) {
        metaBits.push('版本不高于内置版本，可恢复内置版本');
      }
      if (metaBits.length) info.append(el('p', 'store-card__meta', metaBits.join(' · ')));
      if (rt?.error) {
        const err = el('p', 'store-card__err', `作品脚本加载失败：${rt.error}`);
        info.append(err);
      }
      card.append(info);

      const actions = el('div', 'store-card__actions');
      const busy = () => card.classList.contains('is-busy');
      if (rec && rec.source !== 'builtin') {
        const restoreBtn = el('button', 'store-btn', bEntry ? '恢复内置版本' : '更新/重装');
        restoreBtn.type = 'button';
        if (bEntry) {
          restoreBtn.addEventListener('click', () => {
            if (busy()) return;
            card.classList.add('is-busy');
            setStatus(`正在恢复《${title}》的内置版本…`);
            restoreBuiltinWork(id).then(
              () => setStatus(`《${title}》已恢复为内置版本 v${bEntry.version}`, 'ok'),
              (err) => setStatus(`恢复失败：${errText(err)}`, 'error'),
            ).finally(() => card.classList.remove('is-busy'));
          });
          actions.append(restoreBtn);
        }
        const removeBtn = el('button', 'store-btn store-btn--danger', bEntry ? '卸载并恢复内置' : '卸载');
        removeBtn.type = 'button';
        removeBtn.addEventListener('click', () => {
          if (busy()) return;
          card.classList.add('is-busy');
          setStatus(`正在卸载《${title}》…`);
          uninstallWork(id).then(
            () => setStatus(
              bEntry ? `《${title}》已卸载外部版本，并恢复内置版本 v${bEntry.version}` : `《${title}》已卸载（该作品的存档一并删除）`,
              'ok',
            ),
            (err) => setStatus(`卸载失败：${errText(err)}`, 'error'),
          ).finally(() => card.classList.remove('is-busy'));
        });
        actions.append(removeBtn);
      } else {
        const note = el('span', 'store-card__hint', bEntry ? `随应用自带 · 内置 v${bEntry.version}` : '内置作品');
        actions.append(note);
      }
      card.append(actions);
      installedList.append(card);
    }
  };

  /* ---------- Gitee 发行仓库与在线更新 ---------- */
  const remoteSec = el('section', 'store-sec');
  remoteSec.append(el('h3', 'store-sec__title', '在线获取新作品 · Gitee 发行仓库'));

  const form = el('div', 'store-form');
  const mkField = (label: string, placeholder: string, type = 'text') => {
    const wrap = el('label', 'store-field');
    wrap.append(el('span', 'store-field__label', label));
    const input = el('input', 'store-input');
    input.type = type;
    input.placeholder = placeholder;
    input.autocomplete = 'off';
    input.spellcheck = false;
    wrap.append(input);
    return { wrap, input };
  };
  const ownerField = mkField('仓库拥有者', '例如 devzhouwt');
  const repoField = mkField('仓库名', '例如 gifts-releases');
  const branchField = mkField('分支', 'master');
  const tokenField = mkField('私人令牌（可选）', '公开仓库可留空；私有仓库填写，仅保存在本机', 'password');
  form.append(ownerField.wrap, repoField.wrap, branchField.wrap, tokenField.wrap);

  const formActions = el('div', 'store-form__actions');
  const saveBtn = el('button', 'store-btn', '保存设置');
  saveBtn.type = 'button';
  const checkBtn = el('button', 'store-btn store-btn--primary', '检查更新 / 获取作品目录');
  checkBtn.type = 'button';
  formActions.append(saveBtn, checkBtn);
  form.append(formActions);

  const readForm = (): RepoSettings =>
    normalizeRepoSettings({
      owner: ownerField.input.value,
      repo: repoField.input.value,
      branch: branchField.input.value,
      token: tokenField.input.value,
    });

  saveBtn.addEventListener('click', () => {
    const repo = readForm();
    saveRepoSettings(repo).then(
      () => {
        ownerField.input.value = repo.owner;
        repoField.input.value = repo.repo;
        branchField.input.value = repo.branch;
        tokenField.input.value = repo.token;
        setStatus('发行仓库设置已保存在本机', 'ok');
      },
      (err) => setStatus(`保存设置失败：${errText(err)}`, 'error'),
    );
  });

  const remoteList = el('div', 'store-list');
  let remoteItems: RemoteCheckItem[] = [];
  let remoteBusy = false;

  const renderRemote = (): void => {
    remoteList.replaceChildren();
    if (remoteItems.length === 0) {
      remoteList.append(el('p', 'store-empty', '点击「检查更新 / 获取作品目录」拉取发行仓库里的作品列表。'));
      return;
    }
    for (const item of remoteItems) {
      const e = item.entry;
      const card = el('article', 'store-card');
      card.dataset.remote = e.id;
      const info = el('div', 'store-card__info');
      const head = el('div', 'store-card__head');
      head.append(el('strong', 'store-card__title', e.name ?? e.id));
      head.append(el('span', 'store-card__ver', `v${e.version}`));
      if (e.size) head.append(el('span', 'store-card__meta', fmtMb(e.size)));
      info.append(head);
      if (e.subtitle) info.append(el('p', 'store-card__sub', e.subtitle));
      if (e.description) info.append(el('p', 'store-card__desc', e.description));
      if (e.changelog) info.append(el('p', 'store-card__meta', `更新内容：${e.changelog}`));
      if (item.installedVersion) {
        info.append(el('p', 'store-card__meta', `本机已安装 v${item.installedVersion}`));
      }
      card.append(info);

      const actions = el('div', 'store-card__actions');
      if (item.updateAvailable) {
        const btn = el('button', 'store-btn store-btn--primary', item.installedVersion ? '增量更新' : '安装');
        btn.type = 'button';
        btn.addEventListener('click', () => {
          if (remoteBusy) return;
          const repo = readForm();
          void saveRepoSettings(repo);
          remoteBusy = true;
          btn.disabled = true;
          setStatus(`正在准备《${e.name ?? e.id}》v${e.version}…`);
          installRemoteEntry(e, repo, (msg) => setStatus(msg))
            .then((res) => {
              setStatus(
                `《${e.name ?? res.id}》已更新至 v${res.version}（新下载 ${res.downloaded} 个文件，复用本地 ${res.skipped} 个）`,
                'ok',
              );
              return refreshRemote(repo);
            })
            .catch((err) => setStatus(`安装失败：${errText(err)}`, 'error'))
            .finally(() => {
              remoteBusy = false;
              btn.disabled = false;
            });
        });
        actions.append(btn);
      } else {
        actions.append(el('span', 'store-card__hint', '已是最新版本'));
      }
      card.append(actions);
      remoteList.append(card);
    }
  };

  const refreshRemote = async (repo: RepoSettings): Promise<void> => {
    const res = await checkRemoteUpdates(repo);
    remoteItems = res.items;
    renderRemote();
  };

  checkBtn.addEventListener('click', () => {
    if (remoteBusy) return;
    const repo = readForm();
    void saveRepoSettings(repo);
    remoteBusy = true;
    checkBtn.disabled = true;
    setStatus('正在检查发行仓库…');
    refreshRemote(repo)
      .then(() => setStatus(`已获取作品目录（共 ${remoteItems.length} 部作品）`, 'ok'))
      .catch((err) => setStatus(`检查更新失败：${errText(err)}`, 'error'))
      .finally(() => {
        remoteBusy = false;
        checkBtn.disabled = false;
      });
  });
  remoteSec.append(form, remoteList);

  /* ---------- exe 端：本地 zip 装载 ---------- */
  const zipSec = el('section', 'store-sec');
  // 正式版仅在 exe（真实文件目录）里提供本地 zip 装载；开发模式下网页也显示，便于调试装载流程
  if (getStore().kind === 'native' || import.meta.env.DEV) {
    zipSec.append(el('h3', 'store-sec__title', '本地 zip 装载'));
    zipSec.append(
      el('p', 'store-card__desc', '把打包好的作品卡带 zip（含 manifest.json）装载进应用；同 id 作品仅支持用更高版本覆盖，装载后自动出现在主页与背包。'),
    );
    const zipRow = el('div', 'store-form__actions');
    const zipLabel = el('label', 'store-btn store-btn--primary store-file');
    zipLabel.textContent = '选择 zip 文件装载';
    const zipInput = el('input');
    zipInput.type = 'file';
    zipInput.accept = '.zip,application/zip';
    zipInput.hidden = true;
    zipLabel.append(zipInput);
    zipRow.append(zipLabel);
    zipSec.append(zipRow);
    zipInput.addEventListener('change', () => {
      const file = zipInput.files?.[0];
      zipInput.value = '';
      if (!file) return;
      setStatus(`正在读取 ${file.name}…`);
      file
        .arrayBuffer()
        .then((buf) => installWorkFromZip(new Uint8Array(buf)))
        .then((res) => setStatus(`已装载作品「${res.id}」v${res.version}`, 'ok'))
        .catch((err) => setStatus(`装载失败：${errText(err)}`, 'error'));
    });
  }

  const foot = el('p', 'bp-foot', '卡带与存档都只保存在本机 · 卸载作品会同时删除它自己的存档，不影响其他作品');
  body.append(installedSec, remoteSec, zipSec, statusEl, foot);
  page.append(bar, body);
  overlay.appendChild(page);
  document.body.appendChild(overlay);

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    goGallery();
  };
  let closed = false;
  const unsub = subscribeWorks(() => {
    if (!closed) void renderInstalled();
  });
  const close = () => {
    if (closed) return;
    closed = true;
    unsub();
    window.removeEventListener('keydown', onKey, true);
    overlay.remove();
    if (closeActive === close) closeActive = null;
  };
  closeActive = close;
  window.addEventListener('keydown', onKey, true);

  // 初始渲染
  void renderInstalled();
  renderRemote();
  void loadRepoSettings().then((repo) => {
    if (closed) return;
    ownerField.input.value = repo.owner;
    repoField.input.value = repo.repo;
    branchField.input.value = repo.branch;
    tokenField.input.value = repo.token;
    if (repo.owner && repo.repo) {
      setStatus('已读取保存的发行仓库设置，点击「检查更新 / 获取作品目录」拉取最新列表');
    }
  });

  if (!reduced) {
    overlay.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
    page.animate(
      [
        { opacity: 0, transform: 'translateY(10px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 260, easing: 'cubic-bezier(.2,.9,.25,1)' },
    );
  }
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
