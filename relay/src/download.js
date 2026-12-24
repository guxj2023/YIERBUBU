'use strict';

/**
 * 公开下载页用的安装包列表。
 *
 * 只列普通用户真正要装的安装包（不是自动更新用的 .app.tar.gz）：
 * 文件名和发布流水线的产物命名一致（.github/workflows/release.yml、linux.yml），
 * 下载地址统一走中继自己的 /updater/<别名>.bin 代理缓存，朋友不用能访问 GitHub。
 */

const { updaterAliasName } = require('./updater');

const INSTALLERS = [
  {
    id: 'macos',
    label: 'macOS',
    arch: 'Apple 芯片 / Intel 通用',
    fileName: (version) => `YIERBUBU_${version}_universal.dmg`,
    hint: '打开 DMG，拖入「应用程序」',
  },
  {
    id: 'windows',
    label: 'Windows',
    arch: '64 位',
    fileName: (version) => `YIERBUBU_${version}_x64-setup.exe`,
    hint: '双击安装程序，按提示完成安装',
  },
  {
    id: 'linux',
    label: 'Linux',
    arch: 'Ubuntu / Debian x86_64',
    fileName: (version) => `YIERBUBU_${version}_amd64.deb`,
    hint: '打开 DEB 包，按提示完成安装',
  },
];

/** 安装包的中继下载地址：/updater/<WAF 安全别名>?sharecode=... */
function downloadUrl(origin, sharecode, fileName) {
  const query = sharecode ? `?sharecode=${encodeURIComponent(sharecode)}` : '';
  return `${origin}/updater/${encodeURIComponent(updaterAliasName(fileName))}${query}`;
}

/**
 * 组装下载页的数据。
 *   version   最新版本号（不带 v）
 *   origin    中继对外 origin
 *   sharecode 网关分享码
 *   versions  各平台可下载的版本，缺少对应版本则跳过该平台。
 */
function buildDownloadFiles(version, { origin, sharecode = '', versions } = {}) {
  if (!version) return [];
  const files = [];
  for (const installer of INSTALLERS) {
    const actual = versions ? versions[installer.id] : version;
    if (!actual) continue;
    const fileName = installer.fileName(actual);
    files.push({
      id: installer.id,
      version: actual,
      label: installer.label,
      arch: installer.arch,
      hint: installer.hint,
      fileName,
      url: downloadUrl(origin, sharecode, fileName),
    });
  }
  return files;
}

const stable = /^\d+\.\d+\.\d+$/;
const compare = (a, b) => a.localeCompare(b, 'en', { numeric: true });

// 仅对正式安装包定位到对应标签，更新清单和其他资源沿用原来的路径。
function assetUrl(repo, name) {
  const version = /^YIERBUBU_(\d+\.\d+\.\d+)_/.exec(name)?.[1];
  const route = version && INSTALLERS.some(i => i.fileName(version) === name)
    ? 'download/v' + version : 'latest/download';
  return `https://github.com/${repo}/releases/${route}/${encodeURIComponent(name)}`;
}

async function history(repo, request) {
  try {
    const response = await request(`https://api.github.com/repos/${repo}/releases?per_page=100`, 4000);
    if (response.ok) return (await response.json())
      .filter(r => !r.draft && !r.prerelease && r.tag_name?.startsWith('v'))
      .map(r => ({ version: r.tag_name.slice(1), assets: new Set(r.assets.map(a => a.name)) }));
  } catch { /* 共享出口可能已耗尽 GitHub API 限额。 */ }
  const feed = await request(`https://github.com/${repo}/releases.atom`, 4000);
  if (!feed.ok) return [];
  const tags = (await feed.text()).matchAll(/<id>tag:github.com,2008:Repository\/\d+\/v(\d+\.\d+\.\d+)<\/id>/g);
  return Array.from(tags, m => ({ version: m[1] }));
}

// 缓存平台版本，不缓存请求方的域名、分享码或完整下载链接。
function createInstallerProbe(repo, request, now = Date.now) {
  let cache;
  async function probe({ version, minSupportedVersion: minimum }) {
    const versions = {};
    const deadline = now() + 12_000;
    async function find(installer, candidate) {
      try {
        const timeout = Math.min(4000, deadline - now());
        if (timeout <= 0) return;
        const res = await request(assetUrl(repo, installer.fileName(candidate)), timeout, { method: 'HEAD' });
        if (res.ok) versions[installer.id] = candidate;
      } catch { /* 单个平台不可达时继续展示其他平台。 */ }
    }
    await Promise.all(INSTALLERS.map(i => find(i, version)));
    const missing = INSTALLERS.filter(i => !versions[i.id]);
    if (!missing.length) return versions;
    const older = (await history(repo, request).catch(() => []))
      .filter(r => stable.test(r.version) && compare(r.version, version) < 0
        && (!minimum || compare(r.version, minimum) >= 0))
      .sort((a, b) => compare(b.version, a.version));
    await Promise.all(missing.map(async i => {
      for (const r of older) {
        if (r.assets && !r.assets.has(i.fileName(r.version))) continue;
        await find(i, r.version);
        if (versions[i.id] || now() >= deadline) break;
      }
    }));
    return versions;
  }
  return release => {
    const key = release.version + ':' + (release.minSupportedVersion || '');
    if (cache?.key !== key || now() >= cache.expires) {
      cache = { key, expires: now() + 60_000, result: probe(release) };
    }
    return cache.result;
  };
}

module.exports = { INSTALLERS, downloadUrl, buildDownloadFiles, assetUrl, createInstallerProbe };
