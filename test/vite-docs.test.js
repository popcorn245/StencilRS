// `docs`, `types`, `include` and `exclude` of the Vite plugin, without @stencil/unplugin: the output is
// @stencil/unplugin's (compared here with a build of the same project through it), and TypeScript is
// never loaded while every file compiles in stencilrs.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'vite';

import { createFileFilter, globFileFilter } from '../vite-project.js';
import stencilrs from '../vite.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const project = mkdtempSync(join(tmpdir(), 'stencilrs-docs-'));
after(() => rmSync(project, { recursive: true, force: true }));

const write = (name, text) => {
  const file = join(project, name);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
};

write('src/types.ts', `export interface Row { id: string }\nexport type Size = 'sm' | 'lg';\n`);
write(
  'src/panel/panel.tsx',
  `import { Component, Prop, Event, EventEmitter, Method, State, h } from '@stencil/core';
import { Row, Size } from '../types';

/**
 * A panel.
 * @slot header - The top.
 * @part body - The body.
 * @virtualProp {"ios" | "md"} mode - The mode.
 */
@Component({ tag: 'doc-panel', styleUrl: 'panel.scss', encapsulation: { type: 'shadow' } })
export class DocPanel {
  /** The size. */
  @Prop() size: Size = 'sm';
  /** Rows. */
  @Prop() rows: Row[] = [];
  /** Shown. */
  @Prop({ reflect: true }) open = false;
  /** @deprecated Use open. */
  @Prop() label: string = 'x';
  @Prop() get kind(): string { return 'k'; }
  @State() hidden = false;
  /** Picked. */
  @Event() picked!: EventEmitter<Row>;
  /** Closes it. */
  @Method() async close(force: boolean = false): Promise<void> { this.hidden = !force; }
  render() { return <div part="body"><slot name="header" /><slot /></div>; }
}
`,
);
write(
  'src/panel/panel.scss',
  `/**
 * @prop --panel-gap: The gap between rows.
 */
:host {
  /** The panel colour. */
  --panel-color: red;
  display: block;
}
@property --panel-angle {
  syntax: "<angle>";
  initial-value: 0deg;
  inherits: false;
}
`,
);
write(
  'src/plain/plain.tsx',
  `import { Component, Prop, Event, EventEmitter, h } from '@stencil/core';
@Component({ tag: 'doc-plain' })
export class DocPlain {
  @Prop() name?: string;
  @Prop() count: number = 3;
  @Prop() required!: string;
  @Event({ bubbles: false }) changed!: EventEmitter<{ id: number }>;
  render() { return <slot />; }
}
`,
);
write('src/excluded/skipped.tsx', `import { Component, h } from '@stencil/core';\n@Component({ tag: 'doc-skipped' })\nexport class DocSkipped { render() { return <p>skipped</p>; } }\n`);
// A decorated class that is no component (a base class): nothing to document, and no reason to ask Stencil's compiler.
write('src/base/base.ts', `import { Prop } from '@stencil/core';\nexport class DocBase {\n  @Prop() shared?: string;\n}\n`);
write('entry.js', `import cem from '@stencil/unplugin/docs';\nexport default cem;\n`);

const bundle = async (plugins, entry = 'entry.js') => {
  const result = await build({
    root: project,
    configFile: false,
    logLevel: 'silent',
    plugins,
    build: { write: false, minify: false, lib: { entry: join(project, entry), formats: ['es'], fileName: 'out' }, rollupOptions: { external: [/^@stencil\/core/] } },
  });
  return [result].flat()[0].output.find((o) => o.type === 'chunk').code;
};
const manifestOf = async (code) => (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
const types = () => readFileSync(join(project, 'src', 'components.d.ts'), 'utf8');

// @stencil/unplugin adds `@default` and `@readonly` to a prop's tags after its docs are made; `stencil build` (docs-json) has them first.
const withoutGeneratedTags = (value) => {
  if (Array.isArray(value)) return value.map(withoutGeneratedTags);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === 'tags' && Array.isArray(v)) {
        const kept = v.filter((t) => t.name !== 'default' && t.name !== 'readonly');
        if (kept.length) out[k] = kept;
      } else out[k] = withoutGeneratedTags(v);
    }
    return out;
  }
  return value;
};

