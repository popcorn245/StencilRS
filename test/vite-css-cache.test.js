// The stylesheet output cache (vite-css.js): a build in which every stylesheet hits loads neither Sass nor lightningcss,
// keys are root-relative (a moved checkout still hits), and a changed input recompiles.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoModules = join(here, '..', 'node_modules');
const base = mkdtempSync(join(tmpdir(), 'stencilrs-csscache-'));
after(() => rmSync(base, { recursive: true, force: true }));

// A project with its own node_modules (links to the packages of the chain), so the cache lands there.
const makeProject = (name) => {
  const dir = join(base, name);
  mkdirSync(join(dir, 'node_modules'), { recursive: true });
  for (const pkg of ['sass', 'lightningcss', 'browserslist', 'caniuse-lite']) symlinkSync(join(repoModules, pkg), join(dir, 'node_modules', pkg), 'dir');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', '_vars.scss'), '$c: red;');
  writeFileSync(join(dir, 'src', 'a.scss'), "@use 'vars'; :host { color: vars.$c; display: flex; } .x { margin: 0 }");
  writeFileSync(join(dir, 'src', 'b.css'), '.y { backdrop-filter: blur(2px) }');
  return dir;
};

// Loads both sheets in a fresh process rooted at `dir`; reports the packages that process loaded.
const script = join(base, 'run.mjs');
writeFileSync(
  script,
  `import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const seen = new Set();
registerHooks({ load(url, ctx, next) { const m = /node_modules\\/(sass|sass-embedded|lightningcss|browserslist)\\//.exec(url); if (m) seen.add(m[1]); return next(url, ctx); } });
const { createCssPipeline } = await import(pathToFileURL(process.argv[2]).href);
const dir = process.cwd();
const load = createCssPipeline();
load.setRoot(dir);
load.preloadSass();
const out = [];
for (const [stem, ext, enc] of [['a', 'scss', 'scoped'], ['b', 'css', 'shadow']]) {
  const r = await load('\\0stencil-css:' + join(dir, 'src', stem) + '?tag=cmp-' + stem + '&encapsulation=' + enc + '&__ext=' + ext, false);
  out.push(r.code, r.deps.map((d) => d.slice(dir.length)));
}
await load.dispose();
await new Promise((r) => setTimeout(r, 50));
console.log(JSON.stringify({ seen: [...seen].sort(), out }));
`,
);
const run = (dir) => {
  const r = spawnSync(process.execPath, [script, join(here, '..', 'vite-css.js')], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
};

test('stylesheet cache: a build where every sheet hits loads neither Sass nor lightningcss, with identical output', () => {
  const dir = makeProject('p1');
  const cold = run(dir);
  assert.ok(cold.seen.includes('sass') && cold.seen.includes('lightningcss'), `a cold build compiles: ${cold.seen}`);
  assert.match(cold.out[0], /sc-cmp-a/);
  const warm = run(dir);
  assert.deepEqual(warm.seen, [], 'a warm build imports no compiler');
  assert.deepEqual(warm.out, cold.out, 'byte-identical, deps included');
  assert.deepEqual(warm.out[1], ['/src/_vars.scss']);
});

test('stylesheet cache: keys are root-relative, a moved checkout still hits', () => {
  const dir = makeProject('p2');
  const cold = run(dir);
  const moved = join(base, 'moved', 'elsewhere');
  mkdirSync(dirname(moved), { recursive: true });
  cpSync(dir, moved, { recursive: true, verbatimSymlinks: true });
  const warm = run(moved);
  assert.deepEqual(warm.seen, [], 'no compiler loaded at the new path');
  assert.deepEqual(warm.out, cold.out);
});

test('stylesheet cache: a changed partial or stylesheet recompiles; a sheet that did not change still hits', () => {
  const dir = makeProject('p3');
  const cold = run(dir);
  writeFileSync(join(dir, 'src', '_vars.scss'), '$c: blue;');
  const edited = run(dir);
  assert.ok(edited.seen.includes('sass'), 'the partial changed: Sass runs');
  assert.match(edited.out[0], /color:\s*(?:blue|#00f)/);
  assert.equal(edited.out[2], cold.out[2], 'the plain sheet is unchanged');
  assert.deepEqual(run(dir).seen, [], 'and the next build hits again');
  writeFileSync(join(dir, 'src', 'b.css'), '.y { color: green }');
  const css = run(dir);
  assert.ok(css.seen.includes('lightningcss') && !css.seen.includes('sass'), 'a changed plain sheet needs lightningcss, not Sass');
  assert.match(css.out[2], /green/);
});

test('stylesheet cache: cache false and a transform function never read or write the disk entries', async () => {
  const dir = makeProject('p4');
  const { createCssPipeline } = await import('../vite-css.js');
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    const id = `\0stencil-css:${join(dir, 'src', 'b')}?tag=cmp-b&encapsulation=none&__ext=css`;
    const off = createCssPipeline({ cache: false });
    await off(id, false);
    const withTransform = createCssPipeline({ transform: (css) => css.replace('blur', 'blur') });
    await withTransform(id, false);
    await withTransform.dispose();
    const cached = join(dir, 'node_modules', '.cache', 'stencilrs', 'css');
    let entries = [];
    try {
      entries = readdirSync(cached);
    } catch {}
    assert.deepEqual(entries, []);
  } finally {
    process.chdir(cwd);
  }
});
