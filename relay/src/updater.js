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
 * 给浏览器直接下载安装包时用的 Content-Disposition：文件名用 GitHub 上的真实名字，
 * 不能把中继对外加的 .bin 别名留给用户（否则保存成 xxx.dmg.bin 双击打不开）。
 */
function attachmentDisposition(name) {
  const base = String(name || '').replace(/[\r\n"\\]/g, '_');
  return `attachment; filename="${base}"`;
}

const DEFAULT_PUBLIC_ORIGIN = 'https://pet-companion-relay.app.workbuddy.host';

function isLoopbackHost(host) {
  const normalized = host.toLowerCase();
  return normalized === 'localhost'
    || normalized.startsWith('localhost:')
    || normalized.startsWith('127.')
    || normalized === '0.0.0.0'
    || normalized.startsWith('0.0.0.0:')
    || normalized === '[::1]'
    || normalized.startsWith('[::1]:')
    || normalized === '::1';
}

/**
 * 当前请求对外的中继 origin。
 *
 * WorkBuddy 网关会把 x-forwarded-host 写成 127.0.0.1，如果直接信任它，
 * 更新清单里的下载地址就会变成 https://127.0.0.1/updater/...，客户端根本下不动。
 * 优先取非回环的 Host / X-Forwarded-Host；都不可用时用公开网关地址兜底，
 * 也允许用 RELAY_PUBLIC_ORIGIN 显式覆盖。
 */
function requestOrigin(req, env = process.env) {
  const configured = String(env.RELAY_PUBLIC_ORIGIN || '').trim().replace(/\/+$/, '');
  if (configured) return configured;

  const headers = req && req.headers ? req.headers : {};
  const candidates = [headers['x-forwarded-host'], headers.host]
    .flatMap((value) => String(value || '').split(','))
    .map((value) => value.trim())
    .filter(Boolean);
  const host = candidates.find((candidate) => !isLoopbackHost(candidate));
  return host ? `https://${host}` : DEFAULT_PUBLIC_ORIGIN;
}

const DEFAULT_SHARE_CODE = 'VCYXUQH3BT';

/**
 * 清单下载地址里要带的分享码：优先取请求 query，其次 RELAY_SHARE_CODE。
 * WorkBuddy 网关校验完分享码后会把 query 剥掉再转发，req.url 里通常拿不到，
 * 所以必须有回退 —— 否则客户端下更新包时会被网关 403。
 */
function manifestSharecode(req, env = process.env) {
  const fromReq = new URL((req && req.url) || '', 'https://placeholder').searchParams.get('sharecode') || '';
  return fromReq || String(env.RELAY_SHARE_CODE || '').trim() || DEFAULT_SHARE_CODE;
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

module.exports = {
  updaterAliasName,
  updaterUpstreamName,
  attachmentDisposition,
  requestOrigin,
  manifestSharecode,
  rewriteUpdaterManifest,
};
