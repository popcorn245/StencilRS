set -u
R=/j/apps/@popcorn245/stencilrs-bench; O=$R/bench-out
step(){ name=$1; dir=$2; shift 2; echo "$(date +%T) START $name (load $(wsl.exe -d Ubuntu -- cut -d' ' -f1-3 /proc/loadavg))"; (cd "$dir" && "$@") > "$O/$name.txt" 2>&1; e=$?; echo "$(date +%T) END $name exit $e"; }
step uikit-cold   $R/examples/ui-kit node bench-cold.mjs 10 --write
step uikit-build  $R/examples/ui-kit node bench-build.mjs 5
step parity-bench $R/parity node bench.mjs 10
step ionic-bench  $R/examples/ionic node bench.mjs
step ionic-bench-ssr $R/examples/ionic node bench-ssr.mjs --renders 200 --connections 8 --workers 8 --links
export CHROME='C:\Users\popco\AppData\Local\ms-playwright\chromium-1248\chrome-win64\chrome.exe'
step signals-build $R/examples/starter sh -c "npx vite build --config bench/signals/vite.stencil.config.ts && npx vite build --config bench/signals/vite.stencilrs.config.ts"
step signals-run     $R/examples/starter node bench/signals/run.mjs 21 --out ../../site/data/benchmarks-signals.json
step signals-members $R/examples/starter node bench/signals/members.mjs 21 --out ../../site/data/benchmarks-signals-members.json
echo ALL DONE
