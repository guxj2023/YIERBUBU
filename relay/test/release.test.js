'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeReleaseManifest, createReleaseProbe } = require('../src/release');

const manifest = {
  version: 'v0.3.1',
  notes: 'fix input',
  pub_date: '2026-12-18T08:00:00Z',
  minSupportedVersion: '0.3.0',
  platforms: {
    'darwin-aarch64': { signature: 'sig-a', url: 'https://example.test/YIERBUBU.app.tar.gz' },
    'windows-x86_64': { signature: 'sig-w', url: 'https://example.test/YIERBUBU-setup.exe' },
    'linux-x86_64': null,
  },
};

function response(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

test('清单摘要：版本去 v 前缀，保留发布时间、最低支持版本和有效平台', () => {
  const out = summarizeReleaseManifest(manifest, '2026-12-18T08:01:00Z');
  assert.deepEqual(out, {
    version: '0.3.1',
    pubDate: '2026-12-18T08:00:00Z',
    minSupportedVersion: '0.3.0',
    notes: 'fix input',
    platforms: ['darwin-aarch64', 'windows-x86_64'],
    checkedAt: '2026-12-18T08:01:00Z',
  });
  assert.equal(summarizeReleaseManifest(null, 'x'), null);
  assert.equal(summarizeReleaseManifest({ version: '  ' }, 'x'), null);
  const minimal = summarizeReleaseManifest({ version: '1.0.0' }, 'x');
  assert.equal(minimal.version, '1.0.0');
  assert.equal(minimal.pubDate, '');
  assert.deepEqual(minimal.platforms, []);
});

test('探测成功：TTL 内复用缓存，过期后重新回源', async () => {
  let clock = 1_000_000;
  let calls = 0;
  const probe = createReleaseProbe({
    repo: 'o/r',
    now: () => clock,
    fetchImpl: async (url) => {
      calls += 1;
      assert.equal(url, 'https://github.com/o/r/releases/latest/download/latest.json');
      return response(200, manifest);
    },
  });
  const first = await probe.get();
  assert.equal(first.release.version, '0.3.1');
  assert.equal(first.stale, false);
  assert.equal(calls, 1);
  clock += 59_000;
  await probe.get();
  assert.equal(calls, 1);
  clock += 2_000;
  await probe.get();
  assert.equal(calls, 2);
});

test('仓库没有 Release（404）视为暂无发布并缓存', async () => {
  let clock = 0;
  let calls = 0;
  const probe = createReleaseProbe({
    repo: 'o/r',
    now: () => clock,
    fetchImpl: async () => {
      calls += 1;
      return response(404);
    },
  });
  const out = await probe.get();
  assert.equal(out.release, null);
  assert.equal(out.stale, false);
  assert.equal(out.error, undefined);
  clock += 30_000;
  await probe.get();
  assert.equal(calls, 1);
});

test('回源失败且无历史数据：抛错，并在错误窗口内不重复回源', async () => {
  let clock = 0;
  let calls = 0;
  const probe = createReleaseProbe({
    repo: 'o/r',
    now: () => clock,
    errorTtlMs: 10_000,
    fetchImpl: async () => {
      calls += 1;
      return response(502);
    },
  });
  await assert.rejects(() => probe.get(), /github 502/);
  await assert.rejects(() => probe.get(), /github 502/);
  assert.equal(calls, 1);
  clock += 10_000;
  await assert.rejects(() => probe.get(), /github 502/);
  assert.equal(calls, 2);
});

test('已有成功结果后回源失败：保留上次结果并标记 stale，恢复后刷新', async () => {
  let clock = 0;
  let calls = 0;
  let fail = false;
  const probe = createReleaseProbe({
    repo: 'o/r',
    now: () => clock,
    ttlMs: 60_000,
    errorTtlMs: 10_000,
    fetchImpl: async () => {
      calls += 1;
      if (fail) throw new Error('network down');
      return response(200, manifest);
    },
  });
  const ok = await probe.get();
  assert.equal(ok.release.version, '0.3.1');
  clock += 60_000;
  fail = true;
  const stale = await probe.get();
  assert.equal(stale.release.version, '0.3.1');
  assert.equal(stale.checkedAt, ok.checkedAt);
  assert.equal(stale.stale, true);
  assert.match(stale.error, /network down/);
  assert.equal(calls, 2);
  await probe.get();
  assert.equal(calls, 2);
  clock += 10_000;
  fail = false;
  const fresh = await probe.get();
  assert.equal(fresh.stale, false);
  assert.equal(calls, 3);
});

test('并发请求只回源一次', async () => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const probe = createReleaseProbe({
    repo: 'o/r',
    fetchImpl: async () => {
      calls += 1;
      await gate;
      return response(200, manifest);
    },
  });
  const first = probe.get();
  const second = probe.get();
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.equal(a.release.version, '0.3.1');
  assert.equal(b.release.version, '0.3.1');
});
