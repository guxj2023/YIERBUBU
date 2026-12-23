'use strict';

/**
 * 最新客户端发布信息（工作台右上角与 /release 接口共用）。
 *
 * 数据源和中继自动更新代理是同一份：GitHub 最新 Release 的 latest.json。
 * 服务端做短缓存，避免工作台轮询或脚本频繁请求时把 GitHub 打爆；
 * 回源失败时保留上一次成功结果并标记 stale。
 */

const RELEASE_TTL_MS = 60_000;
const RELEASE_ERROR_TTL_MS = 10_000;
const RELEASE_TIMEOUT_MS = 8_000;

/** GitHub Release 的 latest.json → 给工作台和 /release 用的精简结构；无效返回 null。 */
function summarizeReleaseManifest(manifest, checkedAt) {
  if (!manifest || typeof manifest !== 'object') return null;
  if (typeof manifest.version !== 'string') return null;
  const version = manifest.version.trim().replace(/^[vV]/, '');
  if (!version) return null;
  const platforms = manifest.platforms && typeof manifest.platforms === 'object'
    ? Object.keys(manifest.platforms).filter((key) => {
      const entry = manifest.platforms[key];
      return entry && typeof entry === 'object';
    })
    : [];
  return {
    version,
    pubDate: typeof manifest.pub_date === 'string' ? manifest.pub_date : '',
    minSupportedVersion: typeof manifest.minSupportedVersion === 'string'
      ? manifest.minSupportedVersion.trim().replace(/^[vV]/, '')
      : '',
    notes: typeof manifest.notes === 'string' ? manifest.notes : '',
    platforms,
    checkedAt,
  };
}

/**
 * 探测最新 Release。
 *   repo       GitHub 仓库 owner/name
 *   fetchImpl  可注入的 fetch（测试用）
 *   ttlMs      成功 / 确认无 Release 的缓存时间
 *   errorTtlMs 回源失败后的重试间隔
 *   timeoutMs  回源超时
 *   now        可注入时钟（测试用）
 *
 * get() 返回 { release, checkedAt, stale, error? }：
 *   - release 为 null 表示仓库还没有 Release；
 *   - stale 为 true 表示本次回源失败，release/checkedAt 来自上次成功结果；
 *   - 没有历史结果又回源失败时抛错。
 */
function createReleaseProbe({
  repo,
  fetchImpl = fetch,
  ttlMs = RELEASE_TTL_MS,
  errorTtlMs = RELEASE_ERROR_TTL_MS,
  timeoutMs = RELEASE_TIMEOUT_MS,
  now = () => Date.now(),
} = {}) {
  if (!repo) throw new Error('repo is required');
  const url = `https://github.com/${repo}/releases/latest/download/latest.json`;
  let cache = null; // { release, checkedAt, fetchedAt, error }
  let inFlight = null;

  async function fetchOnce() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { redirect: 'follow', signal: controller.signal });
      const checkedAt = new Date(now()).toISOString();
      // 仓库还没发过 Release（或没有 latest.json 附件）按「暂无发布」缓存。
      if (res.status === 404) return { release: null, checkedAt };
      if (!res.ok) throw new Error(`github ${res.status}`);
      let manifest;
      try {
        manifest = await res.json();
      } catch {
        throw new Error('invalid release manifest');
      }
      const release = summarizeReleaseManifest(manifest, checkedAt);
      if (!release) throw new Error('invalid release manifest');
      return { release, checkedAt };
    } finally {
      clearTimeout(timer);
    }
  }

  async function load() {
    try {
      const fresh = await fetchOnce();
      cache = { release: fresh.release, checkedAt: fresh.checkedAt, fetchedAt: now(), error: '' };
    } catch (error) {
      const message = error?.name === 'AbortError' ? 'github timeout' : (error?.message || 'github fetch failed');
      if (cache?.release) {
        // 保留上次成功结果，等下一个错误窗口再重试。
        cache = { ...cache, fetchedAt: now(), error: message };
      } else {
        cache = { release: null, checkedAt: cache?.checkedAt ?? null, fetchedAt: now(), error: message };
      }
    }
  }

  function format(entry) {
    if (!entry.release && entry.error) {
      const error = new Error(entry.error);
      error.code = 'RELEASE_UNAVAILABLE';
      throw error;
    }
    return {
      release: entry.release,
      checkedAt: entry.checkedAt,
      stale: Boolean(entry.error),
      ...(entry.error ? { error: entry.error } : {}),
    };
  }

  async function get(options = {}) {
    const t = now();
    const ttl = cache?.error ? errorTtlMs : ttlMs;
    if (!options?.fresh && cache && t - cache.fetchedAt < ttl) return format(cache);
    if (!inFlight) {
      inFlight = load().finally(() => { inFlight = null; });
    }
    await inFlight;
    return format(cache);
  }

  return { get };
}

module.exports = { summarizeReleaseManifest, createReleaseProbe };
