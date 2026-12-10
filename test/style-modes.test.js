// Style modes (`styleUrls: { ios, md }`) on the stencilrs runtime: the compiler emits every mode, the runtime picks the
// element's mode (`setMode`), one sheet per component and mode, on the client (Chromium), the happy-dom server and the string renderer.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { transpile } from '../index.js';
import { createRenderer } from '../runtime-server.js';
import { createStringRenderer } from '../runtime-string.js';

const SRC = (tag, enc, extra = '') => `import { Component, h } from '@stencil/core';
@Component({ tag: '${tag}', styleUrls: { ios: '${tag}.ios.css', md: ['${tag}.md.css'] }${extra}, encapsulation: { type: '${enc}' } })
export class C { render() { return <p class="x">${tag.endsWith('-sl') ? '<slot />' : ''}hi</p>; } }`;

const compile = (tag, enc, extra) => {
  const { code, diagnostics } = transpile(SRC(tag, enc, extra), { file: `${tag}.tsx`, componentExport: 'stencilrs' });
  assert.deepEqual(diagnostics, []);
  return code;
};

test('compiler: every style mode is emitted, keyed by mode', () => {
  const code = compile('mode-a', 'shadow');
  assert.match(code, /import __rs_ModeAIosStyle0 from "\.\/mode-a\.ios\.css\?tag=mode-a&mode=ios&encapsulation=shadow"/);
  assert.match(code, /import __rs_ModeAMdStyle0 from "\.\/mode-a\.md\.css\?tag=mode-a&mode=md&encapsulation=shadow"/);
  assert.match(code, /style: \{\s*"ios": \[__rs_ModeAIosStyle0\],\s*"md": \[__rs_ModeAMdStyle0\]\s*\}/);
});

test('compiler: a mode-less style stays a plain list; alongside modes it is `$`', () => {
  const plain = transpile(`import { Component, h } from '@stencil/core';\n@Component({ tag: 'mode-b', styleUrl: 'b.css' })\nexport class B { render() { return <p/>; } }`, { file: 'mode-b.tsx', componentExport: 'stencilrs' }).code;
  assert.match(plain, /style: \[__rs_ModeBStyle0\]/);
  const both = transpile(`import { Component, h } from '@stencil/core';\n@Component({ tag: 'mode-b', styleUrls: { $: 'b.css', md: 'b.md.css' } })\nexport class B { render() { return <p/>; } }`, { file: 'mode-b.tsx', componentExport: 'stencilrs' }).code;
  assert.match(both, /style: \{\s*"\$": \[__rs_ModeBStyle0\],\s*"md": \[__rs_ModeBMdStyle0\]\s*\}/);
});

/** The compiled component with its style imports replaced by modules returning `<mode> <tag>` CSS and the runtime import by `runtime`. */
const bundle = (runtime, tags) => {
  const dir = mkdtempSync(join(tmpdir(), 'rs-modes-'));
  const files = [];
  for (const [tag, enc] of tags) {
    const code = compile(tag, enc)
      .replace(/import (\w+) from "[^"]*\.(ios|md)\.css\?[^"]*";/g, (_, id, mode) => `const ${id} = () => ${JSON.stringify(`.${mode}-${tag}{color:red}${enc === 'scoped' ? `.sc-${tag}-${mode}{color:blue}.sc-${tag}-${mode}-h{display:block}` : ''}`)};`)
      .replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(runtime));
    const file = join(dir, `${tag}.mjs`);
    writeFileSync(file, `${code}\nimport { setMode } from ${JSON.stringify(runtime)};\nsetMode((el) => (globalThis.__rsAttr && el.getAttribute('mode')) || globalThis.__rsMode);\n`);
    files.push(pathToFileURL(file).href);
  }
  return () => Promise.all(files.map((f) => import(f)));
};
const TAGS = [['mode-sh', 'shadow'], ['mode-sc', 'scoped']];
const SLOT_TAGS = [...TAGS, ['mode-sl', 'scoped']];
const PAGE = '<mode-sh></mode-sh><mode-sc></mode-sc>';
const strip = (html) => html.replace(/<!--[^>]*-->/g, '').replace(/ s-rs="\d+"/g, '');

