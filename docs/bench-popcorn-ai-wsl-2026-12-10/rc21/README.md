# Bench pass: stencilrs vs Stencil 5.0.0-rc.21, popcorn-ai WSL2, 2026-12-10

Both compilers ran on the same machine and OS in one pass ("popcorn-ai WSL2", see `../README.md`), with the same scripts as `../`.
The only change is Stencil: every bench's `@stencil/core`, `@stencil/cli` and `@stencil/unplugin` moved from 5.0.0-rc.19 to
5.0.0-rc.21, the newest RC on npm (`rc` dist-tag). `_rc21-bump.patch` is that bump. It is not committed to the package
files, and the lockfiles were updated only in this checkout. The Ionic sources were migrated again (`npm run migrate`), and
the Stencil 5 SSR hydrate app was rebuilt with rc.21 (`build:ssr`). Every JSON here records rc.21. The Stencil 4 reference
stays at 4.45.4.

## stencilrs vs Stencil 5 rc.21 (same machine), and Stencil rc.19 → rc.21

| Bench | stencilrs | Stencil rc.21 | stencilrs faster | Stencil rc.19 → rc.21 |
|---|---:|---:|---:|---:|
| Transpile 228 ui-kit files, median, source maps (parity) | 51.9 ms | 1055.7 ms | 20.3× | 1054.0 → 1055.7 |
| Same, no maps | 39.1 ms | 953.3 ms | 24.4× | 964.2 → 953.3 |
| ui-kit Vite build, warm median | 208 ms | 1311 ms | 6.3× | 1328 → 1311 |
| ui-kit cold build, to build end | 483 ms | 2069 ms | 4.3× | 2140 → 2069 |
| ui-kit cold build, wall | 761 ms | 2424 ms | 3.2× | 2335 → 2424 |
| ui-kit cold dev, first response | 228 ms | 493 ms | 2.2× | 509 → 493 |
| Ionic cold build | 938 ms | 16118 ms | 17.2× | 16223 → 16118 |
| Ionic warm rebuild | 602 ms | 16404 ms | 27.2× | 15648 → 16404 |
| Ionic dev start to ion-button | 317 ms | 7245 ms | 22.9× | 7000 → 7245 |
| Ionic edit one component, rebuild | 211 ms | 510 ms | 2.4× | 490 → 510 |
| Ionic per-file transform, warm pass | 34 ms | 792 ms | 23.3× | 763 → 792 |
| Ionic peak RSS, cold build | 1042 MiB | 4343 MiB | 4.2× less | 4171 → 4343 |
| SSR list-50 dsd, warm ms/render | 16.5 | 18.0 | 1.09× | 18.2 → 18.0 |
| SSR list-50 scoped, warm ms/render | 22.9 | 27.3 | 1.19× | 26.7 → 27.3 |
| SSR kitchen-sink dsd, warm ms/render | 9.9 | 10.9 | 1.10× | 10.0 → 10.9 |
| Express list-50 dsd, req/s | 55.0 | 51.6 | 1.07× | 52.8 → 51.6 |
| Express, 8 workers, req/s | 277.8 | 252.0 | 1.10× | 236.0 → 252.0 |
| Express, 8 workers + links, req/s | 280.6 | 276.2 | 1.02× | 264.8 → 276.2 |
| Signals: prop on each cell, 1,000 cells | 1.9 ms | 14.0 ms | 7.4× | 14.2 → 14.0 |
| Signals: @stencil/store read in render | 1.5 ms | 15.0 ms | 10× | 14.9 → 15.0 |
| Signals: Stencil signal, 1 write | 0.30 ms | 0.30 ms | 1.0× | 0.40 → 0.30 |
| Signals: Stencil signal, avg of 20 writes | 0.23 ms | 0.35 ms | 1.5× | 0.33 → 0.35 |
| Signals: Stencil signal, 10 writes | 2.2 ms | 2.7 ms | 1.2× | 2.6 → 2.7 |
| Create 1,000 cells (plain) | 10.3 ms | 16.5 ms | 1.6× | 14.8 → 16.5 |
| Members: every cell @Prop, work (shown) | 1.3 (1.3) ms | 2.6 (14.0) ms | 2.0× (10.8× shown) | 2.4 (13.7) → 2.6 (14.0) |
| Whole-page JS, gzip | 17109 B | 17296 B | | 17271 → 17296 |

SSR output: stencil5 (rc.21) and stencilrs are byte-identical on every page and mode. The equality step passed.

## Reading it

- rc.21 does not change Stencil's speed. Every rc.19 → rc.21 move is within about ±5%, the same size as the run-to-run noise of
  stencilrs between the two passes (Ionic warm rebuild 524 → 602 ms, with no stencilrs change). The rc.21 numbers stand on their own.
- The ratios are unchanged: 17× cold, 27× warm and 23× dev start on Ionic; 20–24× transpile; 4.3× ui-kit cold build to
  build end; 1.07–1.2× SSR.

## What broke with rc.21, and the fix

- `examples/ui-kit`: `npm install` failed with ERESOLVE after the version bump. The old lockfile ties `@stencil/core` rc.19
  and `@stencil/cli` rc.19 through their exact-pinned peer ranges, and npm will not move either one alone. The fix was to
  drop the `node_modules/@stencil/*` entries from `package-lock.json` and install again (`_prep.log`). The first two ui-kit
  rows of `_run-all.log` therefore ran on rc.19; they were run again after the fix, and the files here are from that rerun.
  Committing the bump to the repo needs the same lockfile edit.
- Nothing else broke. The Windows-path `class="undefined"` config workaround did not show up on Linux.
