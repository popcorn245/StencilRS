// Turn upstream/core (Stencil 4) into migrated/ (Stencil v5), reproducibly.
//
//   1. copy core/ without tests and stories                     (copy-core.mjs)
//   2. drop in config/stencil.config.v4.ts, the trimmed config
//   3. `stencil migrate`: Stencil's own codemod for the config and the components
//   4. our patches for what `stencil migrate` leaves: see the numbered list below
//
// Nothing in upstream/ or migrated/ is ever committed. Re-running starts from a fresh copy.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './paths.mjs';
import { patches, tsconfigPatches } from './patches.mjs';
import { copyCore } from './copy-core.mjs';

const dest = join(root, 'migrated');
if (!existsSync(join(root, 'upstream', 'core', 'src'))) throw new Error('upstream/ is missing: run `npm run fetch` first');

const copied = copyCore(dest);
console.log(`copied ${copied} entries from upstream/core into migrated/`);
copyFileSync(join(root, 'config', 'stencil.config.v4.ts'), join(dest, 'stencil.config.ts'));

// --- step 3: stencil migrate -------------------------------------------------------------------
// the CLI's JS entry through node, not node_modules/.bin/stencil: the .bin shim is a shell script on POSIX and a
// .cmd on Windows, which execFileSync cannot run without a shell
const stencil = join(root, 'node_modules', '@stencil', 'cli', 'bin', 'stencil.mjs');
mkdirSync(join(root, 'logs'), { recursive: true });
let migrateOut;
try {
  migrateOut = execFileSync(process.execPath, [stencil, 'migrate'], { cwd: dest, encoding: 'utf8' });
} catch (err) {
  console.error(`stencil migrate exited with ${err.status}:\n${err.stdout ?? ''}${err.stderr ?? ''}`);
  process.exit(1);
}
writeFileSync(join(root, 'logs', 'migrate.log'), migrateOut);
const summary = migrateOut.slice(migrateOut.indexOf('Migration Summary'));
console.log(summary.split('\n').map((l) => l.replace(/^\[[\d:.]+\]\s+/, '')).join('\n').trim());
console.log('(full stencil migrate output: logs/migrate.log)\n');

