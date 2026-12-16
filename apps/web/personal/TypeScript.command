#!/bin/zsh
set -eu
cd "${0:A:h}/../../.."
tools="$(git rev-parse --path-format=absolute --git-common-dir)/tools/node_modules/.bin"
export PATH="$tools:$PATH"
if (( $# == 0 )); then
  set -- --t3-workspace
fi
exec node apps/web/personal/types.mjs "$@"
