'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  updaterAliasName,
  updaterUpstreamName,
  attachmentDisposition,
  requestOrigin,
  manifestSharecode,
  rewriteUpdaterManifest,
} = require('../src/updater');

test('产物对外加 .bin 后缀，回源时剥掉；旧的无后缀地址原样透传', () => {
  const cases = [
    ['YIERBUBU.app.tar.gz', 'YIERBUBU.app.tar.gz.bin'],
    ['YIERBUBU.app.tar.gz.sig', 'YIERBUBU.app.tar.gz.sig.bin'],
    ['YIERBUBU_0.3.0_aarch64.dmg', 'YIERBUBU_0.3.0_aarch64.dmg.bin'],
    ['YIERBUBU_0.3.0_x64-setup.exe', 'YIERBUBU_0.3.0_x64-setup.exe.bin'],
  ];
  for (const [real, alias] of cases) {
    assert.equal(updaterAliasName(real), alias);
    assert.equal(updaterUpstreamName(alias), real);
  }
  assert.equal(updaterUpstreamName('YIERBUBU.app.tar.gz'), 'YIERBUBU.app.tar.gz');
  assert.equal(updaterUpstreamName('latest.json'), 'latest.json');
  // 真实以 .bin 结尾的文件、以及后缀本身，都不能被误剥
  assert.equal(updaterAliasName('foo.bin'), 'foo.bin');
  assert.equal(updaterUpstreamName('foo.bin'), 'foo.bin');
  assert.equal(updaterUpstreamName('.bin'), '.bin');
});

test('清单里各平台下载地址改写成中继别名地址并带上分享码', () => {
  const manifest = {
    version: '0.3.1',
    notes: 'fix',
    platforms: {
      'darwin-aarch64': {
        signature: 'sig-a',
        url: 'https://github.com/guxj2023/YIERBUBU/releases/download/v0.3.1/YIERBUBU.app.tar.gz',
      },
      'windows-x86_64': {
        signature: 'sig-w',
        url: 'https://github.com/guxj2023/YIERBUBU/releases/download/v0.3.1/YIERBUBU_0.3.1_x64-setup.exe',
      },
      'darwin-x86_64': { signature: 'sig-x', url: 'not a url' },
      'linux-x86_64': { signature: 'sig-l' },
    },
  };
  const out = rewriteUpdaterManifest(manifest, 'https://relay.example.com', 'CODE 1');
  assert.equal(out.version, '0.3.1');
  assert.equal(
    out.platforms['darwin-aarch64'].url,
    'https://relay.example.com/updater/YIERBUBU.app.tar.gz.bin?sharecode=CODE%201',
  );
  assert.equal(out.platforms['darwin-aarch64'].signature, 'sig-a');
  assert.equal(
    out.platforms['windows-x86_64'].url,
    'https://relay.example.com/updater/YIERBUBU_0.3.1_x64-setup.exe.bin?sharecode=CODE%201',
  );
  assert.equal(out.platforms['darwin-x86_64'].url, 'not a url');
  assert.equal(out.platforms['linux-x86_64'].url, undefined);
});

test('没有分享码时不带查询串，没有 origin 时保留原地址', () => {
  const manifest = {
    platforms: {
      'darwin-aarch64': { url: 'https://github.com/o/r/releases/download/v1/YIERBUBU.app.tar.gz' },
    },
  };
  rewriteUpdaterManifest(manifest, 'https://relay.example.com', '');
  assert.equal(
    manifest.platforms['darwin-aarch64'].url,
    'https://relay.example.com/updater/YIERBUBU.app.tar.gz.bin',
  );

  const untouched = {
    platforms: {
      'darwin-aarch64': { url: 'https://github.com/o/r/releases/download/v1/YIERBUBU.app.tar.gz' },
    },
  };
  rewriteUpdaterManifest(untouched, '', 'code');
  assert.equal(
    untouched.platforms['darwin-aarch64'].url,
    'https://github.com/o/r/releases/download/v1/YIERBUBU.app.tar.gz',
  );
});

test('请求 origin 忽略网关写入的回环地址，回退到公开域名或显式配置', () => {
  assert.equal(
    requestOrigin({ headers: { host: 'pet-companion-relay.app.workbuddy.host', 'x-forwarded-host': '127.0.0.1' } }, {}),
    'https://pet-companion-relay.app.workbuddy.host',
  );
  assert.equal(
    requestOrigin({ headers: { host: '127.0.0.1:3000', 'x-forwarded-host': '127.0.0.1' } }, {}),
    'https://pet-companion-relay.app.workbuddy.host',
  );
  assert.equal(
    requestOrigin({ headers: { host: 'internal:3000', 'x-forwarded-host': 'relay.example.com' } }, {}),
    'https://relay.example.com',
  );
  assert.equal(
    requestOrigin({ headers: { host: '127.0.0.1:3000' } }, { RELAY_PUBLIC_ORIGIN: 'https://relay.example.com/' }),
    'https://relay.example.com',
  );
});

test('清单分享码：网关剥掉 query 时回退到默认分享码，可用 RELAY_SHARE_CODE 覆盖', () => {
  assert.equal(manifestSharecode({ url: '/updater/latest.json' }, {}), 'VCYXUQH3BT');
  assert.equal(manifestSharecode({ url: '/updater/latest.json?sharecode=ABC' }, {}), 'ABC');
  assert.equal(manifestSharecode({ url: '/updater/latest.json' }, { RELAY_SHARE_CODE: ' ENV ' }), 'ENV');
  assert.equal(manifestSharecode({}, {}), 'VCYXUQH3BT');
});

test('下载响应头用真实文件名，不把 .bin 别名留给用户', () => {
  assert.equal(
    attachmentDisposition('YIERBUBU_0.4.2_universal.dmg'),
    'attachment; filename="YIERBUBU_0.4.2_universal.dmg"',
  );
  assert.equal(
    attachmentDisposition('YIERBUBU_0.4.2_x64-setup.exe'),
    'attachment; filename="YIERBUBU_0.4.2_x64-setup.exe"',
  );
  assert.equal(attachmentDisposition('a"b\r\nc'), 'attachment; filename="a_b__c"');
  assert.equal(attachmentDisposition(''), 'attachment; filename=""');
});
