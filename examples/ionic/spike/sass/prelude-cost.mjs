// Cost of the theme prelude: serial ms per compile of a stub that only @imports one theme file (or a globals file 1, 2, 4 times).
//   node spike/sass/prelude-cost.mjs   (paths assume this checkout's migrated/src)
import { pathToFileURL } from 'node:url';
const sass = await import('sass-embedded');
const c = await sass.initAsyncCompiler();
const base = new URL("../../migrated/src/components/x/x.scss", import.meta.url);
const opts = { url: base, silenceDeprecations: ['import','global-builtin','color-functions','if-function'] };
const t = async (label, src, n=60) => { for (let i=0;i<10;i++) await c.compileStringAsync(src, opts); const s=performance.now(); for (let i=0;i<n;i++) await c.compileStringAsync(src, opts); console.log(label, ((performance.now()-s)/n).toFixed(2),'ms'); };
await t('empty', 'a{b:c}');
for (const f of ['ionic.functions.string','ionic.functions.color','ionic.functions.font','ionic.mixins','ionic.theme.default','ionic.globals','ionic.globals.md','ionic.globals.ios'])
  await t(f, `@import "../../themes/${f}";`);
await t('globals.md x2', `@import "../../themes/ionic.globals.md";@import "../../themes/ionic.globals.md";`);
await t('globals.md x4', `@import "../../themes/ionic.globals.md";`.repeat(4));
await c.dispose();
