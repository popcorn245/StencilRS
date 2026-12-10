---
title: "Benchmarks"
description: "Per-file compile, a production Vite build and a full stencil build, stencilrs against Stencil v5."
---

<script setup>
import { data } from './data/site.data'
import { data as ionic } from './data/ionic-bench.data'
import { data as chartData } from './data/charts.data'
import { data as ssr } from './data/ionic-ssr.data'
import { format } from './data/charts'
const b = data.bench
const c = chartData.charts
const bar = (id, who) => c[id].bars.find((x) => x.id === who).median
const editRs = format('s', bar('ionic-edit-rebuild', 'stencilrs'))
const editS5 = format('s', bar('ionic-edit-rebuild', 'stencil5'))
const d = data.derived
const ms = (v) => `${v.toLocaleString('en-US')} ms`
const transpile = b.transpile.rows.map((r) => [r.compiler, ms(r.coldMs), ms(r.medianMs), `${r.perFileUs.toLocaleString('en-US')} µs`])
const vite = b.viteBuild.rows.map((r) => [r.compiler, ms(r.firstMs), ms(r.warmMedianMs)])
const full = b.stencilBuild.rows.map((r) => [r.compiler, ms(r.buildFinishedMedianMs), ms(r.wallMedianMs)])
const sb = b.stencilBuild.stencilrsFiles
const range = (r) => (r ? `${r[0].toLocaleString('en-US')} to ${r[1].toLocaleString('en-US')} ms` : '')
const coldRows = (b.coldBuild?.rows ?? []).map((r, i) => [r.compiler, ms(r.wallMedianMs), range(r.wallSpreadMs), b.coldDev ? ms(b.coldDev.rows[i].firstResponseMedianMs) : 'n/a', b.coldDev ? range(b.coldDev.rows[i].firstResponseSpreadMs) : ''])