test('include and exclude filter as @rollup/pluginutils does', () => {
  const root = process.cwd().replaceAll('\\', '/');
  // The filter is @rollup/pluginutils' own when it is installed; the matcher written for an install without it agrees with it.
  const paths = ['src/a.tsx', 'src/a/b.tsx', 'src/a/b.spec.tsx', 'src/legacy/b.tsx', 'lib/b.tsx', 'lib/special.ts', 'src/b/c.ts', 'src/c/c.ts', 'src/.hidden/a.tsx', 'node_modules/x/a.tsx', 'src/a.d.ts'].map((p) => `${root}/${p}`);
  const cases = [
    [[/\.tsx?$/], ['node_modules/**']],
    [['src/**/*.tsx', /special\.ts$/], ['**/*.spec.tsx', 'src/legacy/**']],
    ['src/{a,b}/*.ts', undefined],
    ['src/**', ['**/*.d.ts', 'src/[a-b]/**']],
    [undefined, 'src/?/*.ts'],
    ['./src/*.tsx', undefined],
  ];
  for (const [include, exclude] of cases) {
    const real = createFileFilter(include, exclude);
    const own = globFileFilter(include, exclude);
    for (const p of [...paths, '\0virtual']) assert.equal(own(p), real(p), `${JSON.stringify([String(include), String(exclude)])} on ${p}`);
  }
  const both = createFileFilter([/\.tsx?$/], ['node_modules/**']);
  assert.equal(both(`${root}/src/a.tsx`), true);
  assert.equal(both(`${root}/node_modules/x/a.tsx`), false, 'node_modules/** is the default exclude');
  assert.equal(both('\0virtual'), false);
  const some = createFileFilter(['src/**/*.tsx', /special\.ts$/], ['**/*.spec.tsx', 'src/legacy/**']);
  assert.equal(some(`${root}/src/a/b.tsx`), true);
  assert.equal(some(`${root}/src/a/b.spec.tsx`), false);
  assert.equal(some(`${root}/src/legacy/b.tsx`), false);
  assert.equal(some(`${root}/lib/b.tsx`), false, 'not matched by include');
  assert.equal(some(`${root}/lib/special.ts`), true, 'a RegExp include');
  assert.equal(createFileFilter('src/{a,b}/*.ts')(`${root}/src/b/c.ts`), true);
  assert.equal(createFileFilter('src/{a,b}/*.ts')(`${root}/src/c/c.ts`), false);
});

test('docs and types: stencilrs writes what @stencil/unplugin writes', async () => {
  const cwd = process.cwd();
  process.chdir(project);
  try {
    const { stencilVite } = await import('@stencil/unplugin');
    const expectedCem = await manifestOf(await bundle([stencilVite({ docs: true, types: true })]));
    const expectedTypes = types();
    rmSync(join(project, 'src', 'components.d.ts'));

    const ours = await manifestOf(await bundle([stencilrs({ docs: true, types: true, resolveImports: false })]));
    if (process.versions.bun) {
      // Unplugin's components follow the order the directory was listed in, which Node sorts and Bun does not. Ours are checked on their own, below.
      const at = (m) => ours.modules.findIndex((o) => o.path === m.path);
      expectedCem.modules.sort((a, b) => at(a) - at(b));
    }
    assert.equal(types(), expectedTypes, 'components.d.ts');
    assert.deepEqual(withoutGeneratedTags(ours), withoutGeneratedTags(expectedCem), 'the manifest');
    assert.equal(JSON.stringify(withoutGeneratedTags(ours)), JSON.stringify(withoutGeneratedTags(expectedCem)), 'the manifest, key order too');
    // The shapes this covers.
    assert.deepEqual(ours.modules.map((m) => m.path).sort(), ['src/panel/panel.tsx', 'src/plain/plain.tsx', 'src/excluded/skipped.tsx'].sort());
    const panel = ours.modules.find((m) => m.path === 'src/panel/panel.tsx').declarations[0];
    assert.deepEqual(panel.cssProperties.map((c) => c.name).sort(), ['--panel-angle', '--panel-color', '--panel-gap']);
    assert.deepEqual(panel.slots.map((s) => s.name), ['', 'header']);
    assert.deepEqual(panel.cssParts.map((s) => s.name), ['body']);
  } finally {
    process.chdir(cwd);
  }
});

