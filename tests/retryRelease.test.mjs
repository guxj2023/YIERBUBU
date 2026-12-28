import test from 'node:test';
import assert from 'node:assert/strict';
import { retryRelease, selectJob } from '../scripts/retry-release.mjs';

const job = (id, name, conclusion) => ({ id, name, conclusion });
const jobs = [
  job(1, 'build-windows', 'success'),
  job(2, 'publish-windows / publish', 'success'),
  job(3, 'Build macOS universal DMG', 'cancelled'),
];

test('仅选择失败的平台任务，发布失败复用构建，安装验证失败重走 Linux 构建', () => {
  assert.equal(selectJob(jobs, 'macos').id, 3);
  assert.throws(() => selectJob(jobs, 'windows'), /已发布/);
  assert.equal(selectJob([jobs[0], job(4, 'publish-windows / publish', 'failure')], 'windows').id, 4);
  assert.equal(selectJob([job(5, 'build-linux', 'success'),
    job(6, 'Install baseline package on ubuntu-24.04', 'cancelled')], 'linux').id, 5);
});

test('重试只允许原标签、原提交和已结束的运行，默认预览不发 POST', async () => {
  const run = { id: 10, head_sha: 'abc', head_branch: 'v0.7.0', status: 'completed', event: 'push' };
  const latest = { tag_name: run.head_branch, assets: [] };
  const writes = [];
  const api = async (path, method) => {
    if (method === 'POST') return writes.push(path);
    if (path === 'releases/latest') return latest;
    if (path.startsWith('actions/workflows/release.yml/runs?')) return { workflow_runs: [run] };
    if (path.startsWith('actions/runs/10/jobs?')) return { jobs };
    assert.fail(path);
  };
  const retry = (...flags) => retryRelease(['v0.7.0', 'macos', ...flags], api, () => 'abc');
  await retry();
  await assert.rejects(retry('--all'));
  run.head_sha = 'def';
  await assert.rejects(retry('--execute'), /唯一/);
  run.head_sha = 'abc';
  run.status = 'queued';
  await assert.rejects(retry('--execute'), /尚未结束/);
  run.status = 'completed';
  latest.assets.push({ name: 'SHA256SUMS-macos.txt' });
  await assert.rejects(retry('--execute'), /已有/);
  latest.assets.pop();
  assert.deepEqual(writes, []);
  await retry('--execute');
  assert.deepEqual(writes, ['actions/jobs/3/rerun']);
});
