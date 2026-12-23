// Vite 8's `experimental.bundledDev` (docs/vite-plugin.md, "Bundled dev mode"): the dev server serves a Rolldown bundle and runs no `handleHotUpdate`.
// Edits of components, stylesheets and shared files reach the page and keep state, and what the plugin did from `handleHotUpdate` still happens.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createLogger, createServer } from 'vite';

import stencilrs from '../vite.js';
import { chromium, skipReason } from './browser-engine.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const base = join(here, '.hmr-bundled-tmp');
mkdirSync(base, { recursive: true });
const tmp = realpathSync(mkdtempSync(join(base, 'p-')));
after(() => rmSync(base, { recursive: true, force: true }));
const skip = skipReason || !chromium ? 'no chromium' : false;

const project = (name, files) => {
  const root = join(tmp, name);
  const put = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  for (const [file, text] of Object.entries(files)) put(file, text);
  return { root, put };
};

/** A bundled dev server, a page on it, and what was logged and sent to it. `run` gets them; all are closed after it. */
const serve = async (root, options, run, { input = 'index.html', path = '' } = {}) => {
  const logs = [];
  const logger = createLogger('silent');
  for (const level of ['info', 'warn', 'error']) logger[level] = (message) => logs.push(`${level}: ${message}`);
  const server = await createServer({
    root,
    configFile: false,
    customLogger: logger,
    experimental: { bundledDev: true },
    build: { rollupOptions: { input: join(root, input) } },
    plugins: stencilrs(options),
    server: { port: 0, host: '127.0.0.1' },
  });
  const browser = await chromium.launch();
  try {
    await server.listen();
    const page = await browser.newPage();
    const errors = [];
    const events = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
      const message = JSON.parse(String(payload));
      if (message.type === 'custom') events.push(`${message.event}${message.data?.tagName ? ` ${message.data.tagName}` : ''}`);
    }));
    page.on('console', (m) => process.env.BD_DEBUG && console.log('CONSOLE', m.text()));
    await page.goto(server.resolvedUrls.local[0] + path);
    await run({ page, server, logs, errors, events }).catch((e) => { if (process.env.BD_DEBUG) console.log(logs, errors); throw e; });
  } finally {
    await browser.close();
    await server.close();
  }
};
/** `check` may fail while the page is between two documents (its first one can be the server's "bundling" page). */
const until = async (what, check, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!(await Promise.resolve().then(check).catch(() => false))) {
    if (Date.now() > end) assert.fail(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

const util = (s) => `export const label = () => '${s}';\n`;
const baseClass = (s) => `import { State } from '@stencil/core';\nexport class Shared { @State() on = false; kind() { return '${s}'; } }\n`;
const types = (t) => `export type Size = ${t};\n`;
const theme = (n) => `$color: rgb(${n}, 0, 0);\n`;
const leafStyle = (n) => `output { color: rgb(${n}, 0, 0); }`;
const leaf = (text) => `import { Component, Prop, State, h } from '@stencil/core';
import { label } from './util';
import { Shared } from './base';
import type { Size } from './types';
@Component({ tag: 'hb-leaf', styleUrl: 'leaf.css', encapsulation: { type: 'scoped' } })
export class Leaf extends Shared {
  @Prop() size: Size;
  @State() count = 0;
  render() {
    return <div><button onClick={() => this.count++}>{this.count}</button><output>${text} {label()} {this.kind()} {typeof this.size}</output></div>;
  }
}
`;
// Shadow, with a Sass partial, and a leaf inside its shadow root.
const outer = `import { Component, State, h } from '@stencil/core';
@Component({ tag: 'hb-outer', styleUrl: 'outer.scss', encapsulation: { type: 'shadow' } })
export class Outer {
  @State() count = 0;
  render() { return <div><em onClick={() => this.count++}>{this.count}</em><hb-leaf size="5"></hb-leaf></div>; }
}
`;

for (const runtime of ['stencil', 'stencilrs']) {
  test(`bundled dev: component, stylesheet and shared-file edits update the page and keep state: ${runtime} runtime`, { skip }, async () => {
    const { root, put } = project(`edits-${runtime}`, {
      'util.ts': util('util0'),
      'base.ts': baseClass('base0'),
      'types.ts': types('string'),
      'theme.scss': theme(10),
      'leaf.css': leafStyle(10),
      'outer.scss': `@use './theme' as *;\nem { color: $color; }\n`,
      'leaf.tsx': leaf('leaf0'),
      'outer.tsx': outer,
      'listen.ts': `(globalThis as any).hmr = [];\nimport.meta.hot?.on('stencil:hmr', (d) => (globalThis as any).hmr.push(d.tagName));\n`,
      'index.html': `<!doctype html><title>t</title><hb-leaf size="5"></hb-leaf><hb-outer></hb-outer><script type="module">import './listen.ts'; import './leaf.tsx'; import './outer.tsx';</script>`,
    });
    await serve(root, { runtime }, async ({ page, errors, events }) => {
      await page.waitForFunction(() => !!document.querySelector('hb-outer')?.shadowRoot?.querySelector('hb-leaf output'));
      await page.evaluate(() => {
        globalThis.sameDocument = true;
        const inner = () => document.querySelector('hb-outer').shadowRoot;
        globalThis.leaves = () => [document.querySelector('hb-leaf'), inner().querySelector('hb-leaf')];
        globalThis.outputs = () => globalThis.leaves().map((l) => l?.querySelector('output')?.textContent.replace(/\s+/g, ' '));
        globalThis.em = () => inner().querySelector('em');
        globalThis.counts = () => [...globalThis.leaves().map((l) => l.querySelector('button').textContent), globalThis.em().textContent].join();
        globalThis.leaves().forEach((l) => l.querySelector('button').click());
        globalThis.em().click();
      });
      const shows = (text) =>
        until(`the leaves show ${text}`, () => page.evaluate((t) => globalThis.outputs().every((o) => o === t), text));
      const colored = (what, color) => until(`${what} is ${color}`, () => page.evaluate(([w, c]) => (w === 'em' ? [globalThis.em()] : globalThis.leaves().map((l) => l.querySelector('output'))).every((el) => getComputedStyle(el).color === c), [what, color]));
      await shows('leaf0 util0 base0 string');
      await until('the state is set', () => page.evaluate(() => globalThis.counts() === '1,1,1'));

      put('leaf.tsx', leaf('leaf1'));
      await shows('leaf1 util0 base0 string');
      assert.ok(events.includes('stencil:hmr hb-leaf'), `stencil:hmr, got ${events}`);
      assert.deepEqual(await page.evaluate(() => globalThis.hmr), ['hb-leaf']);
      put('util.ts', util('util1'));
      await shows('leaf1 util1 base0 string');
      put('base.ts', baseClass('base1'));
      await shows('leaf1 util1 base1 string');
      put('leaf.css', leafStyle(200));
      await colored('output', 'rgb(200, 0, 0)');
      put('theme.scss', theme(150));
      await colored('em', 'rgb(150, 0, 0)');
      // A stylesheet that does not compile, then one that does.
      put('leaf.css', 'output { color:');
      put('theme.scss', '$color: ;\n');
      await new Promise((r) => setTimeout(r, 500));
      put('leaf.css', leafStyle(90));
      put('theme.scss', theme(80));
      await colored('output', 'rgb(90, 0, 0)');
      await colored('em', 'rgb(80, 0, 0)');

      assert.equal(await page.evaluate(() => globalThis.counts()), '1,1,1', 'state kept');
      assert.ok(await page.evaluate(() => globalThis.sameDocument), 'no reload');
      // A type is in no import of the output: only the compile read it. It decides how an attribute is parsed, so a new page shows it.
      put('types.ts', types('number'));
      await until('a new page has the new type', async () => {
        await page.reload();
        return page.waitForFunction(() => /number/.test(document.querySelector('hb-leaf output')?.textContent), null, { timeout: 1000 }).then(() => true, () => false);
      });
      assert.deepEqual(errors, []);
    });
  });
}

test('bundled dev: lazy.dev is ignored with a warning and the components load', { skip }, async () => {
  const { root, put } = project('lazy', {
    'tag.tsx': `import { Component, h } from '@stencil/core';\n@Component({ tag: 'hb-lazy' })\nexport class C { render() { return <b>one</b>; } }\n`,
    'main.ts': `import './tag';\n`,
    'index.html': `<!doctype html><title>t</title><hb-lazy></hb-lazy><script type="module" src="./main.ts"></script>`,
  });
  await serve(root, { runtime: 'stencilrs', lazy: { dev: true } }, async ({ page, logs, errors }) => {
    const text = () => page.evaluate(() => document.querySelector('hb-lazy').textContent);
    await until('the component renders', async () => (await text()) === 'one');
    put('tag.tsx', `import { Component, h } from '@stencil/core';\n@Component({ tag: 'hb-lazy' })\nexport class C { render() { return <b>two</b>; } }\n`);
    await until('the edit shows', async () => (await text()) === 'two');
    assert.equal(logs.filter((l) => /lazy\.dev is ignored under experimental\.bundledDev/.test(l)).length, 1, logs.join('\n'));
    assert.deepEqual(errors, []);
  });
});

const repo = join(here, '..');

test('bundled dev: docs follow an edit, and the type check runs again', { skip }, async () => {
  const docCmp = (doc) => `import { Component, h } from '@stencil/core';\nimport { n } from './value';\n/** ${doc} */\n@Component({ tag: 'hb-docs' })\nexport class C { render() { return <b>{n}</b>; } }\n`;
  const { root, put } = project('docs', {
    'tsconfig.json': JSON.stringify({ compilerOptions: { noEmit: true, strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', skipLibCheck: true, experimentalDecorators: true, jsx: 'react-jsx', jsxImportSource: '@stencil/core', types: [] }, include: ['src'] }),
    'src/value.ts': `export const n: number = 1;\n`,
    'src/cmp.tsx': docCmp('first'),
    'src/main.ts': `import './cmp';\nimport docs from '@stencil/unplugin/docs';\nconst show = (d: any) => (document.title = d.modules[0].declarations[0].description);\nshow(docs);\n// @ts-ignore\nimport.meta.hot?.accept('@stencil/unplugin/docs', (m: any) => show(m.default));\n`,
    'index.html': `<!doctype html><title>t</title><hb-docs></hb-docs><script type="module" src="./src/main.ts"></script>`,
  });
  mkdirSync(join(root, 'node_modules', '@stencil'), { recursive: true });
  for (const name of ['typescript', '@stencil/core']) symlinkSync(join(repo, 'node_modules', name), join(root, 'node_modules', name), 'junction');
  const cwd = process.cwd();
  process.chdir(root); // the docs scan reads the working directory
  try {
    await serve(root, { docs: true, typecheck: { bin: 'tsc' }, dts: true, verbose: true }, async ({ page, logs, events }) => {
      await until('the docs', async () => (await page.title()) === 'first');
      await until('the first type check', () => logs.some((l) => l.includes('typecheck passed')));
      put('src/cmp.tsx', docCmp('second'));
      await until('the docs after the edit', async () => (await page.title()) === 'second');
      assert.ok(events.includes('stencil:docs-update'), `${events}`);
      put('src/value.ts', `export const n: number = 'x';\n`);
      await until('the type error', () => logs.some((l) => l.startsWith('error') && l.includes('TS2322')));
      // `dts` is for a build's output, as without bundled dev.
      assert.deepEqual(logs.filter((l) => l.includes('components.d.ts: analysed')), []);
    });
  } finally {
    process.chdir(cwd);
  }
});

const pageCmp = (text) => `import { Component, State, h } from '@stencil/core';
import { Page } from '@popcorn245/stencilrs/page';
@Page({ route: '/' })
@Component({ tag: 'hb-page', encapsulation: { type: 'shadow' } })
export class HomePage {
  @State() count = 0;
  render() { return <button onClick={() => this.count++}>${text} {this.count}</button>; }
}
`;

test('bundled dev: pages are served with the bundle\'s scripts, hydrate, and follow an edit', { skip }, async () => {
  const { root, put } = project('pages', {
    'src/page.tsx': pageCmp('home'),
    'src/main.ts': `import './page';\n`,
    'src/entry-server.ts': `import './page';\n`,
    'index.html': `<!doctype html><html><head><!--rs-head--></head><body><!--rs-page--><script type="module" src="/src/main.ts"></script></body></html>`,
  });
  await serve(root, { runtime: 'stencilrs', stringRenderer: true, pages: true }, async ({ page, errors, logs }) => {
    const button = () => page.evaluate(() => document.querySelector('hb-page')?.shadowRoot?.querySelector('button')?.textContent);
    const clicked = async (text) => {
      await until(`${text} hydrates`, async () => {
        await page.evaluate(() => document.querySelector('hb-page')?.shadowRoot?.querySelector('button')?.click()).catch(() => {});
        return (await button().catch(() => ''))?.match(new RegExp(`^${text} [1-9]`));
      });
    };
    await clicked('home');
    put('src/page.tsx', pageCmp('edited'));
    await clicked('edited');
    // The shell is rendered with the new module too.
    assert.match(await (await page.request.get(page.url())).text(), /edited /);
    assert.deepEqual(errors, []);
    assert.deepEqual(logs.filter((l) => l.startsWith('error')), []);
  });
});

test('bundled dev: pages warns about a template that is not a build input', { skip }, async () => {
  const { root } = project('pages-shell', {
    'src/page.tsx': pageCmp('home'),
    'src/entry-server.ts': `import './page';\n`,
    'index.html': `<!doctype html><title>t</title>`,
    'shell.html': `<!doctype html><html><head><!--rs-head--></head><body><!--rs-page--></body></html>`,
  });
  await serve(root, { runtime: 'stencilrs', stringRenderer: true, pages: { template: 'shell.html' } }, async ({ logs }) => {
    await until('the warning', () => logs.some((l) => /add it to build\.rollupOptions\.input/.test(l)));
  });
});

for (const runtime of ['stencil', 'stencilrs']) {
  test(`bundled dev: a stylesheet edit reaches every mode, new instances and a stylesheet that was empty, without running the component again: ${runtime} runtime`, { skip }, async () => {
    const cmp = (tag, encapsulation, style, text) => `import { Component, h, setMode } from '@stencil/core';\nsetMode(() => 'md');\n(window as any).ran = ((window as any).ran || 0) + 1;\n@Component({ tag: '${tag}', ${style}, encapsulation: { type: '${encapsulation}' } })\nexport class C { render() { return <div><i>${text}</i></div>; } }\n`;
    const modes = `styleUrls: { ios: 'm.ios.scss', md: 'm.md.scss' }`;
    const { root, put } = project(`styles-${runtime}`, {
      '_vars.scss': '$n: 10;',
      'm.ios.scss': `@use 'vars' as *;\ni { color: rgb($n, 1, 0); }`,
      'm.md.scss': `@use 'vars' as *;\ni { color: rgb($n, 2, 0); }`,
      'empty.css': '',
      'shadow.tsx': cmp('hb-shadow', 'shadow', modes, 'one'),
      'empty.tsx': cmp('hb-empty', 'shadow', `styleUrl: 'empty.css'`, 'one'),
      'index.html': `<!doctype html><title>t</title><hb-shadow></hb-shadow><hb-empty></hb-empty><script type="module">import './shadow.tsx'; import './empty.tsx';</script>`,
    });
    await serve(root, { runtime }, async ({ page, errors }) => {
      const colors = () => page.evaluate(() => [...document.querySelectorAll('hb-shadow, hb-empty')].map((el) => { const i = el.shadowRoot?.querySelector('i'); return i && getComputedStyle(i).color; }).join(' '));
      await until('styled', async () => (await colors()).startsWith('rgb(10, 2, 0) rgb('));
      const ran = await page.evaluate(() => { globalThis.sameDocument = true; return globalThis.ran; });
      put('_vars.scss', '$n: 20;');
      await until('the partial', async () => (await colors()).startsWith('rgb(20, 2, 0)'));
      await page.evaluate(() => document.body.prepend(document.createElement('hb-shadow')));
      await until('a new instance', async () => (await colors()).startsWith('rgb(20, 2, 0) rgb(20, 2, 0)'));
      put('empty.css', 'i { color: rgb(30, 0, 0); }');
      await until('the stylesheet that was empty', async () => (await colors()).endsWith('rgb(30, 0, 0)'));
      assert.equal(await page.evaluate(() => globalThis.ran), ran, 'no component module ran again');
      assert.ok(await page.evaluate(() => globalThis.sameDocument), 'no reload');
      // The next edit of the component takes the new style with it.
      put('shadow.tsx', cmp('hb-shadow', 'shadow', modes, 'two'));
      await until('the component edit', () => page.evaluate(() => document.querySelector('hb-shadow').shadowRoot.querySelector('i').textContent === 'two'));
      assert.match(await colors(), /^rgb\(20, 2, 0\) rgb\(20, 2, 0\)/);
      assert.deepEqual(errors, []);
    });
  });
}

test('bundled dev: a style that cannot be swapped reloads the page, not the bundle beside itself', { skip }, async () => {
  const { root } = project('unswappable', {
    'plain.tsx': `import { Component, h } from '@stencil/core';\n@Component({ tag: 'hb-plain' })\nexport class C { render() { return <b>plain</b>; } }\n`,
    'index.html': `<!doctype html><title>t</title><hb-plain></hb-plain><script type="module">import './plain.tsx';</script>`,
  });
  await serve(root, {}, async ({ page, server, errors }) => {
    await until('rendered', () => page.evaluate(() => document.querySelector('hb-plain').textContent === 'plain'));
    await page.evaluate(() => (globalThis.sameDocument = true));
    // As for a stylesheet of a component on the page that the runtime has no sheet or `<style>` of.
    server.ws.send({ type: 'custom', event: 'stencil:hmr-style', data: { tagName: 'hb-plain', css: 'b { color: red }' } });
    await until('the reload', () => page.evaluate(() => !globalThis.sameDocument).catch(() => false));
    await until('rendered again', () => page.evaluate(() => document.querySelector('hb-plain')?.textContent === 'plain').catch(() => false));
    assert.deepEqual(errors, []);
  });
});
