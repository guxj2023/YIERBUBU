#!/usr/bin/env bash
# CI 与本机补发共用同一份签名校验和清单合并逻辑。
set -euo pipefail
fail() { echo "$*" >&2; exit 1; }
export GH_REPO=guxj2023/YIERBUBU
supplement=false
stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT
mkdir "$stage/combined" "$stage/metadata" "$stage/existing"
if [[ ${1:-} == --local-macos && $# == 4 ]]; then
  tag="$2"
  sha="$3"
  incoming="$4"
  PLATFORM=macos
  supplement=true
else
  [[ ${GITHUB_ACTIONS:-} == true && "${GITHUB_REPOSITORY:?}" == "$GH_REPO" ]] || exit 1
  tag="${RELEASE_TAG:?}"
  sha="${RELEASE_SHA:?}"
  incoming="$stage/incoming"
  if [[ "$GITHUB_EVENT_NAME" == workflow_dispatch && "$GITHUB_REF" == refs/heads/feat/companion ]]; then
    supplement=true
  else
    [[ "$GITHUB_EVENT_NAME" == push && "$GITHUB_REF" == "refs/tags/$tag" && "$GITHUB_SHA" == "$sha" ]] || exit 1
  fi
fi
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ && "$sha" =~ ^[0-9a-f]{40}$ ]] || fail '标签或提交无效'
version="${tag#v}"
if [[ ${1:-} == --local-macos ]]; then
  # 本机不向工作仓库 fetch，避免改变当前分支的浅克隆边界。
  remote="$(git ls-remote --exit-code origin "refs/tags/$tag" "refs/tags/$tag^{}" |
    awk '$2 ~ /\^\{\}$/ {commit=$1} {tag=$1} END {print commit ? commit : tag}')"
  [[ "$remote" == "$sha" && "$(git rev-parse "refs/tags/$tag^{commit}")" == "$sha" ]] || fail '标签已变动'
else
  git fetch --no-tags --depth=1 origin "refs/tags/$tag"
  [[ "$(git rev-parse 'FETCH_HEAD^{commit}')" == "$sha" ]] || fail '标签已变动'
  case "$PLATFORM" in
    windows) artifact=yierbubu-windows-x64-nsis ;;
    macos) artifact=yierbubu-macos-universal-dmg ;;
    linux) artifact=yierbubu-ubuntu-22.04-amd64-deb ;;
    *) exit 1 ;;
  esac
  gh run download "$GITHUB_RUN_ID" -n "$artifact" -D "$incoming"
fi

if [[ "$supplement" == true ]]; then
  [[ "$(gh release view --json tagName --jq .tagName)" == "$tag" ]] || fail '只能补发当前最新版'
fi
create_release=false
if ! assets="$(gh release view "$tag" --json assets --jq '.assets[].name' 2>"$stage/view-error")"; then
  [[ "$supplement" == false ]] && grep -qi 'release not found' "$stage/view-error" || { cat "$stage/view-error" >&2; exit 1; }
  create_release=true
fi
minimum=''
if grep -Fxq latest.json <<< "$assets"; then
  gh release download "$tag" -p latest.json -D "$stage"
  jq -e --arg version "$version" '.version == $version' "$stage/latest.json" >/dev/null
  jq -er .notes "$stage/latest.json" > "$stage/notes"
  minimum="$(jq -r '.minSupportedVersion // empty' "$stage/latest.json")"
else
  [[ "$supplement" == false ]] || fail '当前版本缺少更新清单'
  git log -1 --format=%b "$sha" > "$stage/notes"
  minimum="$(sed -n 's/^[Mm]in-[Ss]upported:[[:space:]]*//p' "$stage/notes" | head -n 1)"
  sed -i.bak '/^[Mm]in-[Ss]upported:/d' "$stage/notes"