// --- step 4: our patches ---------------------------------------------------------------------
// 4a. tsconfig.json
{
  const file = join(dest, 'tsconfig.json');
  let text = readFileSync(file, 'utf8');
  if (tsconfigPatches.removeBaseUrl) text = text.replace(/\n\s*"baseUrl": "\.",/, '');
  text = text.replace(/"(src\/utils|src\/global)\//g, '"./$1/');
  const extra = Object.entries(tsconfigPatches.extraPaths)
    .map(([k, v]) => `"${k}": ${JSON.stringify(v)},`)
    .join('\n      ');
  text = text.replace('"paths": {', `"paths": {\n      ${extra}`);
  if (tsconfigPatches.stableTypeOrdering) {
    if (!text.includes('"compilerOptions": {')) throw new Error('tsconfig.json: compilerOptions anchor not found');
    text = text.replace('"compilerOptions": {', '"compilerOptions": {\n    "stableTypeOrdering": true,');
  }
  writeFileSync(file, text);
}

// 4a'. config: v5 discovers every .css/.scss under src as a possible "CSS-only component" and runs the Sass
// plugin on each partial standalone, which fails on partials that rely on their importer's variables.
{
  const file = join(dest, 'stencil.config.ts');
  const text = readFileSync(file, 'utf8');
  const anchor = /^  enableCache: .*,\n/m;
  if (!anchor.test(text)) throw new Error('stencil.config.ts: enableCache anchor not found');
  writeFileSync(file, text.replace(anchor, (line) => `${line}  enableCssOnlyComponents: false,\n`));
}
// 4a-ter. config: `stencil migrate` rewrites esmLoaderPath '../loader' to loaderPath '../../loader', which lands
// outside the build folder (next to package.json). Put the loader beside `dist/`, as the Stencil 4 build does.
{
  const file = join(dest, 'stencil.config.ts');
  const text = readFileSync(file, 'utf8');
  if (!text.includes("loaderPath: '../../loader'")) throw new Error('stencil.config.ts: loaderPath anchor not found');
  writeFileSync(file, text.replace("loaderPath: '../../loader'", "loaderPath: '../loader'"));
}
// 4a-bis. config: up to 5.0.0-rc.17 `stencil migrate` turned `extras` into `compat` but left `experimentalScopedSlotChanges`,
// an option v5 no longer has (the behaviour is built in; `compat.lightDomPatches` already defaults to true). rc.18 drops it itself.
{
  const file = join(dest, 'stencil.config.ts');
  const text = readFileSync(file, 'utf8');
  const next = text.replace(/\n  compat: \{\s*experimentalScopedSlotChanges: true,\s*\},/, '');
  if (next.includes('experimentalScopedSlotChanges:')) throw new Error('stencil.config.ts: experimentalScopedSlotChanges left in an unexpected place');
  if (next !== text) writeFileSync(file, next);
}

// 4a''. config: ionicons ships invalid CSS that lightningcss rejects; config/ionicons-css-fix.ts repairs it in flight.
{
  const file = join(dest, 'stencil.config.ts');
  let text = readFileSync(file, 'utf8');
  for (const anchor of ['plugins: [sass()],', "import { sass } from '@stencil/sass';"]) {
    if (!text.includes(anchor)) throw new Error(`stencil.config.ts: anchor not found: ${anchor}`);
  }
  text = text
    .replace('plugins: [sass()],', 'plugins: [sass(), ioniconsCssFix],')
    .replace("import { sass } from '@stencil/sass';", "import { sass } from '@stencil/sass';\nimport { ioniconsCssFix } from './ionicons-css-fix';");
  writeFileSync(file, text);
  copyFileSync(join(root, 'config', 'ionicons-css-fix.ts'), join(dest, 'ionicons-css-fix.ts'));
}

// 4a'''''' config: Sass through one shared sass-embedded compiler (config/stencil-sass.ts) instead of @stencil/sass, which
// starts a compiler process per stylesheet; same output, about a third off `build:stencil`. The deprecations are silenced as
// in the stencilrs build (vite.config.ts). IONIC_STENCIL_SASS=stock at build time keeps @stencil/sass as upstream has it
// (`npm run bench` sets it, so its Stencil rows measure the stock toolchain).
{
  const file = join(dest, 'stencil.config.ts');
  const text = readFileSync(file, 'utf8');
  const anchors = ["import { sass } from '@stencil/sass';", 'export const config: Config = {'];
  for (const anchor of anchors) if (!text.includes(anchor)) throw new Error(`stencil.config.ts: anchor not found: ${anchor}`);
  writeFileSync(
    file,
    text
      .replace(anchors[0], "import { sass as stencilSass } from '@stencil/sass';\nimport { sharedCompilerSass } from './stencil-sass';")
      .replace(
        anchors[1],
        [
          'const sass = () =>',
          "  process.env.IONIC_STENCIL_SASS === 'stock'",
          '    ? stencilSass()',
          "    : sharedCompilerSass({ silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'if-function'] });",
          '',
          anchors[1],
        ].join('\n')
      )
  );
  copyFileSync(join(root, 'config', 'stencil-sass.ts'), join(dest, 'stencil-sass.ts'));
}

// 4a''''. the standalone-only config of the benchmark's `stencil-standalone` row (it imports ./stencil.config).
copyFileSync(join(root, 'config', 'stencil.config.standalone.ts'), join(dest, 'stencil.standalone.config.ts'));
// 4a'''''. the ssr-only config of the SSR benchmark's `stencil5` row (bench-ssr.mjs; `npm run build:ssr`).
copyFileSync(join(root, 'config', 'stencil.config.ssr.ts'), join(dest, 'stencil.ssr.config.ts'));

// 4a'''. package.json: v5 validates it against the build output. Build outputs go to ../dist-stencil, so keep
// a minimal one that points there (upstream's exports map, scripts and devDependencies are not used).
{
  const file = join(dest, 'package.json');
  const upstream = JSON.parse(readFileSync(file, 'utf8'));
  const pkg = {
    name: upstream.name,
    version: upstream.version,
    license: upstream.license ?? 'MIT',
    private: true,
    type: 'module',
    module: '../dist-stencil/dist/index.js',
    // v5 always writes declarations to ./dist/types (next to package.json), whatever `dir` says
    types: './dist/types/index.d.ts',
    collection: 'dist/collection/collection-manifest.json',
    files: ['../dist-stencil/dist/', '../dist-stencil/components/', './dist/types/', './dist/assets/', './dist/collection/'],
  };
  writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
}

// 4b. source patches
for (const { file, find, replace, why } of patches) {
  const path = join(dest, file);
  const text = readFileSync(path, 'utf8');
  const hits = text.split(find).length - 1;
  if (hits !== 1) throw new Error(`patch for ${file} matched ${hits} times (expected 1): ${why}`);
  writeFileSync(path, text.replace(find, () => replace));
}
console.log(`applied ${patches.length} source patches and the tsconfig patch`);
