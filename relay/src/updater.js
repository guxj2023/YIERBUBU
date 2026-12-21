'use strict';

/**
 * 自动更新产物的对外命名：平台网关（stgw）对 `.tar.gz` / `.sig` 等路径直接回 403，
 * 中继对外给产物名追加 `.bin` 后缀，回源 GitHub 时再去掉；本地缓存仍按真实文件名落盘。
 */
const ALIAS_SUFFIX = '.bin';
// 只对安装包 / 签名类文件名做别名往返，避免把真实以 .bin 结尾的旧资源误剥成别的文件。
const ARTIFACT_SUFFIX = /\.(?:tar\.gz|tgz|gz|zip|tar|sig|dmg|exe|msi|deb|rpm|AppImage|pkg)$/i;

/** GitHub 上的真实文件名 → 中继对外的 WAF 安全文件名。 */
function updaterAliasName(name) {
  return ARTIFACT_SUFFIX.test(name) ? `${name}${ALIAS_SUFFIX}` : name;
}

/** 中继收到的文件名 → GitHub 上的真实文件名（未带别名后缀的原样返回，兼容旧清单）。 */
function updaterUpstreamName(name) {
  if (!name.endsWith(ALIAS_SUFFIX)) return name;
  const base = name.slice(0, -ALIAS_SUFFIX.length);
  return ARTIFACT_SUFFIX.test(base) ? base : name;
}

/**
 * 把 GitHub Release 的 latest.json 里各平台下载地址改写成中继自己的地址
 * `${origin}/updater/<别名文件名>?sharecode=...`，原地修改并返回 manifest。
 */
function rewriteUpdaterManifest(manifest, origin, sharecode) {
  const query = sharecode ? `?sharecode=${encodeURIComponent(sharecode)}` : '';
  const platforms = manifest && typeof manifest.platforms === 'object' && manifest.platforms ? manifest.platforms : {};
  for (const entry of Object.values(platforms)) {
    if (!entry || typeof entry.url !== 'string') continue;
    try {
      const pathname = new URL(entry.url).pathname;
      const fileName = decodeURIComponent(pathname.slice(pathname.lastIndexOf('/') + 1));
      if (origin && fileName) {
        entry.url = `${origin}/updater/${encodeURIComponent(updaterAliasName(fileName))}${query}`;
      }
    } catch {
      // 保留原 URL
    }
  }
  return manifest;
}

module.exports = { updaterAliasName, updaterUpstreamName, rewriteUpdaterManifest };
