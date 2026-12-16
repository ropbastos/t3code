#!/bin/zsh
# Build a candidate next to this checkout. Leave the live folder and published branch alone.
set -eu
cd "${0:A:h}/../../.."
root=$PWD
tools="$(git rev-parse --path-format=absolute --git-common-dir)/tools/node_modules/.bin"
export PATH="$tools:$PATH"
app=${T3_APP:-"/Applications/T3 Code (Beta).app"}
version=$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")
tag="v$version"
git check-ref-format "refs/tags/$tag"
if git merge-base --is-ancestor "$tag" HEAD 2>/dev/null; then
  echo "Already based on $tag."
  exit 0
fi
if [[ -n "$(git status --porcelain)" ]]; then
  echo "Commit or set aside local changes before preparing a new build." >&2
  exit 1
fi
git fetch --no-tags upstream "refs/tags/$tag:refs/tags/$tag"
base=$(git describe --tags --match 'v[0-9]*' --abbrev=0 --first-parent)
git merge-base --is-ancestor "$base" "$tag" || { echo "Inspect diverging releases first."; exit 1; }
candidate="$root-$tag"
git worktree add -b "personal-$tag" "$candidate" HEAD
cd "$candidate"
echo "Candidate checkout: $candidate"
git rebase --onto "$tag" "$base"
vp i --frozen-lockfile
vp run check:changed "$tag"
cd apps/web
vp build
echo "Candidate ready. Use View → Use Custom Frontend… and select $PWD/dist."
echo "Launch TypeScript.command from the candidate if using the local helper."