const checkServer = async (render) => {
  globalThis.__rsAttr = false;
  globalThis.__rsMode = 'md';
  const md = strip(await render(PAGE));
  assert.match(md, /<style sty-id="mode-sc-md">\.md-mode-sc\{color:red\}\.sc-mode-sc-md\{color:blue\}\.sc-mode-sc-md-h\{display:block\}<\/style>/);
  assert.match(md, /<template shadowrootmode="open"><style sty-id="mode-sh-md">\.md-mode-sh\{color:red\}<\/style>/);
  assert.doesNotMatch(md, /ios/);
  globalThis.__rsMode = 'ios';
  const ios = strip(await render(PAGE));
  assert.match(ios, /sty-id="mode-sh-ios">\.ios-mode-sh\{color:red\}/);
  assert.match(ios, /sty-id="mode-sc-ios">\.ios-mode-sc/);
  assert.doesNotMatch(ios, /md-mode/);
  // no resolver result: the mode-less style, and there is none
  globalThis.__rsMode = undefined;
  assert.doesNotMatch(strip(await render(PAGE)), /<style/);
};

// Two modes of one scoped component on one page: each element has its own mode's scope (Stencil's getScopeId), the host `-h`, the slot's container `-s`.
const checkScopes = async (render) => {
  globalThis.__rsMode = 'md';
  globalThis.__rsAttr = true;
  const html = strip(await render('<mode-sl mode="ios"><b>a</b></mode-sl><mode-sl></mode-sl>'));
  assert.match(html, /<mode-sl[^>]* class="sc-mode-sl-ios-h[ "][^>]*><p class="x sc-mode-sl-ios sc-mode-sl-ios-s"[^>]*><b[^>]*>a<\/b>hi<\/p><\/mode-sl>/);
  assert.match(html, /<mode-sl[^>]* class="sc-mode-sl-md-h[ "][^>]*><p class="x sc-mode-sl-md sc-mode-sl-md-s"[^>]*>hi<\/p><\/mode-sl>/);
  assert.doesNotMatch(html, /sc-mode-sl[ "]|sc-mode-sl-h[ "]/);
  globalThis.__rsAttr = false;
};

test('server (happy-dom): the style of the element\'s mode, scope classes of its mode', async () => {
  const render = await createRenderer(bundle(new URL('../runtime.js', import.meta.url).href, SLOT_TAGS), { lazyDefine: null });
  await checkServer(render);
  await checkScopes(render);
});

test('server (string renderer): the same CSS per mode', async () => {
  const render = await createStringRenderer(bundle(new URL('../runtime-string.js', import.meta.url).href, TAGS), { lazyDefine: null });
  await checkServer(render);
  globalThis.__rsMode = 'md';
  assert.match(strip(await render(PAGE)), /<mode-sc class="sc-mode-sc-md-h[ "][^>]*><p class="x sc-mode-sc-md"[^>]*>hi<\/p>/);
});

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch {
  // no browser here
}

test('client: one sheet per component and mode, the element\'s mode picks, each mode has its own scope classes', { skip: !chromium && 'playwright not installed' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rs-modes-'));
  void dir;
  const files = { '/runtime.js': (await import('node:fs')).readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'), '/runtime-hydrate.js': (await import('node:fs')).readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8') };
  for (const [tag, enc] of SLOT_TAGS) {
    files[`/${tag}.js`] = compile(tag, enc)
      .replace(/import (\w+) from "[^"]*\.(ios|md)\.css\?[^"]*";/g, (_, id, mode) => `const ${id} = () => ${JSON.stringify(`.${mode}-${tag}{color:red}${enc === 'scoped' ? `.sc-${tag}-${mode}{color:blue}.sc-${tag}-${mode}-h{display:block}` : ''}`)};`)
      .replaceAll('"@popcorn245/stencilrs/runtime"', '"/runtime.js"');
  }
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || (await import('node:fs')).existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('http://rs.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><mode-sh></mode-sh><mode-sh mode="ios"></mode-sh><mode-sh mode="ios"></mode-sh><mode-sc mode="ios"></mode-sc><mode-sc></mode-sc><mode-sl mode="ios"><b>a</b></mode-sl><mode-sl></mode-sl></body></html>' });
      return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
    });
    await page.goto('http://rs.test/');
    const out = await page.evaluate(async () => {
      const { setMode } = await import('/runtime.js');
      setMode((el) => el.getAttribute('mode') || 'md');
      await Promise.all(['mode-sh', 'mode-sc', 'mode-sl'].map((t) => import(`/${t}.js`).then(() => customElements.whenDefined(t))));
      await Promise.all([...document.querySelectorAll('mode-sh, mode-sc, mode-sl')].map((e) => e.componentOnReady()));
      const sheets = [...document.querySelectorAll('mode-sh')].map((e) => e.shadowRoot.adoptedStyleSheets.map((s) => s.cssRules[0].cssText));
      return {
        sheets,
        shared: document.querySelectorAll('mode-sh')[1].shadowRoot.adoptedStyleSheets[0] === document.querySelectorAll('mode-sh')[2].shadowRoot.adoptedStyleSheets[0],
        distinct: document.querySelectorAll('mode-sh')[0].shadowRoot.adoptedStyleSheets[0] !== document.querySelectorAll('mode-sh')[1].shadowRoot.adoptedStyleSheets[0],
        injected: [...document.head.querySelectorAll('style[sty-id]')].map((s) => [s.getAttribute('sty-id'), s.textContent]),
        cls: [...document.querySelectorAll('mode-sc, mode-sl')].map((e) => e.className),
        inner: [...document.querySelectorAll('mode-sc p, mode-sl p')].map((e) => e.className),
        slotted: document.querySelector('mode-sl p').innerHTML,
        color: getComputedStyle(document.querySelector('mode-sc p')).color,
      };
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(out.sheets, [['.md-mode-sh { color: red; }'], ['.ios-mode-sh { color: red; }'], ['.ios-mode-sh { color: red; }']]);
    assert.ok(out.shared && out.distinct);
    assert.deepEqual(out.injected.map(([id]) => id).sort(), ['mode-sc-ios', 'mode-sc-md', 'mode-sl-ios', 'mode-sl-md']);
    assert.ok(out.injected.every(([id, css]) => css.includes(`.sc-${id}{color:blue}`) && css.includes(`.sc-${id}-h{display:block}`)));
    assert.deepEqual(out.cls, ['sc-mode-sc-ios-h hydrated', 'sc-mode-sc-md-h hydrated', 'sc-mode-sl-ios-h hydrated', 'sc-mode-sl-md-h hydrated']);
    assert.deepEqual(out.inner, ['x sc-mode-sc-ios', 'x sc-mode-sc-md', 'x sc-mode-sl-ios sc-mode-sl-ios-s', 'x sc-mode-sl-md sc-mode-sl-md-s']);
    assert.match(out.slotted, /^<b>a<\/b><!--rs-->hi$/);
    assert.equal(out.color, 'rgb(0, 0, 255)');
  } finally {
    await browser.close();
  }
});

