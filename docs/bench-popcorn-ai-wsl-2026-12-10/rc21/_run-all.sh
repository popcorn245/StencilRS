#!/bin/bash
set -u
export PATH=/root/.fnm:$PATH; eval "$(fnm env)"; source /root/.cargo/env
R=/root/stencilrs-bench; O=$R/docs/bench-popcorn-ai-wsl-2026-12-10/rc21
M="popcorn-ai WSL2 (NVIDIA N1X 20-core arm64, Ubuntu 26.04, 11 GiB WSL RAM; Stencil 5.0.0-rc.21)"
export CHROME=$(ls -d /root/.cache/ms-playwright/chromium-*/chrome-linux*/chrome | head -1)
echo "CHROME=$CHROME"
step(){ name=$1; dir=$2; shift 2; echo "$(date +%T) START $name (load $(cut -d' ' -f1-3 /proc/loadavg))"; (cd "$dir" && "$@") > "$O/$name.txt" 2>&1; e=$?; echo "$(date +%T) END $name exit $e"; }
step uikit-cold   $R/examples/ui-kit node bench-cold.mjs 10
step uikit-build  $R/examples/ui-kit node bench-build.mjs 5
step parity-bench $R/parity node bench.mjs 10
step ionic-bench  $R/examples/ionic node bench.mjs --out $O/benchmarks-ionic.json --machine "$M"
step ionic-bench-ssr $R/examples/ionic node bench-ssr.mjs --renders 200 --connections 8 --workers 8 --links --out $O/benchmarks-ionic-ssr.json --machine "$M"
step signals-build $R/examples/starter sh -c "npx vite build --config bench/signals/vite.stencil.config.ts && npx vite build --config bench/signals/vite.stencilrs.config.ts"
step signals-run     $R/examples/starter node bench/signals/run.mjs 21 --out $O/benchmarks-signals.json --machine "$M"
step signals-members $R/examples/starter node bench/signals/members.mjs 21 --out $O/benchmarks-signals-members.json --machine "$M"
echo ALL DONE
