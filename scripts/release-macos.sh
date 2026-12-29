#!/usr/bin/env bash
# 默认只构建。补发也从原标签重新生成，不读取旧安装包。
set -euo pipefail
fail() { echo "$*" >&2; exit 1; }
tag=${1:-}
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ && ( $# == 1 || ( $# == 2 && "$2" == --publish ) ) ]] ||
  fail '用法：npm run release:macos -- vX.Y.Z [--publish]'
[[ "$(uname -s)" == Darwin ]] || fail '本机构建需要 macOS'
cd "$(dirname "$0")/.."
root="$PWD"
out="$root/release-macos-$tag"
if [[ ${2:-} == --publish ]]; then
  for tool in gh jq minisign; do command -v "$tool" >/dev/null || fail "补发需要 $tool"; done
  gh auth status --hostname github.com >/dev/null
else
  [[ ! -e "$out" && ! -L "$out" ]] || fail "产物目录已存在：$out"
fi

# rebase 后旧标签可能已不在分支历史上，直接比对远端指向的提交。
case "$(git remote get-url origin)" in
  git@github.com:guxj2023/YIERBUBU.git|https://github.com/guxj2023/YIERBUBU.git) ;;
  *) fail 'origin 必须指向 guxj2023/YIERBUBU' ;;
esac
ref="refs/tags/$tag"
sha="$(git rev-parse --verify "$ref^{commit}")"
remote="$(git ls-remote --exit-code origin "$ref" "$ref^{}" |
  awk -v ref="$ref" '$2 == ref {tag=$1} $2 == ref "^{}" {commit=$1} END {print commit ? commit : tag}')"
[[ "$sha" == "$remote" ]] || fail '本地与远端标签提交不一致'
key_path="${TAURI_SIGNING_PRIVATE_KEY_PATH:-$HOME/.tauri/yierbubu-fork.key}"
[[ "$key_path" == /* ]] || key_path="$root/$key_path"
[[ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" || -r "$key_path" ]] || fail '缺少更新签名密钥'

scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
[[ ${2:-} != --publish ]] || out="$scratch/release-assets"
mkdir "$scratch/src"
git archive "$sha" | tar -xf - -C "$scratch/src"
(
  cd "$scratch/src"
  unset GH_TOKEN GITHUB_TOKEN TAURI_SIGNING_PRIVATE_KEY_PATH
  unset TAURI_PRIVATE_KEY TAURI_PRIVATE_KEY_PATH TAURI_KEY_PASSWORD APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD
  (unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD; npm ci)
  export TAURI_SIGNING_PRIVATE_KEY="${TAURI_SIGNING_PRIVATE_KEY:-$key_path}"
  bash "$root/scripts/build-macos.sh" "$tag" "$out"
)
if [[ ${2:-} == --publish ]]; then
  unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD TAURI_SIGNING_PRIVATE_KEY_PATH
  bash scripts/publish-platform.sh --local-macos "$tag" "$sha" "$out"
else
  echo "已构建 $tag（$sha）：$out"
fi
