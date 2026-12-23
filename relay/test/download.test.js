'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { downloadUrl, buildDownloadFiles } = require('../src/download');

test('下载链接走中继 /updater 的 .bin 别名并带上分享码', () => {
  assert.equal(
    downloadUrl('https://relay.example.com', 'CODE 1', 'YIERBUBU_0.4.2_universal.dmg'),
    'https://relay.example.com/updater/YIERBUBU_0.4.2_universal.dmg.bin?sharecode=CODE%201',
  );
  assert.equal(
    downloadUrl('https://relay.example.com', '', 'YIERBUBU_0.4.2_x64-setup.exe'),
    'https://relay.example.com/updater/YIERBUBU_0.4.2_x64-setup.exe.bin',
  );
});

test('下载页列出三端安装包（不是自动更新用的 .app.tar.gz）', () => {
  const files = buildDownloadFiles('0.4.2', {
    origin: 'https://relay.example.com',
    sharecode: 'VCYXUQH3BT',
  });
  assert.deepEqual(files.map((file) => file.id), ['macos', 'windows', 'linux']);
  assert.deepEqual(files.map((file) => file.fileName), [
    'YIERBUBU_0.4.2_universal.dmg',
    'YIERBUBU_0.4.2_x64-setup.exe',
    'YIERBUBU_0.4.2_amd64.deb',
  ]);
  assert.deepEqual(files.map((file) => file.url), [
    'https://relay.example.com/updater/YIERBUBU_0.4.2_universal.dmg.bin?sharecode=VCYXUQH3BT',
    'https://relay.example.com/updater/YIERBUBU_0.4.2_x64-setup.exe.bin?sharecode=VCYXUQH3BT',
    'https://relay.example.com/updater/YIERBUBU_0.4.2_amd64.deb.bin?sharecode=VCYXUQH3BT',
  ]);
  for (const file of files) {
    assert.ok(file.label);
    assert.ok(file.arch);
    assert.ok(file.hint);
  }
});

test('Release 里不存在的安装包会被跳过；没有版本号时返回空列表', () => {
  const files = buildDownloadFiles('0.4.2', {
    origin: 'https://relay.example.com',
    sharecode: 'X',
    available: {
      'YIERBUBU_0.4.2_universal.dmg': true,
      'YIERBUBU_0.4.2_x64-setup.exe': true,
      'YIERBUBU_0.4.2_amd64.deb': false,
    },
  });
  assert.deepEqual(files.map((file) => file.id), ['macos', 'windows']);
  assert.deepEqual(buildDownloadFiles('', { origin: 'https://relay.example.com' }), []);
  assert.deepEqual(buildDownloadFiles(null, { origin: 'https://relay.example.com' }), []);
});
