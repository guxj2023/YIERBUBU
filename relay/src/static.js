'use strict';

/**
 * 静态资源路由解析：把请求路径归一化成一个 Public 目录里的文件路径。
 *
 * 门禁判断必须用归一化之后的 file，而不是原始 url 字符串 —— 否则
 * `/./index.html`、`/download/../index.html`、`/foo/../index.html` 这类路径
 * 都能绕过「工作台需要管理员令牌」的检查。同时用目录分隔符边界判断，
 * 防止 `/../public-xxx` 命中同前缀的兄弟目录。
 */

const path = require('node:path');

/**
 * @param {string} publicDir PUBLIC_DIR 绝对路径
 * @param {string} url 请求 url（可带查询串，内部只取路径部分）
 * @returns {{ file: string, inside: boolean, isWorkbenchEntry: boolean }}
 */
function resolvePublicFile(publicDir, url) {
  const pathname = String(url || '/').split('?')[0];
  const raw = pathname === '/'
    ? 'index.html'
    : (pathname === '/download' || pathname === '/download/')
      ? 'download.html'
      : pathname.replace(/^\/+/, '');
  const root = path.resolve(publicDir);
  const file = path.resolve(root, raw);
  const inside = file !== root && file.startsWith(root + path.sep);
  return {
    file,
    inside,
    isWorkbenchEntry: file === path.join(root, 'index.html'),
  };
}

module.exports = { resolvePublicFile };
