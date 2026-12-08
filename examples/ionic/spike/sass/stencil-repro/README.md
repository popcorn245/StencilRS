# @stencil/sass: a Dart Sass process per compile, and each stylesheet compiled ~3 times per build

20 components, each with an `ios` and an `md` stylesheet that `@use` a small shared theme (40 stylesheets; `gen.mjs`
writes them). Output targets `loader-bundle`, `standalone`, `docs-json`, `enableCache: false`.

    npm install
    npm run repro          # @stencil/sass 3.3.3
    npm run repro:shared   # the same build with shared-sass.ts: one sass-embedded compiler for the build

`count.mjs` (preloaded with `node --import`) counts the Dart processes sass-embedded spawns; the `count-calls` CSS
plugin in `stencil.config.ts` counts Stencil's `transform` calls per stylesheet and checks the source is the same each time.

Result (Stencil 5.0.0-rc.19, @stencil/sass 3.3.3, sass-embedded 1.99.0, Node 22, 4 vCPU Linux; 3 runs each):

| | transform calls (40 sheets) | Dart processes | build wall |
|---|---|---|---|
| `@stencil/sass` | 120 (3 per sheet, identical source) | 120 | 3.5-3.7 s |
| `shared-sass.ts` | 55-114 (1-3 per sheet) | 1 | 2.8-2.9 s |

On Ionic Framework core (153 stylesheets) the same build makes 462 compiles and 462 processes, with Sass in flight for
7.7 s of a 21-24 s build; a shared compiler brings that to about 2 s and the build to about 14 s, byte-identical output.

The shared run's call count varies (55 to 114) from run to run: Stencil seems to reuse a finished transform result but
not one still in flight, so the slower the plugin, the more duplicate calls it gets.
