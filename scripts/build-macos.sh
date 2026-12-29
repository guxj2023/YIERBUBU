#!/usr/bin/env bash
# 在原标签的干净源码目录运行。本机和 Actions 共用签名、架构及文件名校验。
set -euo pipefail
fail() { echo "$*" >&2; exit 1; }
tag=${1:-}
out=${2:-}
[[ $# == 2 && "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ && "$out" == /* ]] ||
  fail '用法：bash scripts/build-macos.sh vX.Y.Z /absolute/output'
[[ ! -e "$out" && ! -L "$out" ]] || fail "产物目录已存在：$out"
[[ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ]] || fail '缺少更新签名密钥'
node scripts/check-versions.mjs --tag "$tag"

version=${tag#v}
name="YIERBUBU_${version}_universal"
export APPLE_SIGNING_IDENTITY='YIERBUBU Dev'
export CARGO_TARGET_DIR="$PWD/src-tauri/target"
bundle="$CARGO_TARGET_DIR/universal-apple-darwin/release/bundle"
app="$bundle/macos/YIERBUBU.app"
if [[ "${GITHUB_ACTIONS:-}" == true && -d "$bundle" ]]; then
  # 依赖缓存可以复用，安装包必须由本次构建生成。
  mv "$bundle" "$RUNNER_TEMP/previous-macos-bundle"
fi
[[ ! -e "$bundle" ]] || fail '检测到已有应用，请使用干净的构建目录'
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  security unlock-keychain -p yierbubu-ci "$RUNNER_TEMP/yierbubu-signing.keychain-db"
fi
npm run tauri:build -- --target universal-apple-darwin --bundles app \
  --config src-tauri/tauri.updater.conf.json -- --locked
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD

lipo "$app/Contents/MacOS/yierbubu" -verify_arch arm64 x86_64
[[ "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" == "$version" ]] ||
  fail '应用版本与标签不一致'
codesign --verify --deep --strict --verbose=2 "$app"
identity="$(codesign -dvvv "$app" 2>&1)"
grep -Fxq "Authority=$APPLE_SIGNING_IDENTITY" <<< "$identity" || fail '应用签名证书不匹配'
grep -Fxq 'Identifier=local.yierbubu.desktop' <<< "$identity" || fail '应用标识不匹配'

[[ -s "$app.tar.gz" && -s "$app.tar.gz.sig" ]] || fail '缺少自动更新包或签名'
base64 --decode < "$app.tar.gz.sig" > "$bundle/signature"
grep '^trusted comment:' "$bundle/signature" | tr '\t' '\n' | grep -Fxq "version:$version" ||
  fail '更新签名版本与标签不一致'
if command -v minisign >/dev/null; then
  node -p "require('./src-tauri/tauri.conf.json').plugins.updater.pubkey" | base64 --decode > "$bundle/pubkey"
  minisign -V -p "$bundle/pubkey" -m "$app.tar.gz" -x "$bundle/signature"
else
  echo '当前环境没有 minisign，上传前仍须通过发布器验签。' >&2
fi

# hdiutil 偶尔因卷占用失败，沿用一次重试。
bundle_dmg() { ./node_modules/.bin/tauri bundle --bundles dmg --target universal-apple-darwin; }
bundle_dmg || bundle_dmg
[[ -s "$bundle/dmg/$name.dmg" ]] || fail '未找到对应版本的通用 DMG'
mkdir "$out"
cp "$bundle/dmg/$name.dmg" "$out/"
cp "$app.tar.gz" "$out/$name.app.tar.gz"
cp "$app.tar.gz.sig" "$out/$name.app.tar.gz.sig"
cd "$out"
shasum -a 256 "$name.dmg" > SHA256SUMS-macos.txt
shasum -a 256 -c SHA256SUMS-macos.txt
