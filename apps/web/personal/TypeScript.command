#!/bin/zsh
set -eu
cd "${0:A:h}/../../.."
tools="$(git rev-parse --path-format=absolute --git-common-dir)/tools/node_modules/.bin"
export PATH="$tools:$PATH"
if (( $# == 0 )); then
  folder=$(osascript -e 'POSIX path of (choose folder with prompt "Enable TypeScript navigation for a trusted workspace")')
  set -- "$folder"
fi
exec node apps/web/personal/types.mjs "$@"
