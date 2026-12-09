#!/bin/bash
# Interleaved `stencil build` timings: @stencil/sass (IONIC_STENCIL_SASS=stock) vs the harness's shared-compiler plugin
# (config/stencil-sass.ts, the default). Prints wall time, an output hash (docs.json's timestamp and css/ left out) and
# the log length (the stock plugin prints Ionic's Sass deprecations).
#   spike/sass/stencil-ab.sh <rounds> [stencil|ssr]
cd "$(dirname "$0")/../.."
target=${2:-stencil}
out=$([ "$target" = ssr ] && echo dist/hydrate-stencil || echo dist-stencil)
for r in $(seq 1 "$1"); do
  for v in stock shared; do
    s=$(date +%s.%N)
    IONIC_STENCIL_SASS=$v node scripts/build.mjs "$target" >/dev/null 2>&1; code=$?
    e=$(date +%s.%N)
    h=$(cd "$out" && find . -type f ! -path './css/*' ! -name docs.json | sort | xargs sha1sum | sha1sum | cut -c1-8)
    printf '%s round %s %-7s exit %s  %6.1f s  out %s  log lines %s\n' "$target" "$r" "$v" "$code" "$(echo "$e - $s" | bc)" "$h" "$(wc -l < "logs/$target.log")"
  done
done
