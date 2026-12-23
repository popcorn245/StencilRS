# Ionic app screens

Plain-HTML + vanilla-JS apps built from Ionic core's web components, driven in Chromium against each Ionic build.

| screen | what it covers |
|---|---|
| `tabs/` | `ion-tabs` / `ion-tab-bar`, a list that pushes a detail page through `ion-nav`, back button, per-tab stacks |
| `signin/` | `ion-input` (label, helper, error text, password toggle), validation, `ion-checkbox`, `ion-button` with `ion-spinner`, `ion-toast` |
| `settings/` | inset `ion-list`, `ion-toggle`, `ion-select` (alert, popover, action-sheet), `ion-datetime-button` + modal, `ion-range`, `ion-segment`, `ion-radio-group`, dark palette |
| `overlays/` | `ion-menu`, sheet `ion-modal` with breakpoints, `ion-action-sheet` -> `ion-alert` -> `ion-toast` flow |
| `feed/` | `ion-skeleton-text`, `ion-searchbar`, `ion-item-sliding`, `ion-reorder-group`, `ion-refresher`, `ion-infinite-scroll`, avatar / thumbnail images (inline SVG) |

```
npm run build:stencilrs && npm run build:stencilrs-rt && npm run build:stencilrs-rt-lazy
node screens/run.mjs [--screens tabs,feed] [--mode ios|md] [--builds ref,rt,lazy] [--animated] [--max-diff 0.1] [--jobs 2] [--copy <dir>]
```

`ref` is `dist-stencilrs` (default runtime), `rt` is `dist-stencilrs-rt`, `lazy` is `dist-stencilrs-rt-lazy`. `dlazy` (`--builds ref,dlazy`, `npm run build:stencilrs-lazy`) is the default runtime with `lazy`, `dist-stencilrs-lazy`. Each screen has `index.html` (`<!--IONIC-->` is replaced by the build's
CSS and `ionic.js`), `app.js` and `steps.mjs` (the steps: action, then DOM assertions and a small `state` that is compared across builds).
The report (`screens/out/report.md`, git-ignored) lists per step the assertions, the pixel diff to `ref`, state equality, errors only `rt` / `lazy` have, and rendered nodes of scoped components that lack their scope class.
`SCREENS_EVAL='<js>'` prints an expression's value after every step (a debugging aid).
