# Bench pass: popcorn-ai WSL2, 2026-12-10

Same scripts and arguments as the tower run (`../bench-tower-2026-12-09/_run-all.sh`), on branch `next` at 4b71dba. The outputs
go only to this folder: `bench-cold.mjs` ran without `--write`, and the Ionic and signals JSON went here through `--out`. The
published site and storybook data files were not touched.

## Machine: "popcorn-ai WSL2"

| | |
|---|---|
| CPU | NVIDIA RTX Spark N1X, 20 cores (Cortex-X925 class, arm64), 4.0 GHz |
| Host RAM | 22.7 GiB (WSL default cap: 11 GiB) |
| OS | Windows 11 Pro 10.0.28000, WSL 3.0.5, kernel 6.18.58.1-microsoft-standard-WSL2 |
| Distro | Ubuntu 26.04.1 LTS. The repo sits on the Linux filesystem (`/root/stencilrs-bench`), not `/mnt/c` |
| Node / Rust | v26.12.1 (fnm) / rustc 1.100.1 |
| Browser | Playwright chromium-1248 (linux-arm64) |
| Docker | none in the distro |
| Load | 1.0 when the pass started; every other app idle |

## Headline numbers, next to the tower (2026-12-09)

| Bench | tower | popcorn-ai WSL2 |
|---|---:|---:|
| ui-kit transpile, parity median (stencilrs / stencil, maps) | 88 ms / 2.06 s | **52 ms / 1.05 s** |
| ui-kit Vite build warm (stencilrs / stencil) | 0.52 s / 2.4 s | **0.21 s / 1.33 s** |
| ui-kit cold build, wall (stencilrs / stencil) | 1096 / 3510 ms | **669 / 2335 ms** |
| ui-kit cold dev, first response | 438 / 1223 ms | **228 / 509 ms** |
| Ionic cold build (stencilrs / stencil v5 / stencil4) | 2833 / 24312 / 30980 ms | **934 / 16223 / 15762 ms** |
| Ionic warm rebuild | 1578 / 24359 / 29177 ms | **524 / 15648 / 14693 ms** |
| Ionic dev start to ion-button | 1438 / 15822 / 21686 ms | **315 / 7000 / 8663 ms** |
| Ionic edit rebuild | 412 / 878 / 4897 ms | **201 / 490 / 2170 ms** |
| Ionic per-file transform, warm | 64 / 2262 / 2101 ms | **34 / 763 / 794 ms** |
| SSR list-50 dsd warm render (published / stencil5 / stencilrs) | 393 / 44.0 / 40.6 ms | **242 / 18.2 / 16.8 ms** |
| Express list-50 dsd req/s | 2.0 / 24.4 / 25.6 | **4.0 / 52.8 / 54.0** |
| Express, 8 workers | 9.6 / 100.4 / 104.0 | **23.0 / 236.0 / 266.8** |
| Express, 8 workers + links | 8.2 / 112.8 / 115.8 | **23.0 / 264.8 / 257.6** |
| Signals: prop on each cell (Stencil / stencilrs) | 15.7 / 3.5 ms | **14.2 / 1.9 ms** |
| Signals: Stencil signal, 1 write | 0.40 / 0.60 ms | **0.40 / 0.20 ms** |
| Signals: create 1,000 cells | 25.6 / 15.5 ms | **14.8 / 9.6 ms** |
| Members: every cell @Prop, work (shown) | 4.4 (17.8) / 2.7 (2.7) | **2.4 (13.7) / 1.3 (1.3)** |

## Things to know

- These are two different machines on two different OSes, so the gap is not WSL alone: CPU, memory and Linux file and
  process costs all change at once.
- stencilrs gains more than Stencil does. Ionic cold build: stencilrs 3.0× faster than on the tower, Stencil v5 1.5×.
  Ratios: 17× cold, 30× warm, 22× dev start (tower: 8.6×, 15×, 11×).
- Peak RSS reads about 2× higher here (Ionic stencilrs cold build: 1029 MiB, tower 530; dev server: 526, tower 261). The tower
  sampled Windows working set and this run sampled Linux RSS. Do not compare memory across the two.
- ui-kit cold build: the gap between build end and wall time is about 190 ms here (477 → 669), against 33 ms on the tower,
  and the wall time ranges from 486 to 1036 ms. Process teardown costs more under WSL. Build end is the steadier figure.
- The signals build exited 0 here. On the tower it exited 1, so its signals tables came from an earlier build.
- On Linux, stencilrs is ahead on a single Stencil-signal write (0.20 against 0.40 ms). On the tower it was behind (0.60 against 0.40).

Logs: `_run-all.sh`, `_run-all.log`, `_prep.log`, `_npm-ci.log`, `_build-native.log`, `_starter-npm-ci.log`; raw output in the `*.txt` files.