test('hydration: server-rendered mode styles are adopted per mode and the server <style> elements go', { skip: !chromium && 'playwright not installed' }, async () => {
  const { readFileSync, existsSync } = await import('node:fs');
  const render = await createRenderer(bundle(new URL('../runtime.js', import.meta.url).href, SLOT_TAGS), { lazyDefine: null });
  globalThis.__rsMode = 'ios';
  const html = await render(PAGE + '<mode-sl><b>a</b></mode-sl>');
  globalThis.__rsMode = undefined;
  assert.match(html, /sty-id="mode-sh-ios"/);
  const files = { '/runtime.js': readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'), '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8') };
  for (const [tag, enc] of SLOT_TAGS) {
    files[`/${tag}.js`] = compile(tag, enc)
      .replace(/import (\w+) from "[^"]*\.(ios|md)\.css\?[^"]*";/g, (_, id, mode) => `const ${id} = () => ${JSON.stringify(`.${mode}-${tag}{color:red}${enc === 'scoped' ? `.sc-${tag}-${mode}{color:blue}.sc-${tag}-${mode}-h{display:block}` : ''}`)};`)
      .replaceAll('"@popcorn245/stencilrs/runtime"', '"/runtime.js"');
  }
  const browser = await chromium.launch({ executablePath: existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('http://rs.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head></head><body>${html}</body></html>` });
      return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
    });
    await page.goto('http://rs.test/');
    const out = await page.evaluate(async () => {
      const { setMode } = await import('/runtime.js');
      setMode(() => 'ios');
      const p = document.querySelector('mode-sc p');
      await Promise.all(['mode-sh', 'mode-sc', 'mode-sl'].map((t) => import(`/${t}.js`).then(() => customElements.whenDefined(t))));
      await Promise.all([...document.querySelectorAll('mode-sh, mode-sc, mode-sl')].map((e) => e.componentOnReady()));
      const sh = document.querySelector('mode-sh').shadowRoot;
      return {
        scopes: [...document.querySelectorAll('mode-sc, mode-sc p, mode-sl, mode-sl p')].map((e) => e.className.replace(' hydrated', '')),
        kept: p === document.querySelector('mode-sc p'),
        adopted: sh.adoptedStyleSheets.map((s) => s.cssRules[0].cssText),
        shadowStyles: sh.querySelectorAll('style').length,
        headStyles: [...document.querySelectorAll('style[sty-id]')].map((s) => s.getAttribute('sty-id')),
      };
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(out, { scopes: ['sc-mode-sc-ios-h', 'x sc-mode-sc-ios', 'sc-mode-sl-ios-h', 'x sc-mode-sl-ios sc-mode-sl-ios-s'], kept: true, adopted: ['.ios-mode-sh { color: red; }'], shadowStyles: 0, headStyles: ['mode-sl-ios', 'mode-sc-ios'] });
  } finally {
    await browser.close();
  }
});
