import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const platforms = ['windows', 'macos', 'linux'];
const runners = { arm64: 'macos-15', intel: 'macos-15-intel' };
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

export function selection(list = 'all', runner = 'arm64') {
  const names = list === 'all' ? platforms : list.split(',').map(s => s.trim());
  if (!names.every(name => platforms.includes(name)) || new Set(names).size !== names.length) {
    throw new Error('平台应为 all 或用逗号分隔的 windows、macos、linux，不可重复');
  }
  if (!Object.hasOwn(runners, runner)) throw new Error('macOS 构建机应为 arm64 或 intel');
  return { names, runner };
}

// 发布选项只写入附注标签，客户端更新说明始终取自提交正文。
export function fromAnnotation(text) {
  function option(key) {
    const lines = text.split(/\r?\n/).filter(s => s.startsWith(key + ':'));
    if (lines.length > 1) throw new Error('重复标签选项 ' + key);
    return lines[0]?.slice(key.length + 1).trim();
  }
  return selection(option('Platforms'), option('Mac-Runner'));
}

function createTag(args) {
  if (args.length > 2) throw new Error('用法：npm run release:tag -- [windows,linux,macos] [arm64|intel]');
  const { names, runner } = selection(...args);
  const tag = 'v' + JSON.parse(readFileSync('package.json')).version;
  if (git('status', '--porcelain', '--untracked-files=no')) throw new Error('请先提交工作区改动');
  execFileSync(process.execPath, ['scripts/check-versions.mjs', '--tag', tag], { stdio: 'inherit' });
  execFileSync(process.execPath, ['scripts/check-release-notes.mjs', '-'], {
    input: git('log', '-1', '--format=%b').replace(/^[Mm]in-[Ss]upported:.*$/gm, ''), stdio: ['pipe', 'inherit', 'inherit'],
  });
  git('tag', '-a', tag, '-m', tag, '-m', 'Platforms: ' + names.join(',') + '\nMac-Runner: ' + runner);
  console.log('已创建本地标签 %s (%s)，尚未推送', tag, names.join(', '));
}

export function missingPlatforms(release, tag, requested) {
  if (release.tagName !== tag) throw new Error('只能补发当前最新版');
  const assets = new Set(release.assets.map(a => a.name));
  if (!assets.has('latest.json')) throw new Error('当前版本缺少更新清单');
  const missing = requested.filter(name => !assets.has('SHA256SUMS-' + name + '.txt'));
  if (!missing.length) throw new Error('所选平台均已有文件，如清单未更新，请重试原发布任务');
  return missing;
}

function plan(env) {
  const push = env.GITHUB_EVENT_NAME === 'push';
  const publish = push || env.PUBLISH === 'true';
  const version = env.VERSION?.trim();
  const tag = push ? env.GITHUB_REF_NAME : version ? 'v' + version.replace(/^v/, '') : '';
  if ((publish || tag) && !/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error('必须指定有效版本标签');
  if (!push && publish && env.GITHUB_REF !== 'refs/heads/feat/companion') {
    throw new Error('请从 feat/companion 运行补发流程');
  }
  let sha = env.GITHUB_SHA;
  let options;
  if (tag) {
    // FETCH_HEAD 保留附注标签。构建时始终使用解析后的提交，不使用可变分支。
    git('fetch', '--no-tags', '--depth=1', 'origin', 'refs/tags/' + tag);
    sha = git('rev-parse', 'FETCH_HEAD^{commit}');
    if (push && sha !== env.GITHUB_SHA) throw new Error('远端标签已变动');
    if (push) {
      const annotation = git('cat-file', '-t', 'FETCH_HEAD') === 'tag'
        ? git('cat-file', 'tag', 'FETCH_HEAD').split('\n\n').slice(1).join('\n\n') : '';
      options = fromAnnotation(annotation);
    }
    if (JSON.parse(git('show', sha + ':package.json')).version !== tag.slice(1)) {
      throw new Error('标签与提交中的版本号不符');
    }
  }
  const { names, runner } = options ?? selection(env.PLATFORMS, env.MAC_RUNNER);
  const selected = !push && publish
    ? missingPlatforms(JSON.parse(execFileSync('gh', ['release', 'view', '-R', env.GITHUB_REPOSITORY,
      '--json', 'tagName,assets'])), tag, names)
    : names;
  const outputs = { sha, tag, publish, runner: runners[runner] };
  for (const name of platforms) outputs[name] = selected.includes(name);
  for (const [key, value] of Object.entries(outputs)) appendFileSync(env.GITHUB_OUTPUT, key + '=' + value + '\n');
  console.log(outputs);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'tag') createTag(process.argv.slice(3));
  else if (process.argv[2] === 'ci') plan(process.env);
  else throw new Error('请使用 npm run release:tag');
}
