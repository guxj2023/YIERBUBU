#!/usr/bin/env node
/**
 * 同步 YIERBUBU 的版本号到 5 个文件：
 *   package.json / package-lock.json / src-tauri/tauri.conf.json /
 *   src-tauri/Cargo.toml / src-tauri/Cargo.lock
 *
 * 用法：
 *   node scripts/bump-version.mjs                    # 修订号 +1（0.3.0 → 0.3.1）
 *   node scripts/bump-version.mjs --minor            # 次版本 +1，修订号归零（0.3.1 → 0.4.0）
 *   node scripts/bump-version.mjs --major            # 主版本 +1，其余归零（0.4.0 → 1.0.0）
 *   node scripts/bump-version.mjs --version 0.4.0    # 直接指定版本号
 *
 * 版本号遵循 SemVer 的 x.y.z（各段不能有前导 0，且 ≤ 65535，满足 Windows 安装包版本资源上限）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const MAX_PART = 65535;

function fail(message) {
  console.error(`版本号更新失败: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const args = { version: '', major: false, minor: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      console.log('用法: node scripts/bump-version.mjs [--major | --minor | --version x.y.z]');
      process.exit(0);
    } else if (arg === '--version') {
      const value = argv[i + 1];
      if (value === undefined) fail('--version 缺少取值');
      args.version = value;
      i += 1;
    } else if (arg === '--major') {
      args.major = true;
    } else if (arg === '--minor') {
      args.minor = true;
    } else {
      fail(`未知参数: ${arg}`);
    }
  }
  if (args.version && (args.major || args.minor)) fail('--version 不能和 --major / --minor 同时使用');
  if (args.major && args.minor) fail('--major 和 --minor 不能同时使用');
  return args;
}

function parseVersion(version, label) {
  const match = SEMVER_RE.exec(version);
  if (!match) fail(`${label} "${version}" 不是合法的 x.y.z（不能有前导 0）`);
  const parts = match.slice(1).map(Number);
  for (const part of parts) {
    if (part > MAX_PART) fail(`${label} "${version}" 有一段超过 ${MAX_PART}，Windows 安装包版本资源会溢出`);
  }
  return parts;
}

function nextVersion(args, currentVersion) {
  if (args.version) {
    parseVersion(args.version, '版本号');
    return args.version;
  }
  const [major, minor, patch] = parseVersion(currentVersion, '当前版本号');
  if (args.major) return `${major + 1}.0.0`;
  if (args.minor) return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

function writeJson(file, mutate) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  mutate(data);
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function replaceOnce(file, pattern, replacement, label) {
  const text = fs.readFileSync(file, 'utf8');
  if (!pattern.test(text)) fail(`在 ${label} 中找不到版本号字段`);
  fs.writeFileSync(file, text.replace(pattern, replacement), 'utf8');
}

const args = parseArgs(process.argv.slice(2));
const pkgPath = path.join(repoRoot, 'package.json');
const currentVersion = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version;
const version = nextVersion(args, currentVersion);
if (args.version && version === currentVersion) fail(`版本号已经是 ${version}`);

writeJson(pkgPath, (pkg) => {
  pkg.version = version;
});
writeJson(path.join(repoRoot, 'package-lock.json'), (lock) => {
  lock.version = version;
  if (lock.packages && lock.packages['']) lock.packages[''].version = version;
});
// 只更新顶层版本号，保留窗口和权限配置的紧凑排版。
replaceOnce(
  path.join(repoRoot, 'src-tauri', 'tauri.conf.json'),
  /^(  "version"\s*:\s*")[^"]+(")/m,
  `$1${version}$2`,
  'src-tauri/tauri.conf.json',
);
replaceOnce(
  path.join(repoRoot, 'src-tauri', 'Cargo.toml'),
  /(\[package\]\nname = "yierbubu"\nversion = ")[^"]*(")/,
  `$1${version}$2`,
  'src-tauri/Cargo.toml',
);
replaceOnce(
  path.join(repoRoot, 'src-tauri', 'Cargo.lock'),
  /(\[\[package\]\]\nname = "yierbubu"\nversion = ")[^"]*(")/,
  `$1${version}$2`,
  'src-tauri/Cargo.lock',
);

console.log(version);
