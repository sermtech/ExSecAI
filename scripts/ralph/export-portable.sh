#!/usr/bin/env bash
# Build a standalone ralph bundle (engine + exsecai-ralph skill) as a tar, from
# the COMMITTED tree (git archive), so a copy on another machine is always a
# known commit and never a half-edited working tree. The receiving machine runs
# `npm install` in the extracted folder and needs only node and git.
#
# What ralph needs outside scripts/ralph is exactly three stdlib-only helpers in
# scripts/core and two npm packages, pinned here to the versions this repo runs:
# tsx, and the pi SDK that PiAdapter loads from <root>/node_modules.
#
# Usage: bash scripts/ralph/export-portable.sh <out.tar>
set -euo pipefail
out=${1:?usage: export-portable.sh <out.tar>}
out=$(cd "$(dirname "$out")" && pwd)/$(basename "$out")
root=$(git rev-parse --show-toplevel)
cd "$root"

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
git archive HEAD scripts/ralph scripts/core/agent-role.js scripts/core/data-root.js \
  scripts/core/spawn-utils.js .pi/skills/exsecai-ralph | tar -x -C "$stage"

tsx=$(node -p "require('./node_modules/tsx/package.json').version")
pi=$(node -p "require('./node_modules/@mariozechner/pi-coding-agent/package.json').version")
cat > "$stage/package.json" <<EOF
{
  "name": "ralph-portable",
  "private": true,
  "type": "module",
  "dependencies": {
    "tsx": "$tsx",
    "@mariozechner/pi-coding-agent": "$pi"
  }
}
EOF
git rev-parse --short HEAD > "$stage/BUNDLE-VERSION"

tar -C "$stage" -cf "$out" .
echo "bundle: $out (commit $(cat "$stage/BUNDLE-VERSION"), tsx $tsx, pi SDK $pi)"
