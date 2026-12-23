# Spike: byte-level scope_css (from the Rattle port)

This is the Rust control from the stencil-rattle experiment, commit `e4a17a2`
(`rust-control/` in Popcorn245/stencil-rattle on code.popcorn245.com). It rewrites
`crates/stencilrs_transform/src/scope_css.rs` on bytes, with hand-written matchers in place of
every regex. Its output is identical to the current version.

It is a standalone crate. It is not a member of the Cargo workspace and not part of the npm
package. It is here as the starting point for bringing the speedup into `stencilrs_transform`.

## Results

- **Parity:** 10,388/10,388 identical to Stencil v5. The cases are the same set as
  `parity/scope-css.mjs` uses, run through the C ABI driver.
- **Differential test:** 3,000,000 random inputs, identical to `stencilrs_transform` at 4fc8dc8
  (`tests/differential.rs`, env `DIFF_N`, `DIFF_SEED`).
- **Speed:** about 1.5x current StencilRS, measured on the ui-kit stylesheets with one thread,
  40 rounds:

  | Run | Current StencilRS | This crate |
  |---|---|---|
  | Native, as written | 7.36 ms | 4.79 ms |
  | Node addon, as written | 8.41 ms | 5.61 ms |

  Both rows use the system allocator.

## What makes it faster

1. processRules reads rule bodies in place, with no escapeBlocks copies.
2. Nested at-rules write into the caller's buffer.
3. One scan does the `@supports selector()` protection and the `:host-context`, `:host` and
   `::slotted` polyfill substitutions. This removes the quadratic `__supports_N__` `replacen`.
4. That scan's presence flags replace about 5 `contains` scans.
5. `::shadow` and `::content` are handled in one scan.
6. Host-no-combinator and the `> *` fix-up are handled in one scan.
7. The runtime-comment restore is one forward pass, not O(rules × size). It falls back to the
   old method when a placeholder could be ambiguous.
8. There is no regex engine. A non-literal scope id uses a small backtracking matcher instead of
   compiling a fancy-regex per stylesheet.
9. Per-selector scratch buffers are reused.
10. `combinators` needs no allocated table.
11. Strings are trimmed in place.

## Known gaps

- A scope id containing `(`, `)`, `|` or `\` returns `ScopeCssError`. The current version panics
  on invalid ones.
- In a scope id, `.` matches a code point where JS matches a UTF-16 unit. This only matters for
  non-BMP characters, and the current version has the same gap.

## Build and test

```sh
cd spike/rattle-scope-css
cargo test --release
DIFF_N=1000000 cargo test --release --test differential
```
