# Signals bench: Stencil's runtime vs the stencilrs runtime

```sh
npx vite build --config bench/signals/vite.stencil.config.ts
npx vite build --config bench/signals/vite.stencilrs.config.ts
node bench/signals/run.mjs 21          # the table below
node bench/signals/leak-probe.mjs stencil   # subscriber count after each refill
```

1,000 shadow components per case, `@stencil/core` 5.0.0-rc.19, headless Chromium, 4 vCPU container,
median of 21 runs, runtimes interleaved, a fresh page per run. Time is from the write until the first
and last cell show the new value; "warm" is after 5 warm-up changes on the same 1,000 cells.

| Case (ms, warm / first change) | Stencil runtime | stencilrs runtime |
|---|---:|---:|
| prop on each cell (each renders) | 14.9 / 19.4 | 3.0 / 5.7 |
| `@stencil/store` value read in render (each renders) | 14.0 / 17.1 | 2.3 / 3.6 |
| Stencil signal in template, 1 write | 0.6 / 1.4 | 0.8 / 2.3 |
| Stencil signal in template, 10 writes | 3.4 / 5.6 | 4.5 / 8.2 |
| TC39 signal in template, 1 write | n/a | 0.9 / 3.1 |
| TC39 signal in template, 10 writes | n/a | 1.3 / 3.9 |
| TC39 store read in a tracked `render()` (each renders) | n/a | 6.4 / 10.3 |

| Create 1,000 cells (ms) | Stencil runtime | stencilrs runtime |
|---|---:|---:|
| plain cell | 29.7 | 14.0 |
| store cell | 24.3 | 14.1 |
| Stencil-signal cell | 23.0 | 13.8 |

Reading it:

- The "each renders" rows on Stencil's runtime include waiting for its next animation frame (Stencil
  writes in `requestAnimationFrame`; stencilrs renders on a microtask), so they are latency to the DOM,
  not CPU. For render CPU, use `bench/run.mjs` (its `work` column).
- Stencil's signals bound in a template are about 25% faster on Stencil's runtime than on ours.
- TC39 signals batch on a microtask, so 10 writes cost about what 1 does. Stencil's signals update the
  DOM on every write unless wrapped in `batch()`.
- Leak: on Stencil's runtime (rc.19) a template-bound signal keeps a subscriber for every removed cell.
  `leak-probe.mjs` refills 1,000 cells 12 times: Stencil's signal ends with 12,000 subscribers and a
  write slows from about 1.3 ms to about 4 ms; on stencilrs it stays at 1,000 and about 0.8 ms. That is
  why `run.mjs` uses a fresh page each run.

## `members.mjs`: `@Prop` vs `@State` vs `@Signal()` vs a signal in the template

```sh
node bench/signals/members.mjs 21
```

1,000 cells each showing its own number, one cell or every cell changing, on both runtimes. Results
and guidance are in `docs/signals.md` ("Which one to use").

## JSON for the site

Both `run.mjs` and `members.mjs` take `--out <file>` (raw samples plus median, min and max per row and
runtime, machine and versions), `--preview` (marks a run from a shared or noisy machine) and
`--machine "<text>"`. Chromium comes from `CHROME`, else `/opt/pw-browsers/chromium`.

```sh
node bench/signals/run.mjs 21 --out ../../site/data/benchmarks-signals.json
node bench/signals/members.mjs 21 --out ../../site/data/benchmarks-signals-members.json
```
