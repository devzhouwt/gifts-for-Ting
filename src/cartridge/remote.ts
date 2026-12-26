/**
 * Gitee 发行仓库客户端（只读）：
 * 发行仓库是一个独立仓库，根目录放 index.json（作品目录）与 works/<id>/...（卡带文件）。
 * 有令牌（私人令牌，可访问私有仓库）时走 Gitee OpenAPI contents 接口；
 * 没有令牌（公开仓库）时优先走 raw 直链，失败再回退 API。
 * 所有请求失败都转换成带中文说明的 Error，由作品商店 UI 展示。
 */
import type { CatalogIndex, RepoSettings } from './types';

const GITEE_API = 'https://gitee.com/api/v5/repos';
const GITEE_WEB = 'https://gitee.com';

export function normalizeRepoSettings(repo: RepoSettings): RepoSettings {
  return {
    owner: (repo.owner ?? '').trim(),
    repo: (repo.repo ?? '').trim(),
    branch: (repo.branch ?? '').trim() || 'master',
    token: (repo.token ?? '').trim(),
  };
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function encodePath(path: string): string {
  return path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

/** 读取发行仓库里的一个文件（相对仓库根目录的 path） */
export async function fetchGiteeFile(repoInput: RepoSettings, path: string): Promise<Uint8Array> {
  const repo = normalizeRepoSettings(repoInput);
  if (!repo.owner || !repo.repo) {
    throw new Error('尚未配置 Gitee 发行仓库（请先在下方「发行仓库设置」里填写仓库信息）');
  }
  const cleanPath = path.replace(/^\/+/, '');
  const owner = encodeURIComponent(repo.owner);
  const name = encodeURIComponent(repo.repo);
  const rawUrl = `${GITEE_WEB}/${owner}/${name}/raw/${encodePath(repo.branch)}/${encodePath(cleanPath)}`;
  const apiUrl =
    `${GITEE_API}/${owner}/${name}/contents/${encodePath(cleanPath)}` +
    `?ref=${encodeURIComponent(repo.branch)}` +
    (repo.token ? `&access_token=${encodeURIComponent(repo.token)}` : '');

  const tryRaw = async (): Promise<Uint8Array> => {
    const res = await fetch(rawUrl, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  };
  const tryApi = async (): Promise<Uint8Array> => {
    const res = await fetch(apiUrl, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json()) as { content?: unknown; encoding?: unknown } | unknown[];
    if (Array.isArray(json) || !json || typeof json.content !== 'string') {
      throw new Error('远端返回的不是文件内容');
    }
    return base64ToBytes(json.content);
  };

  // 有令牌（可能为私有仓库）优先 API；无令牌（公开仓库）优先 raw 直链
  const order = repo.token ? [tryApi, tryRaw] : [tryRaw, tryApi];
  let lastErr: unknown = null;
  for (const fn of order) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
    }
  }
  const reason = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`读取发行仓库文件失败：${cleanPath}（${reason}）`);
}

/** 读取并校验发行仓库根目录的 index.json */
export async function fetchRemoteIndex(repo: RepoSettings): Promise<CatalogIndex> {
  const bytes = await fetchGiteeFile(repo, 'index.json');
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error('发行仓库的 index.json 不是有效的 JSON');
  }
  const idx = parsed as CatalogIndex;
  if (!idx || idx.format !== 1 || !Array.isArray(idx.works)) {
    throw new Error('发行仓库的 index.json 格式不正确（需要 format: 1 与 works 数组）');
  }
  idx.works = idx.works.filter(
    (w) => w && typeof w.id === 'string' && typeof w.version === 'string' && typeof w.manifest === 'string',
  );
  return idx;
}