const io = ionic
const order = Object.keys(io.rows)
const sec = (v) => (v == null ? 'n/a' : `${(v / 1000).toFixed(v >= 10000 ? 1 : 2)} s`)
const msf = (v) => (v == null ? 'n/a' : `${Math.round(v).toLocaleString('en-US')} ms`)
const cell = (m, row, f) => {
  const r = io.metrics[m]?.rows[row]
  return r ? `${f(r.median)} (${f(r.min)} to ${f(r.max)})` : 'n/a'
}
const ionicHead = ['Measurement', ...order.map((r) => io.rows[r])]
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`
const ionicOut = [
  ['Files', ...order.map((r) => io.output[r]?.files ?? 'n/a')],
  ['Raw', ...order.map((r) => (io.output[r] ? mb(io.output[r].rawBytes) : 'n/a'))],
  ['Gzip (text files each)', ...order.map((r) => (io.output[r] ? mb(io.output[r].gzipBytes) : 'n/a'))],
  ['JavaScript, raw / gzip', ...order.map((r) => (io.output[r] ? `${mb(io.output[r].js.rawBytes)} / ${mb(io.output[r].js.gzipBytes)}` : 'n/a'))],
]

const med = (m, row) => io.metrics[m]?.rows[row]?.median ?? null
const times = (a, b) => (a == null || b == null ? 'n/a' : `${(a / b).toFixed(1)}×`)
const lfHead = ['Row', 'Cold build', 'Warm rebuild', 'Cold: Stencil 5 (full) ÷ row', 'Cold: Stencil 5 standalone ÷ row']
const lfRows = ['stencil', 'stencil-standalone', 'stencilrs', 'stencilrs+check'].filter((r) => io.rows[r]).map((r) => [
  io.rows[r], cell('coldBuild', r, sec), cell('warmBuild', r, sec),
  times(med('coldBuild', 'stencil'), med('coldBuild', r)), times(med('coldBuild', 'stencil-standalone'), med('coldBuild', r)),
])
const lf = { cold: times(med('coldBuild', 'stencil-standalone'), med('coldBuild', 'stencilrs+check')), warm: times(med('warmBuild', 'stencil-standalone'), med('warmBuild', 'stencilrs+check')), headline: times(med('coldBuild', 'stencil'), med('coldBuild', 'stencilrs')) }
// The two like-for-like rows come from a later run than the first three; until the data has them, their sections are not drawn.
const hasLf = !!(io.rows['stencil-standalone'] && io.rows['stencilrs+check'] && io.metrics.coldBuild?.rows['stencil-standalone'] && io.metrics.coldBuild?.rows['stencilrs+check'])
const checkHead = ['Type check of migrated/', 'Median (min to max)']
const checkRows = [
  ['tsgo --noEmit alone', cell('typecheck', 'tsgo', sec)],
  ['tsc --noEmit alone', cell('typecheck', 'tsc', sec)],
  ['tsgo inside the stencilrs+check run (from the file being written to the verdict)', cell('coldBuildCheckTypecheck', 'stencilrs+check', sec)],
  ['when tsgo could start (components.d.ts written), from the build start', cell('coldBuildCheckStart', 'stencilrs+check', sec)],
  ['the vite build with dts: true inside that run', cell('coldBuildCheckVite', 'stencilrs+check', sec)],
]

// SSR (examples/ionic/bench-ssr.mjs). One run per row; `ssr.preview` marks container data that a quiet-machine run replaces.
const ssrKeys = ['stencilrs', 'stencil5', 'ionic-published'].filter((k) => ssr.timing[k])
const ssrName = { stencilrs: 'stencilrs', stencil5: 'Stencil 5', 'ionic-published': 'Ionic published (Stencil 4)' }
const ssrMode = { 'declarative-shadow-dom': 'dsd', scoped: 'scoped' }
const f1 = (v) => (v == null ? 'n/a' : v < 10 ? v.toFixed(2) : v.toFixed(1))
const ssrHead = ['Page / mode', ...ssrKeys.map((k) => ssrName[k]), 'HTML, KB (stencilrs)']
const ssrRender = ssr.config.modes.flatMap((mode) => ssr.config.pages.map((page) => [
  `${page} / ${ssrMode[mode] ?? mode}`,
  ...ssrKeys.map((k) => { const r = ssr.timing[k].results[`${page}.${mode}`]; return `${f1(r.medianMs)} (p95 ${f1(r.p95Ms)})` }),
  Math.round(ssr.timing.stencilrs.results[`${page}.${mode}`].htmlBytes / 1024).toLocaleString('en-US'),
]))
const ssrExpressHead = ['Mode', ...ssrKeys.map((k) => `${ssrName[k]}: req/s (p99)`)]
const ssrExpress = ssr.config.express ? ssr.config.modes.map((mode) => [ssrMode[mode] ?? mode, ...ssrKeys.map((k) => { const t = ssr.throughput[k][mode]; return `${t.reqPerSec.toFixed(1)} (${Math.round(t.p99Ms)} ms)` })]) : []
const ssrColdHead = ['Row', 'Module load', 'First render', 'RSS after', 'Peak RSS']
const ssrCold = ssrKeys.map((k) => { const t = ssr.timing[k]; return [ssrName[k], `${f1(t.loadMs)} ms`, `${f1(t.firstRenderMs)} ms`, `${Math.round(t.rssMb)} MiB`, `${Math.round(t.peakRssMb)} MiB`] })
const ssrMed = (page, mode, k) => ssr.timing[k].results[`${page}.${mode}`].medianMs
const ssrX = (a, b) => `${(a / b).toFixed(1)}×`
const ssrEqual = ssr.equal ? 'it was, on all ' + ssr.comparisons + ' combinations' : 'it was not: see the JSON'
const L = 'list-50', DSD = 'declarative-shadow-dom'

// Signals (examples/starter/bench/signals): one page per runtime, 1,000 cells, Chromium.
import sig from './data/benchmarks-signals.json'
import mem from './data/benchmarks-signals-members.json'
const sm = (c) => (c ? `${c.summary.median}` : 'n/a')
const sigHead = ['Case', 'Stencil runtime', 'stencilrs', 'Stencil, first change', 'stencilrs, first change', 'Create 1,000: Stencil', 'Create 1,000: stencilrs']
const sigRows = sig.rows.map((r) => [r.name, sm(r.stencil?.warm), sm(r.stencilrs?.warm), sm(r.stencil?.first), sm(r.stencilrs?.first), sm(r.stencil?.create), sm(r.stencilrs?.create)])
const memHead = ['Scope', 'Kind', 'Stencil runtime: work (shown)', 'stencilrs: work (shown)']
const ws = (x) => (x ? `${x.work.summary.median} (${x.shown.summary.median})` : 'n/a')
const memRows = mem.rows.map((r) => [r.scope, r.kind, ws(r.stencil), ws(r.stencilrs)])
</script>

# Benchmarks

Two sets of numbers: the ui-kit (a small library, measured on the maintainer's machine) and [Ionic](#ionic-one-source-three-compilers) (94 components, measured on a quiet desktop).

Measured {{ b.date }} on {{ b.machine }}. Stencil {{ b.versions.stencil }} (TypeScript {{ b.versions.typescript }}),
Vite {{ b.versions.vite }}, oxc {{ b.versions.oxc }}, Rust {{ b.versions.rust }}.

Every chart on this page is drawn when the site is built, from `storybook/docs/data/benchmarks.json` (the ui-kit) and `site/data/benchmarks-ionic.json` (Ionic), and each has its data table under it. Bars are medians, whiskers are min to max where the data has them, and lower is better in all of them.

## Compile: per file

{{ b.transpile.what }}: {{ b.transpile.files }} files ({{ b.transpile.kib }} KiB), the parity corpus.
Same inputs, same output contract, so this is the compiler alone.

<div class="chart-grid one"><BenchChart :chart="c['uikit-transpile']" /></div>

<details class="chart-table"><summary>Table: cold, warm median and per file, all four rows</summary>

<DataTable :head="['Compiler', 'Cold', 'Warm median', 'Per file']" :rows="transpile" highlight="stencilrs" />

</details>

**stencilrs: {{ b.transpile.speedup }} faster.** Source maps are on in the headline rows for both
compilers (each writes them by default, as `@stencil/unplugin` asks); the no-map rows are for
reference. `node parity/bench.mjs` times both compilers both ways.

## Build: the whole ui-kit through Vite

{{ b.viteBuild.what }}. Everything else in the build is identical: Rolldown bundling, CSS,
minification. Only the component compiler changes.

<div class="chart-grid one"><BenchChart :chart="c['uikit-vite-build']" /></div>

<details class="chart-table"><summary>Table: first build and warm median</summary>

<DataTable :head="['Compiler', 'First build', 'Warm median']" :rows="vite" highlight="stencilrs" />

</details>

**stencilrs: {{ b.viteBuild.speedup }} faster**, end to end, source maps on.

## Build: a full `stencil build`, stencilrs swapped in

{{ b.stencilBuild.what }}. Both rows run the same Stencil v5 CLI and config, alternating. In the
stencilrs row, Stencil's per-bundle component transform (the `ts.transpileModule` pass inside its
bundler) is replaced with stencilrs' `transpile()` for the standalone and lazy bundles, with source maps on
(its default; Stencil keeps its own config default): {{ sb.standalone.stencilrs }} and {{ sb.lazy.stencilrs }} files
respectively, {{ sb.standalone.fallback + sb.lazy.fallback }} falling back to Stencil.

<div class="chart-grid one"><BenchChart :chart="c['uikit-stencil-build']" /></div>

<details class="chart-table"><summary>Table: build finished and wall time</summary>

<DataTable :head="['Compiler', 'Build finished', 'Wall (incl. CLI start)']" :rows="full" highlight="stencilrs" />

</details>

**With stencilrs: {{ b.stencilBuild.speedup }} faster.** The gain is modest on purpose: only the component transform changes.
Stencil still runs its type-checked TypeScript pass over every file, processes the CSS, bundles the three
output targets and writes docs-json, and those dominate the build. This is a benchmark patch of a
throwaway copy of `@stencil/core` (`examples/ui-kit/bench-stencil-build.mjs`), not something stencilrs ships.

## Cold start: a fresh process

The warm numbers above load the compiler once and time the rest. A real start pays for the load too: TypeScript
for Stencil, the native module for stencilrs. These rows spawn a new `node` for every sample, with Vite's cache
emptied first, and alternate the two compilers (`examples/ui-kit/bench-cold.mjs`).

<div v-if="b.coldBuild?.preview || b.coldDev?.preview" class="warning custom-block"><p class="custom-block-title">Preview numbers</p>
<p>Measured on {{ (b.coldBuild ?? b.coldDev).machine }} (load average {{ (b.coldBuild ?? b.coldDev).loadavgAtStart.join(' / ') }} at the start){{ (b.coldBuild ?? b.coldDev).note ? `: ${(b.coldBuild ?? b.coldDev).note}` : '' }}.
Expect noise: read the min to max ranges, not just the medians. A run on the reference Windows machine replaces them.</p></div>

<div class="chart-grid">
<BenchChart v-if="c['uikit-cold-build']" :chart="c['uikit-cold-build']" />
<BenchChart v-if="c['uikit-cold-dev']" :chart="c['uikit-cold-dev']" />
</div>

<details v-if="b.coldBuild" class="chart-table"><summary>Table: cold build and dev server, every row</summary>

<DataTable :head="['Compiler', 'Cold build (wall)', 'Min to max', 'Dev: first response', 'Min to max']" :rows="coldRows" highlight="stencilrs" />

</details>

<p v-if="b.coldBuild"><b>Cold build: stencilrs {{ d.uikitColdBuildRatio }} faster</b> ({{ d.uikitColdBuildStencilrs }} against {{ d.uikitColdBuildStencil }}); <b v-if="b.coldDev">dev server to first response: {{ d.uikitColdDevRatio }} faster</b> ({{ d.uikitColdDevStencilrs }} against {{ d.uikitColdDevStencil }}).</p>

The same measurement on Ionic's core, with Stencil 4 as a third row, is [below](#ionic-one-source-three-compilers).

### Before and after the cold-start work

stencilrs itself, before and after the cold-start work in
[PR #52](https://github.com/popcorn245/StencilRS/pull/52) (numbers from that PR, measured on a shared box; the
rows above compare it with Stencil):

<DataTable
  :head="['Measurement', 'Before', 'After']"
  :rows="[
    [data.stats.coldStart.build.what, d.coldBuildBefore, d.coldBuildAfter],
    [data.stats.coldStart.dev.what, d.devBefore, d.devAfter],
  ]"
/>

## What the numbers mean

- **Dev server and tests** compile files one at a time on demand: that's the per-file number. In the
  ui-kit's Vitest suite, Stencil's compiler took over 10 s to compile all 136 components for a single
  spec file's first test; stencilrs does it in a fraction of a second.
- **Production builds** spend time on more than compiling (bundling, CSS, minifying), so the speedup
  is smaller: ~6× through Vite. Inside a full `stencil build` it is ~1.1×, because Stencil's
  type-checked TypeScript pass, CSS and bundling remain Stencil's.
- stencilrs is single-threaded here; Vite calls it per file, so it parallelises with Vite's own work.

## Ionic: one source, three compilers

<div :class="[ionic.preview ? 'warning' : 'info', 'custom-block']"><p class="custom-block-title">{{ ionic.preview ? 'Preview numbers' : 'Numbers' }}</p>
<p v-if="ionic.preview">These were measured in a shared cloud container ({{ ionic.machine.cpu }}, {{ ionic.machine.logicalCores }} logical cores,
{{ ionic.machine.ramGiB }} GB) while other jobs ran on it (load average {{ ionic.machine.loadavgAtStart.join(' / ') }} when the run started). Expect noise: read the
min to max ranges, not just the medians. The final run on a quiet machine replaces them.</p>
<p v-else>Measured on {{ ionic.machine.description }} ({{ ionic.machine.cpu }}, {{ ionic.machine.logicalCores }} logical cores,
{{ ionic.machine.ramGiB }} GB, {{ ionic.machine.os }}, Node {{ ionic.machine.node }}). Run note: {{ ionic.note }}. Medians of {{ ionic.runs }} runs;
the whiskers show min to max.</p></div>

[Ionic Framework](https://github.com/ionic-team/ionic-framework)'s `core` ({{ ionic.versions.ionic.tag }}, 94 components, per-mode Sass) is the
largest open-source Stencil code base, so it is the fairest single test: the same source built three ways
(the harness is `examples/ionic`; the migration to Stencil v5 is described in its README). <span v-if="hasLf">Two further rows, a standalone-only Stencil build and
stencilrs with a type check, are [explained below](#what-each-row-does).</span>

| Row | Build |
|---|---|
| {{ ionic.rows.stencil4 }} | `stencil build` of Ionic as published, Stencil {{ ionic.versions.stencil4 }} (the reference) |
| {{ ionic.rows.stencil }} | `stencil build` of the same source migrated to Stencil {{ ionic.versions.stencil5 }} |
| {{ ionic.rows.stencilrs }} | `vite build` of that migrated source with `@popcorn245/stencilrs/vite` (Vite {{ ionic.versions.vite }}) |

Bars are the median of {{ ionic.runs }} runs, whiskers the min to max. Every raw sample is in
`site/data/benchmarks-ionic.json`, measured {{ ionic.startedAt.slice(0, 10) }} on {{ ionic.machine.os }}, Node {{ ionic.machine.node }},
stencilrs `{{ ionic.versions.stencilrs.git.slice(0, 9) }}`.

<div v-if="hasLf">

### What each row does

The headline rows do not do the same work. Stencil's build type-checks and writes `components.d.ts`, and writes three kinds of output; a plain
`vite build` does none of the first two and writes one bundle. Two more rows close that gap from each side:

| Row | Type check | `components.d.ts` | Outputs |
|---|---|---|---|
| {{ ionic.rows.stencil4 }} | yes | yes | lazy loader (`dist/`), `dist-custom-elements`, `docs.json`, CommonJS and more declarations |
| {{ ionic.rows.stencil }} | yes | yes | lazy loader (`loader-bundle`), `standalone`, `docs-json` |
| {{ ionic.rows['stencil-standalone'] }} | yes | yes | `standalone` only: no lazy loader, no `docs-json` |
| {{ ionic.rows.stencilrs }} | no (Vite strips types) | no | one ES bundle (`ionic.js`) and its chunks |
| {{ ionic.rows['stencilrs+check'] }} | yes, `tsgo --noEmit` once the build has written `components.d.ts` | yes (`dts: true`) | one ES bundle (`ionic.js`) and its chunks, plus `components.d.ts` |

- **Stencil 5, standalone only** is the same `stencil build` with a second config (`config/stencil.config.standalone.ts`) that keeps only the
  `standalone` output target: the closest thing Stencil has to one customElements bundle. It still type-checks and writes `components.d.ts`.
- **stencilrs + type check** runs `vite build` with `dts: true`, then `tsgo --noEmit --skipLibCheck -p tsconfig.json` (`@typescript/native-preview`)
  over `migrated/` against the `components.d.ts` that build wrote (the stencilrs file, not Stencil's: Ionic type-checks clean against it since
  [#118](https://github.com/popcorn245/StencilRS/pull/118)). The harness copies the file to `src/components.d.ts`, where the sources import it, after setting Stencil's own copy aside
  (so a stale one is never read) and restores it afterwards. **How that affects the time:** the file is only complete once the build has generated its bundle, so
  `tsgo` starts then and overlaps just the end of the build (writing the bundle, chunks and `css/`), not all of it; the wall is until both have finished, so it is roughly
  the build plus most of the check. A type error fails the sample. (The plugin's own `typecheck` option waits for the same moment.)
- Every Stencil row also includes the separate Sass command for Ionic's global `css/`; every stencilrs row builds it in the same run.

### Like for like

<DataTable :head="lfHead" :rows="lfRows" highlight="stencilrs" />

The headline ratio, `stencil build` against a plain `vite build`, is **{{ lf.headline }}** cold. With the same work on both sides (type check,
`components.d.ts`, one bundle) it is **{{ lf.cold }}** cold and **{{ lf.warm }}** warm: standalone-only `stencil build` against stencilrs with the
type check. The type check is a small part of the difference:

<DataTable :head="checkHead" :rows="checkRows" />

`tsgo` and `tsc` run alone, with nothing else running, against the `components.d.ts` Stencil wrote; the other rows are the pieces of the stencilrs+check run itself.
Neither the standalone nor the type-check row is measured for the dev server, the watch rebuild,
the per-file transform or the dev memory: those are the three original rows only.

</div>

### Builds

<div class="chart-grid">
<BenchChart :chart="c['ionic-cold-build']" />
<BenchChart :chart="c['ionic-warm-build']" />
</div>

### Dev server and watch

<div class="chart-grid">
<BenchChart :chart="c['ionic-dev-start']" />
<BenchChart :chart="c['ionic-edit-rebuild']">
<p><b>stencilrs rebuilds in</b> {{ editRs }} against Stencil 5's {{ editS5 }}. A watch rebuild reuses every component and stylesheet
that did not change (<a href="#where-stencilrs-spends-its-time">how</a>; <a href="https://github.com/popcorn245/StencilRS/issues/85" target="_blank" rel="noreferrer">issue #85</a>).</p>
</BenchChart>
</div>

Not charted: the dev server also needs every module `ion-button` imports before a page can show it (stencilrs {{ format('s', ionic.metrics.devStartClosure.rows.stencilrs.median) }},
Stencil 5 {{ format('s', ionic.metrics.devStartClosure.rows.stencil.median) }}), and the Vite dev server re-transforms an edited component in {{ format('ms', ionic.metrics.editDevTransform.rows.stencilrs.median) }}.

### Compiling the 95 component files, nothing else

<div class="chart-grid">
<BenchChart :chart="c['ionic-transpile-cold']" />
<BenchChart :chart="c['ionic-transpile-warm']" />
</div>

The compiler alone: stencilrs `transpile` against Stencil's `transpileSync` (version 4 on the stock source, 5 on the migrated one),
source maps on, one process, single-threaded.

### Peak memory

<div class="chart-grid">
<BenchChart :chart="c['ionic-peak-rss']" />
<BenchChart :chart="c['ionic-dev-rss']" />
</div>

### Output size

<DataTable :head="ionicHead" :rows="ionicOut" highlight="stencilrs" />

The three layouts are not the same artifact. Stencil writes a lazy loader build, a standalone build and `docs.json` (and a Stencil 4
build also writes CommonJS and more type declarations); stencilrs writes one ES module bundle with shared chunks. Compare the rows as
"what a build leaves in the folder", not as the weight of one page.

### Method

- **Cold build.** A fresh process per sample with Stencil's `.stencil` cache, Vite's cache and stencilrs's Sass disk cache (`node_modules/.cache/stencilrs`) removed first. Stencil's cache is *on*
  for the whole benchmark (the harness config reads `IONIC_STENCIL_CACHE`), so the cold build pays for writing it and the warm build can use it.
  The Stencil rows include the separate Sass command that produces Ionic's global `css/` (stencilrs builds it inside the same run).
- **Warm rebuild.** The same command again with every cache kept; one extra build before the {{ ionic.runs }} measured ones is discarded.
  Neither Stencil version nor Vite has more than a build cache between processes, so this is "run the command again", not an incremental build.
- **Dev server.** Stencil: `stencil build --dev --watch --serve`. stencilrs: `vite`. Fresh process, caches removed, a free port. The clock
  stops when the compiled `ion-button` module answers HTTP 200 (Stencil: the lazy bundle `ion-button.entry.js`; Vite: `button.tsx`
  transformed on request); the second row waits for everything that module imports, as a page would. Vite compiles on request, Stencil builds
  everything before it serves anything: that is the difference being measured.
- **Edit and rebuild.** One `console.debug` line is inserted in `button.tsx`'s `render()`. Stencil: the same dev process, time to its next
  "build finished" line. stencilrs: a separate `vite build --watch` (the same work Stencil's watch does: every output rebuilt), time to the next "built in".
  The Vite dev server's own re-transform of the edited module is listed apart.
- **Per-file transform.** `examples/ionic/bench/transpile-worker.mjs`, a fresh process per sample. The first of {{ ionic.runs }} passes over all files
  is the cold one, the rest are warm (median of the later passes).
- **Peak memory.** Resident memory of the whole process tree (build workers included), sampled every 250 ms; a short spike can be missed.
  On Windows there is no `ps`, so the harness reads each process's working set through CIM instead, and memory comes from a separate
  {{ ionic.runs }}-run pass of the cold-build and dev steps (the sampler adds load, so that pass's timings are not used). A reused process id can
  briefly pull an unrelated process into a sample: one Stencil sample in each of the two Stencil rows reads about 8 GB; the median is unaffected.
<p v-if="hasLf"><b>Standalone and type-check rows.</b> Cold and warm builds only, measured as the sections above describe: <code>stencil build --config stencil.standalone.config.ts</code> with its own cache folder;
<code>vite build</code> with <code>dts: true</code> (<code>IONIC_DTS=1</code>), and <code>tsgo --noEmit --skipLibCheck</code> started when the stencilrs <code>components.d.ts</code> is written, the clock stopping when both have exited.
<code>--skipLibCheck</code> is what Stencil's own checker forces. Peak memory of the check row is the sum of the two processes' peaks.</p>

- Rows are interleaved within each run, so drift on the machine hits all of them.

### What is not here

- **stencilrs inside `stencil build`** (the issue's fourth row) is not measured. `examples/ui-kit/bench-stencil-build.mjs` patches
  Stencil's bundler for the ui-kit's single stylesheet per component and its `ui-kit` paths; Ionic has per-mode (iOS / Material) styles, a global script
  and aliased imports, and the swap's glue would need to be checked against all of them before its numbers meant anything. The UI-kit result above
  (about 1.1x) says what that row would show anyway: only the component transform changes, and it is a small part of a Stencil build.

### Where stencilrs spends its time

The compiler is rarely the long pole; what is left is file system work and bundling:

- **A watch rebuild only redoes what changed.** After one line of `button.tsx` changes, `vite build --watch` takes {{ editRs }},
  against Stencil v5's incremental rebuild ({{ editS5 }}) and Stencil 4's full one. It used to take about 1.4 s on this machine:
  every rebuild compiled all 95 components again, re-hashed each stylesheet's Sass dependencies, and re-read every stylesheet in the project
  to look for virtual global imports, and each of those file reads costs far more on Windows than on Linux. A component's result is now
  kept while its source and every file the compile read are unchanged ([#88](https://github.com/popcorn245/StencilRS/pull/88)), and the
  stylesheet scan runs once per watch session ([#101](https://github.com/popcorn245/StencilRS/pull/101)). What remains is Rolldown
  relinking and writing the bundle. Minifying it costs about 10 ms. The Vite dev server only transforms the module that was requested,
  in about {{ format('ms', ionic.metrics.editDevTransform.rows.stencilrs.median) }}.
- **A cold build is mostly Sass.** `sass` is JavaScript and single-threaded here, and a cold build compiles every stylesheet, so the
  compile of 95 files (about 34 ms, see the per-file table) and the bundling are the smaller part. This is why the whole build is about 17x faster than
  `stencil build`, not as many times faster as the compile step alone.
- **Warm builds do not help any row.** Stencil v5's `.stencil` cache saves nothing measurable on a rebuild in a fresh process
  (its warm median is not below the cold one), and Vite keeps nothing between processes. Only watch mode and the dev server are incremental.

### Reproduce

```sh
cd examples/ionic
npm ci --ignore-scripts
npm run bench                      # fetches, migrates and builds what it needs; about 50 minutes at the default 10 runs
npm run bench -- --runs 3 --preview  # a quicker, labelled run
# writes ../../site/data/benchmarks-ionic.json; --help lists the options (--rows, --steps, --out)
```

The benchmark needs no browser: it is builds, dev servers and a compiler loop. Linux and macOS record peak memory; on Windows
those rows are missing.

## Server-side rendering (Ionic)

<div :class="[ssr.preview ? 'warning' : 'info', 'custom-block']"><p class="custom-block-title">{{ ssr.preview ? 'Container data' : 'Numbers' }}</p>
<p v-if="ssr.preview">These numbers were measured in a shared cloud container ({{ ssr.machine.description }}; {{ ssr.machine.cpu }}, {{ ssr.machine.logicalCores }} logical cores,
{{ ssr.machine.ramGiB }} GB, Node {{ ssr.machine.node }}, load average {{ ssr.machine.loadavgAtStart.join(' / ') }} at the start) while other jobs ran on it. They are indicative, not final: treat the ratios as
rough, and expect run-to-run noise of several percent on a combination. They are replaced by quiet runs on Popcorn-Tower (WSL shut down) and an Apple M2, and this page will then state each machine's spec.</p>
<p v-else>Measured on {{ ssr.machine.description }} ({{ ssr.machine.cpu }}, {{ ssr.machine.logicalCores }} logical cores, {{ ssr.machine.ramGiB }} GB, {{ ssr.machine.os }}, Node {{ ssr.machine.node }}).</p></div>

Server-side rendering of Ionic {{ ssr.versions.ionicCore }}: `renderToString` of a hydrate app, the way [the SSR guide](/guide/ssr) describes. Three rows, each in its own fresh process:

| Row | Hydrate app |
|---|---|
| Ionic published | `@ionic/core/hydrate` from npm, which Ionic built with Stencil 4 |
| Stencil 5 | `stencil build` with the `ssr` output target over the same source, migrated to Stencil {{ ssr.versions.stencil5 }} |
| stencilrs | `buildHydrate` from `@popcorn245/stencilrs/ssr`, the same migrated source, with the fast serializer and the runtime patches |

**Fairness.** Ionic {{ ssr.versions.ionicCore }} in every row; the same Node, the same input HTML (the pages in `examples/ionic/ssr-pages.mjs`), and the same
render options for every row (`prettyHtml: false`, a fixed build id, `serializeShadowRoot` as the table says, everything else default).
Before anything is timed the harness renders every page and mode with Stencil 5 and stencilrs and requires the HTML to be **byte-identical**
({{ ssrEqual }}). Ionic published is Stencil 4's output, which differs from Stencil 5's
(it is larger, for one thing; the two are compared and reported, not failed). **Most of the gap between Ionic published and the other two is Stencil 5 itself**,
not stencilrs: on {{ L }} in declarative shadow DOM, Stencil 5 is {{ ssrX(ssrMed(L, DSD, 'ionic-published'), ssrMed(L, DSD, 'stencil5')) }} faster than Ionic published,
and stencilrs adds {{ ssrX(ssrMed(L, DSD, 'stencil5'), ssrMed(L, DSD, 'stencilrs')) }} on top of that. The comparison that isolates stencilrs is the Stencil 5 row against the stencilrs row.

### Time per render

<div class="chart-grid">
<BenchChart v-for="id in ['ssr-render-list-50-dsd', 'ssr-render-list-50-scoped', 'ssr-render-kitchen-sink-dsd', 'ssr-render-kitchen-sink-scoped', 'ssr-render-fragment-dsd', 'ssr-render-fragment-scoped']" :key="id" :chart="c[id]" />
</div>

<DataTable :head="ssrHead" :rows="ssrRender" highlight="stencilrs" />

Milliseconds per `renderToString`, median (p95) over {{ ssr.config.renders }} timed renders after {{ ssr.config.warmup }} warm-up renders. The HTML column is the size of the output.
In declarative shadow DOM mode every component's styles are written into the page, which is why `list-50` is about a megabyte.

### Express

<div class="chart-grid">
<BenchChart v-for="id in ['ssr-express-dsd', 'ssr-express-scoped']" :key="id" :chart="c[id]" />
</div>

<DataTable :head="ssrExpressHead" :rows="ssrExpress" highlight="stencilrs" />

An Express app with one route that calls `renderToString` on the {{ ssr.config.express.page }} page and sends the result, under
[autocannon](https://github.com/mcollina/autocannon) with {{ ssr.config.express.connections }} connections for {{ ssr.config.express.durationSeconds }} s. Rendering is CPU-bound and
single-threaded, so requests per second is about one over the time per render.

### Cold start and memory

<div class="chart-grid">
<BenchChart :chart="c['ssr-load']" />
<BenchChart :chart="c['ssr-first-render']" />
</div>
<div class="chart-grid one"><BenchChart :chart="c['ssr-rss']" /></div>

<DataTable :head="ssrColdHead" :rows="ssrCold" highlight="stencilrs" />

A fresh process per row: `import()` of the hydrate app, then the very first render, with nothing cached. The patches help least here (the caches start empty), so do not
read the warm rows as a startup number. Memory is the process's resident set after, and at the peak of, rendering every page and mode.

### Reproduce

```sh
cd examples/ionic
npm run build:ssr && npm run build:hydrate   # Stencil 5's hydrate app and stencilrs's
npm run check:ssr                            # byte-for-byte parity of the two
node bench-ssr.mjs --machine "my machine"    # writes ../../site/data/benchmarks-ionic-ssr.json; --help lists the options
```

## Signals and component state

1,000 cells on one page, each a component, in Chromium ({{ sig.machine.browser }}) on {{ sig.machine.cpu }}, {{ sig.machine.os }};
Stencil {{ sig.versions.stencil }}. Every case is the same page on Stencil's own runtime and on the stencilrs runtime; TC39 and
`@Signal()` rows exist only on stencilrs. Medians of {{ sig.runs }} runs, ms; lower is better. Full guide to which one to use:
[docs/signals.md](https://github.com/popcorn245/StencilRS/blob/next/docs/signals.md).

### A change, until every cell shows it

{{ sig.units }}.

<DataTable :head="sigHead" :rows="sigRows" />

Stencil's runtime waits for the next animation frame before it renders a `@Prop`, `@State` or store change, which is most of its
time in the rows where each cell renders; stencilrs renders in the same task. A signal placed in the template renders nothing on
either runtime: only the text that shows it changes.

### `@Prop`, `@State`, `@Signal()` or a signal in the template

{{ mem.units }}.

<DataTable :head="memHead" :rows="memRows" />

`node bench/signals/run.mjs 21 --out ../../site/data/benchmarks-signals.json` and
`node bench/signals/members.mjs 21 --out ../../site/data/benchmarks-signals-members.json` in `examples/starter`, after
building `bench/signals/vite.stencil.config.ts` and `vite.stencilrs.config.ts`. `CHROME` picks the browser.

## Reproduce

```sh
cd parity && node bench.mjs 10                     # per file
cd examples/ui-kit && node bench-build.mjs 3       # whole ui-kit through Vite
cd examples/ui-kit && node bench-stencil-build.mjs 5 --json  # full stencil build, stock vs stencilrs
```
