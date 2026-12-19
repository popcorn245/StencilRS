#!/usr/bin/env bash
# The Node test suite (test/**/*.test.js, written for node:test) under Bun: `bun test` runs every file it is given in one
# process, while the suite counts on node --test's process per file (DOM globals, module state, "TypeScript was never
# loaded"), so each file gets a `bun test` of its own here. Needs the native binding (npm run build:native).
#
#   bash scripts/test-bun.sh                 # every file
#   bash scripts/test-bun.sh test/ssr*.js    # some
#
# BUN (default: bun on PATH) picks the binary. Exits 1 if any file fails, after running them all.
set -uo pipefail
cd "$(dirname "$0")/.."
BUN="${BUN:-bun}"
files=("$@")
[ ${#files[@]} -eq 0 ] && files=(test/*.test.js)
echo "bun $("$BUN" --version), ${#files[@]} files"
failed=()
for f in "${files[@]}"; do
  if ! out=$("$BUN" test "./$f" --timeout 120000 2>&1); then
    failed+=("$f")
    printf '%s\n' "$out"
  fi
  printf '%-48s %s\n' "$f" "$(printf '%s\n' "$out" | grep -E '^ *[0-9]+ (pass|fail|skip)$' | tr -s ' \n' ' ')"
done
if [ ${#failed[@]} -gt 0 ]; then
  echo "failed: ${failed[*]}"
  exit 1
fi
