'use strict';

/**
 * 工作台管理员令牌。
 *
 * 客户端和下载链接都带有 sharecode。工作台页面、管理接口和 watch 订阅
 * 另外校验管理员令牌。只能指定启动命令的平台可提供随机令牌的摘要。
 * 未配置时关闭管理功能，普通联机与公开下载仍可用。
 */

const crypto = require('node:crypto');
const { parseArgs } = require('node:util');

const ADMIN_COOKIE = 'relay_admin';
const ADMIN_HEADER = 'x-relay-admin';

function resolveAdminToken(env = process.env) {
  const token = env.RELAY_ADMIN_TOKEN;
  return typeof token === 'string' ? token.trim() : '';
}

function tokenDigest(token) {
  return crypto.createHash('sha256').update(token).digest();
}

function resolveAdminDigest(env, args, hasPassword = false) {
  const { values } = parseArgs({
    args,
    options: {
      'require-admin': { type: 'boolean' },
      'admin-sha256': { type: 'string', multiple: true },
    },
  });
  const token = resolveAdminToken(env);
  const hashes = values['admin-sha256'];
  if (hasPassword) {
    if (token || hashes) throw new Error('已设置工作台密码，请移除旧管理员令牌配置');
    return null;
  }
  if (hashes) {
    if (token) throw new Error('RELAY_ADMIN_TOKEN 与 --admin-sha256 只能配置一个');
    if (hashes.length !== 1 || !/^[0-9a-f]{64}$/i.test(hashes[0])) {
      throw new Error('--admin-sha256 需要一个 64 位十六进制摘要');
    }
    return Buffer.from(hashes[0], 'hex');
  }
  if (token) return tokenDigest(token);
  if (values['require-admin']) throw new Error('请先在本机设置工作台密码，或提供 RELAY_ADMIN_TOKEN');
  return null;
}

/** 从 Cookie 头里取某个字段的值（解码失败时用原值）。 */
function cookieValue(header, name) {
  if (typeof header !== 'string' || !header) return '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const raw = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return '';
}

/**
 * 从 HTTP 请求里取管理员令牌：请求头优先，其次 Cookie（浏览器工作台页面用），
 * 最后是查询参数（供本地调试，网关可能会过滤）。
 */
function requestAdminToken(req) {
  const headers = req?.headers || {};
  const header = headers[ADMIN_HEADER];
  if (typeof header === 'string' && header.trim()) return header.trim();
  const cookie = cookieValue(headers.cookie, ADMIN_COOKIE);
  if (cookie) return cookie;
  try {
    const url = new URL(req?.url || '', 'https://placeholder');
    return url.searchParams.get('admin') || url.searchParams.get('token') || '';
  } catch {
    return '';
  }
}

function isAdminToken(given, digest) {
  return typeof given === 'string' && given.length > 0 && Buffer.isBuffer(digest)
    && digest.length === 32 && crypto.timingSafeEqual(tokenDigest(given), digest);
}

function isAdminRequest(req, digest) {
  return isAdminToken(requestAdminToken(req), digest);
}

module.exports = {
  ADMIN_COOKIE,
  ADMIN_HEADER,
  resolveAdminToken,
  tokenDigest,
  resolveAdminDigest,
  cookieValue,
  requestAdminToken,
  isAdminToken,
  isAdminRequest,
};
