'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { downloadUrl, buildDownloadFiles, createInstallerProbe, assetUrl } = require('../src/download');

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
    versions: { macos: '0.4.0', windows: '0.4.2' },
  });
  assert.equal(files[0].version, '0.4.0');
  assert.equal(files[0].url, 'https://relay.example.com/updater/YIERBUBU_0.4.0_universal.dmg.bin?sharecode=X');
  assert.deepEqual(files.map((file) => file.id), ['macos', 'windows']);
  assert.deepEqual(buildDownloadFiles('', { origin: 'https://relay.example.com' }), []);
  assert.deepEqual(buildDownloadFiles(null, { origin: 'https://relay.example.com' }), []);
});

test('按平台选择可用版本，忽略草稿、预发布和过低版本，补包后恢复最新版', async () => {
  let now = 0;
  let calls = 0;
  const versions = createInstallerProbe('a/b', async url => {
    calls++;
    if (url.includes('api.github.com')) {
      return Response.json(['0.8.0', '0.10.0', '0.11.0', '0.12.0', '0.7.0'].map(v => ({
        tag_name: 'v' + v, prerelease: v === '0.12.0', draft: v === '0.11.0',
        assets: [{ name: 'YIERBUBU_' + v + (v === '0.7.0' ? '_amd64.deb' : '_universal.dmg') }],
      })));
    }
    return { ok: !url.includes('/v0.13.0/') || url.endsWith('.exe') || now > 0 };
  }, () => now);
  const release = { version: '0.13.0', minSupportedVersion: '0.8.0' };
  const first = versions(release);
  assert.equal(first, versions(release));
  assert.deepEqual(await first, { macos: '0.10.0', windows: '0.13.0' });
  assert.equal(calls, 5);
  now = 61000;
  assert.deepEqual(await versions(release), { macos: '0.13.0', windows: '0.13.0', linux: '0.13.0' });
  assert.equal(calls, 8);
});

test('API 限流后按发布订阅逐个查找，旧版链接命中对应标签，自动更新资源保持原路径', async () => {
  const versions = createInstallerProbe('a/b', async url => {
    if (url.includes('api.github.com')) return { ok: false };
    if (url.endsWith('.atom')) return new Response(['relay-v0.6.1', 'v0.6.0', 'v0.5.0'].map(tag =>
      '<id>tag:github.com,2008:Repository/1/' + tag + '</id>').join(''));
    return { ok: !url.endsWith('.dmg') || url.includes('/v0.5.0/') };
  });
  assert.deepEqual(await versions({ version: '0.7.0' }), { macos: '0.5.0', windows: '0.7.0', linux: '0.7.0' });
  assert.equal(assetUrl('a/b', 'YIERBUBU_0.5.0_universal.dmg'), 'https://github.com/a/b/releases/download/v0.5.0/YIERBUBU_0.5.0_universal.dmg');
  assert.equal(assetUrl('a/b', 'YIERBUBU.app.tar.gz'), 'https://github.com/a/b/releases/latest/download/YIERBUBU.app.tar.gz');
});

test('历史不可用时保留已确认的当期安装包', async () => {
  const versions = createInstallerProbe('a/b', async url => {
    if (url.endsWith('.exe')) return { ok: true };
    throw new Error('offline');
  });
  assert.deepEqual(await versions({ version: '0.7.0' }), { windows: '0.7.0' });
});
