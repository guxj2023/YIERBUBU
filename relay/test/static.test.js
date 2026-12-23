'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { resolvePublicFile } = require('../src/static');

const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const INDEX = path.join(PUBLIC_DIR, 'index.html');

test('工作台入口的各种写法归一化后都指向 index.html，需要令牌', () => {
  const entries = [
    '/',
    '/index.html',
    '/./index.html',
    '//index.html',
    '/download/../index.html',
    '/foo/../index.html',
    '/./x/../index.html',
    '/index.html?sharecode=X',
  ];
  for (const url of entries) {
    const out = resolvePublicFile(PUBLIC_DIR, url);
    assert.equal(out.file, INDEX, url);
    assert.equal(out.isWorkbenchEntry, true, url);
    assert.equal(out.inside, true, url);
  }
});

test('公开文件不受影响：/download 指向 download.html，图标与其它静态资源在 Public 内', () => {
  const download = resolvePublicFile(PUBLIC_DIR, '/download');
  assert.equal(download.file, path.join(PUBLIC_DIR, 'download.html'));
  assert.equal(download.isWorkbenchEntry, false);
  assert.equal(download.inside, true);

  const downloadSlash = resolvePublicFile(PUBLIC_DIR, '/download/');
  assert.equal(downloadSlash.file, path.join(PUBLIC_DIR, 'download.html'));

  for (const url of ['/app-icon.png', '/style.css', '/status.js', '/shared.js']) {
    const out = resolvePublicFile(PUBLIC_DIR, url);
    assert.equal(out.inside, true, url);
    assert.equal(out.isWorkbenchEntry, false, url);
  }
});

test('越界路径一律判为不在 Public 目录内，包括同前缀的兄弟目录', () => {
  const escaped = [
    '/../src/server.js',
    '/../../package.json',
    '/../public-other/secret.txt',
    '/../publicity/index.html',
    '/..',
    '/.',
    '//',
  ];
  for (const url of escaped) {
    const out = resolvePublicFile(PUBLIC_DIR, url);
    assert.equal(out.inside, false, url);
    assert.equal(out.isWorkbenchEntry, false, url);
  }
});
