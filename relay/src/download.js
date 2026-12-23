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
    hint: '打开 dmg，把 YIERBUBU 拖进「应用程序」',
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
    hint: 'sudo apt install ./下载的 .deb 文件',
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
 *   available 可选 { [fileName]: boolean }，明确为 false 的安装包会被跳过
 *             （比如某次发版某个平台没出包）；null/不传则全部列出。
 */
function buildDownloadFiles(version, { origin, sharecode = '', available = null } = {}) {
  if (!version) return [];
  const files = [];
  for (const installer of INSTALLERS) {
    const fileName = installer.fileName(version);
    if (available && available[fileName] === false) continue;
    files.push({
      id: installer.id,
      label: installer.label,
      arch: installer.arch,
      hint: installer.hint,
      fileName,
      url: downloadUrl(origin, sharecode, fileName),
    });
  }
  return files;
}

module.exports = { INSTALLERS, downloadUrl, buildDownloadFiles };