test('docs and types never import TypeScript, Stencil\'s compiler or @stencil/unplugin when every file compiles in Rust', () => {
  // A module load hook sees every ESM module that is loaded (finding where @stencil/unplugin is, to reach the
  // @rollup/pluginutils it depends on, loads nothing); CommonJS goes through `require.cache`.
  const hook = `export async function load(url, context, next) {
    if (/[\\\\/]node_modules[\\\\/]typescript[\\\\/]|@stencil[\\\\/]core[\\\\/](dist[\\\\/])?compiler|@stencil[\\\\/]unplugin[\\\\/]dist[\\\\/]/.test(url)) process.stderr.write('IMPORTED ' + url + '\\n');
    return next(url, context);
  }`;
  const script = `
    import { register, createRequire } from 'node:module';
    register('data:text/javascript,' + encodeURIComponent(${JSON.stringify(hook)}));
    const { build } = await import('vite');
    const { default: stencilrs } = await import(${JSON.stringify(pathToFileURL(join(repo, 'vite.js')).href)});
    process.chdir(${JSON.stringify(project)});
    const out = await build({ root: ${JSON.stringify(project)}, configFile: false, logLevel: 'silent',
      plugins: [stencilrs({ docs: true, types: true, include: [/\\.tsx?$/], exclude: ['node_modules/**'] })],
      build: { write: false, lib: { entry: ${JSON.stringify(join(project, 'entry.js'))}, formats: ['es'], fileName: 'out' }, rollupOptions: { external: [/^@stencil\\/core/] } } });
    const require = createRequire(import.meta.url);
    const loaded = Object.keys(require.cache).filter((f) => /[\\\\/]node_modules[\\\\/]typescript[\\\\/]|@stencil[\\\\/]core[\\\\/](dist[\\\\/])?compiler|@stencil[\\\\/]unplugin[\\\\/]dist[\\\\/]/.test(f));
    process.stderr.write('CJS ' + loaded.length + ' ' + ([out].flat()[0].output[0].code.includes('doc-panel') ? 'docs-ok' : 'docs-missing') + '\\n');
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: repo, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stderr, /IMPORTED/, run.stderr);
  assert.match(run.stderr, /CJS 0 docs-ok/);
});

test('exclude keeps a file out of the compile and out of the docs; include limits both to what it names', async () => {
  const cwd = process.cwd();
  process.chdir(project);
  try {
    const source = readFileSync(join(project, 'src/excluded/skipped.tsx'), 'utf8');
    const ctx = { addWatchFile() {}, warn() {}, error: (m) => assert.fail(m) };
    const compile = async (options, file) => {
      const [plugin] = stencilrs(options);
      return plugin.transform.call(ctx, source, join(project, file));
    };
    const plain = await compile({}, 'src/excluded/skipped.tsx');
    assert.match(plain.code, /defineCustomElement/, 'compiled without a filter');
    assert.equal(await compile({ exclude: ['src/excluded/**'] }, 'src/excluded/skipped.tsx'), null, 'excluded');
    assert.match((await compile({ exclude: ['src/excluded/**'] }, 'src/elsewhere/skipped.tsx')).code, /defineCustomElement/, 'not excluded');
    assert.equal(await compile({ include: ['src/panel/**'] }, 'src/excluded/skipped.tsx'), null, 'not included');

    const modules = async (options) => (await manifestOf(await bundle([stencilrs({ docs: true, ...options })]))).modules.map((m) => m.path).sort();
    assert.deepEqual(await modules({ exclude: ['src/excluded/**', 'node_modules/**'] }), ['src/panel/panel.tsx', 'src/plain/plain.tsx']);
    assert.deepEqual(await modules({ include: ['src/plain/**'] }), ['src/plain/plain.tsx']);
  } finally {
    process.chdir(cwd);
  }
});

test('a project with CSS-only components is left to @stencil/unplugin', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stencilrs-cssonly-'));
  const cwd = process.cwd();
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'badge.css'), '/** @component css-badge */\n:host { color: red; }\n');
    process.chdir(dir);
    const { createProject } = await import('../vite-project.js');
    const p = createProject({ stencil: { docs: true }, root: dir, resolveImports: true });
    await p.start();
    assert.match(p.unsupported, /CSS-only components/);
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
});

// Many components, one shared types file, names that collide (`Color` twice: `Color1`) or are not plain words (`$`): what the generator skips must not matter.
test('types: names shared by many components, renamed names and names with `$`', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stencilrs-names-'));
  const cwd = process.cwd();
  const put = (name, text) => (mkdirSync(join(dir, name, '..'), { recursive: true }), writeFileSync(join(dir, name), text));
  try {
    put('src/shared.ts', `export interface Color { a: string }\nexport interface ColorMap { b: string }\nexport interface Item$ { c: string }\nexport type Mode = 'a' | 'b';\n`);
    put('src/other.ts', `export interface Color { z: number }\nexport interface Item$ { y: number }\nexport type Mode = 'c';\n`);
    put('entry.js', 'export default 1;\n');
    const names = ['shared', 'other', 'shared', 'other', 'shared'];
    names.forEach((from, i) =>
      put(
        `src/c${i}.tsx`,
        `import { Component, Prop, Event, EventEmitter, Method, h } from '@stencil/core';
import { Color, Item$, Mode } from './${from}';
import { ColorMap } from './shared';
/** Component ${i}. */
@Component({ tag: 'n-c${i}' })
export class NC${i} {
  @Prop() color: Color;
  @Prop() both: Color | ColorMap | Record<string, Color[]>;
  @Prop() item: Item$ | string;
  @Prop() text: 'Color' | Mode = 'Color';
  @Event() picked: EventEmitter<{ color: Color; mode: Mode }>;
  @Method() async take(color: Color, item?: Item$): Promise<ColorMap> { return null; }
  render() { return <p />; }
}
`,
      ),
    );
    process.chdir(dir);
    await build({ root: dir, configFile: false, logLevel: 'silent', plugins: [stencilrs({ types: true })], build: { write: false, lib: { entry: join(dir, 'entry.js'), formats: ['es'], fileName: 'out' } } });
    const out = readFileSync(join(dir, 'src/components.d.ts'), 'utf8');
    assert.match(out, /^import \{ Color, ColorMap, Item\$, Mode \} from ".\/shared";\nimport \{ Color as Color1, Item\$ as Item\$1, Mode as Mode1 \} from ".\/other";$/m);
    names.forEach((from, i) => {
      const body = out.slice(out.indexOf(`    interface NC${i} {`)).split('\n    }\n')[0];
      const [color, mode] = from === 'shared' ? ['Color', 'Mode'] : ['Color1', 'Mode1'];
      assert.ok(body.includes(`"color": ${color};`), body);
      assert.ok(body.includes(`"both": ${color} | ColorMap | Record<string, ${color}[]>;`), body);
      assert.ok(body.includes(`"take": (color: ${color}, item?: Item$) => Promise<ColorMap>;`), body);
      assert.ok(body.includes(`"text": 'Color' | ${mode};`), body);
    });
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the docs are in the order of the file names, however the directory is listed', () => {
  const script = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const list = fs.readdirSync;
    fs.readdirSync = (...args) => list(...args).reverse();
    syncBuiltinESMExports();
    const { createProject } = await import(${JSON.stringify(new URL('../vite-project.js', import.meta.url).href)});
    const p = createProject({ stencil: { docs: true }, root: process.cwd(), resolveImports: true, sassCss: async (source) => source });
    await p.start();
    console.log(JSON.stringify(p.docsComponents().map((c) => c.tag)));
  `;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: project, encoding: 'utf8' });
  const tags = JSON.parse(out.trim().split('\n').at(-1));
  assert.ok(tags.indexOf('doc-skipped') < tags.indexOf('doc-plain') && tags.indexOf('doc-skipped') >= 0, out);
});

