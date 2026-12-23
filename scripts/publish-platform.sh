#!/usr/bin/env bash
# Run only in the serialized GitHub publisher. Each job uploads its own binaries
# and rebuilds the combined manifest from signed files on the same tag.
set -euo pipefail
repo="${GITHUB_REPOSITORY:?}"
run="${GITHUB_RUN_ID:?}"
if [[ "$GITHUB_REF_TYPE" == tag ]]; then
  tag="$GITHUB_REF_NAME"
  sha="$GITHUB_SHA"
else
  [[ "$GITHUB_REF" == refs/heads/feat/companion && "$PLATFORM" == windows ]]
  subject="${HEAD_MESSAGE%%$'\n'*}"
  run="${subject#release(windows): recover run }"
  [[ "$run" =~ ^[0-9]+$ && "$subject" == "release(windows): recover run $run" ]]
  metadata="$(gh api "repos/$repo/actions/runs/$run")"
  jq -e --arg repo "$repo" '.event == "push" and .path == ".github/workflows/release.yml" and .head_repository.full_name == $repo' <<< "$metadata" >/dev/null
  tag="$(jq -r .head_branch <<< "$metadata")"
  sha="$(jq -r .head_sha <<< "$metadata")"
fi
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
version="${tag#v}"
git fetch --no-tags --depth=1 origin "refs/tags/$tag"
[[ "$(git rev-parse 'FETCH_HEAD^{commit}')" == "$sha" ]]
stage="$(mktemp -d)"
mkdir "$stage/incoming" "$stage/combined" "$stage/metadata"
case "$PLATFORM" in
  windows) artifact=yierbubu-windows-x64-nsis ;;
  macos) artifact=yierbubu-macos-universal-dmg ;;
  linux) artifact=yierbubu-ubuntu-22.04-amd64-deb ;;
  *) exit 1 ;;
esac
gh run download "$run" -n "$artifact" -D "$stage/incoming"
if [[ -n "${RELEASE_NOTES:-}" ]]; then
  printf '%s\n' "$RELEASE_NOTES" > "$stage/notes"
else
  git log -1 --format=%b "$sha" > "$stage/notes"
  if ! grep -q '[^[:space:]]' "$stage/notes"; then git log -1 --format=%s "$sha" > "$stage/notes"; fi
fi
node scripts/check-release-notes.mjs "$stage/notes"
git show "$sha:src-tauri/tauri.conf.json" | jq -er .plugins.updater.pubkey | base64 -d > "$stage/pubkey"
if ! assets="$(gh release view "$tag" --json assets --jq '.assets[].name' 2>"$stage/view-error")"; then
  grep -qi 'release not found' "$stage/view-error" || { cat "$stage/view-error" >&2; exit 1; }
fi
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
    cd "$stage/incoming"
    [[ "$(tr -d '\r' < "$sum" | awk -v f="$installer" '$2==f || $2=="./"f {print $1}')" == "$(sha256sum "$installer" | cut -d' ' -f1)" ]]
    upload+=("$PWD/$installer" "$PWD/$sum" "$PWD/$update.sig")
    if [[ "$installer" != "$update" ]]; then upload+=("$PWD/$update"); fi
    cp "$update" "$update.sig" "$stage/combined/"
    cd - >/dev/null
  elif grep -Fxq "$update" <<< "$assets"; then
    gh release download "$tag" -p "$update" -p "$update.sig" -D "$stage/combined"
  else
    continue
  fi
  base64 -d < "$stage/combined/$update.sig" > "$stage/signature"
  minisign -V -p "$stage/pubkey" -m "$stage/combined/$update" -x "$stage/signature"
  grep '^trusted comment:' "$stage/signature" | tr '\t' '\n' | grep -Fxq "version:$version"
done
minimum="${MIN_SUPPORTED:-}"
if [[ -z "$minimum" ]]; then
  minimum="$(sed -n 's/^[Mm]in-[Ss]upported:[[:space:]]*//p' "$stage/notes" | head -n 1)"
fi
node scripts/generate-updater-manifests.mjs --dir "$stage/combined" --out "$stage/metadata" \
  --version "$version" --github-repo "$repo" --notes-file "$stage/notes" --min-supported "$minimum" --allow-partial
if ! gh release view "$tag" >/dev/null 2>&1; then
  gh release create "$tag" --draft --verify-tag --title "$tag" --notes-file "$stage/notes"
fi
gh release upload "$tag" "${upload[@]}" --clobber
gh release upload "$tag" "$stage/metadata/latest-gitcode.json" "$stage/metadata/latest.json" --clobber
gh release edit "$tag" --notes-file "$stage/notes" --draft=false