fi
node scripts/check-release-notes.mjs "$stage/notes"
git show "$sha:src-tauri/tauri.conf.json" | jq -er .plugins.updater.pubkey | base64 --decode > "$stage/pubkey"
# Only upload explicitly named files after validating the checksum and updater signature.
upload=()
for target in windows macos linux; do
  case "$target" in
    windows) installer="YIERBUBU_${version}_x64-setup.exe"; update="$installer" ;;
    macos) installer="YIERBUBU_${version}_universal.dmg"; update="${installer%.dmg}.app.tar.gz" ;;
    linux) installer="YIERBUBU_${version}_amd64.deb"; update="$installer" ;;
  esac
  sum="SHA256SUMS-$target.txt"
  if [[ "$target" == "$PLATFORM" ]]; then
    cd "$incoming"
    files=("$installer" "$sum" "$update.sig")
    if [[ "$installer" != "$update" ]]; then files+=("$update"); fi
    for file in "${files[@]}"; do
      [[ -s "$file" ]] || fail "缺少发布文件：$file"
      if grep -Fxq "$file" <<< "$assets"; then
        # 补发只能在原 Actions 作业重试时复用文件。新构建或本机上传不能覆盖。
        if [[ "$supplement" == true && ( ${1:-} == --local-macos || ${GITHUB_RUN_ATTEMPT:-1} -le 1 ) ]]; then
          fail "已有发布文件，请在原工作流中重试发布：$file"
        fi
        gh release download "$tag" -p "$file" -D "$stage/existing"
        cmp -s "$file" "$stage/existing/$file" || fail "已发布文件内容不同：$file"
      else
        upload+=("$PWD/$file")
      fi
    done
    expected="$(tr -d '\r' < "$sum" | awk -v f="$installer" '$2==f || $2=="./"f {print $1}')"
    [[ "$expected" == "$(shasum -a 256 "$installer" | cut -d' ' -f1)" ]] || fail "校验和不符：$installer"
    cp "$update" "$update.sig" "$stage/combined/"
    cd - >/dev/null
  elif grep -Fxq "$update" <<< "$assets" && grep -Fxq "$installer" <<< "$assets" &&
       grep -Fxq "$sum" <<< "$assets" && grep -Fxq "$update.sig" <<< "$assets"; then
    gh release download "$tag" -p "$update" -p "$update.sig" -D "$stage/combined"
  else
    continue
  fi
  base64 --decode < "$stage/combined/$update.sig" > "$stage/signature"
  minisign -V -p "$stage/pubkey" -m "$stage/combined/$update" -x "$stage/signature"
  grep '^trusted comment:' "$stage/signature" | tr '\t' '\n' | grep -Fxq "version:$version"
done
node scripts/generate-updater-manifests.mjs --dir "$stage/combined" --out "$stage/metadata" \
  --version "$version" --github-repo "$GH_REPO" --notes-file "$stage/notes" --min-supported "$minimum" --allow-partial
if [[ -s "$stage/latest.json" ]]; then
  # 补发不得使已发布平台消失或更换其 URL、签名。
  jq -e --slurpfile old "$stage/latest.json" '
    .platforms as $new | $old[0].platforms | to_entries | all(.[]; $new[.key] == .value)
  ' "$stage/metadata/latest.json" >/dev/null || fail '已有平台与合并清单不符'
fi
if [[ "$create_release" == true ]]; then
  gh release create "$tag" --draft --verify-tag --title "$tag" --notes-file "$stage/notes"
fi
if [[ "$supplement" == true ]]; then
  [[ "$(gh release view "$tag" --json assets --jq '.assets[].name')" == "$assets" ]] || fail '版本文件已变化，请重新核对'
fi
if [[ -n "${upload[0]:-}" ]]; then
  gh release upload "$tag" "${upload[@]}"
fi
gh release upload "$tag" "$stage/metadata/latest-gitcode.json" "$stage/metadata/latest.json" --clobber
if [[ "$supplement" == false ]]; then
  gh release edit "$tag" --notes-file "$stage/notes" --draft=false
fi