test('docs compile each stylesheet once, with the compiler given for the component stylesheets; include alone reads no component', async () => {
  const cwd = process.cwd();
  process.chdir(project);
  try {
    const { createProject } = await import('../vite-project.js');
    const run = async (stencil) => {
      const sheets = [];
      const p = createProject({ stencil, root: project, resolveImports: true, sassCss: async (source, file) => (sheets.push(file), source) });
      await p.start();
      return { p, sheets };
    };
    const docs = await run({ docs: true, exclude: ['node_modules/**', 'src/elsewhere/**'] });
    assert.deepEqual(docs.sheets, [join(project, 'src/panel/panel.scss')]);
    assert.deepEqual(docs.p.docsComponents().map((c) => c.tag), ['doc-skipped', 'doc-plain', 'doc-panel'], 'the order does not depend on which stylesheet is compiled first');
    assert.ok(docs.p.docsComponents()[2].styles.some((s) => s.name === '--panel-color'));
    // An edit reads the stylesheet as it is then.
    await docs.p.changed(join(project, 'src/panel/panel.tsx'));
    assert.equal(docs.sheets.length, 2);
    const filterOnly = await run({ include: ['src/**'] });
    assert.deepEqual(filterOnly.sheets, []);
    assert.deepEqual(filterOnly.p.counts, { stencilrs: 0, stencil: 0 });
    assert.equal(filterOnly.p.unsupported, null);
  } finally {
    process.chdir(cwd);
  }
});
