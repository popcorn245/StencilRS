// Components and pages for the compiled render functions (test/ssr-compiled.test.js). Every page is rendered with the components compiled
// with `ssrRender` and without; the output must be the same, and the same as happy-dom's. `leaf` lists the components the compiler is
// expected to write an `__ssr()` for, so the test fails if coverage quietly drops.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { transpile } from '../index.js';

const c = (tag, body, extra = '') => `import { Component, Prop, State, Host, h, Fragment } from '@stencil/core';
${extra}
@Component({ tag: '${tag}', ${tag.startsWith('c-sh') ? "encapsulation: { type: 'shadow' }, styles: ':host{display:block}'" : tag.startsWith('c-sc') ? "encapsulation: { type: 'scoped' }, styles: '.a{color:red}'" : tag.startsWith('c-ps') ? "encapsulation: { type: 'scoped' }" : ''} })
export class ${tag.replace(/(^|-)(\w)/g, (_, __, l) => l.toUpperCase())} {
${body}
}`;

export const COMPONENTS = {
  // Text parts of every kind of value.
  'c-text': c('c-text', `  @Prop() v: any = 'a';
  @Prop() w: any = 1;
  render() { return <div class="t"><span>{this.v}</span><b>{this.w}</b></div>; }`),
  'c-escape': c('c-escape', `  @Prop() v = '<b>&"x"</b> \\' é ♥ >';
  render() { return <p title="x">{this.v} &gt; text &lt; {'&amp;'}</p>; }`),
  'c-top': c('c-top', `  @Prop() v: any = 'x';
  render() { return <Fragment>{this.v}<i>mid</i>tail {this.v}</Fragment>; }`),
  'c-vals': c('c-vals', `  @Prop() k = 0;
  render() {
    const vals = [null, undefined, false, true, '', 0, NaN, 'x', -0, 1.5, '  sp  ', '0'];
    const v = vals[this.k];
    return <div><i>{v}</i><b>{this.k}</b><em>{v}</em></div>;
  }`),
  'c-static': c('c-static', `  render() { return <div class="s"><span>a</span> <b>b</b></div>; }`),
  'c-multi': c('c-multi', `  @Prop() a: any = 1;
  @Prop() b: any = 2;
  @Prop() d: any = 3;
  @State() n = 0;
  render() { return <section><h2>{this.a}</h2><ul><li>{this.b}</li><li>{this.d}</li><li>{this.n}</li></ul></section>; }`),
  'c-void': c('c-void', `  @Prop() v: any = 'z';
  render() { return <div><br /><hr /><img src="/a.png" alt="" /><span>{this.v}</span></div>; }`),
  // Events, inline and not, and several on one element.
  'c-click': c('c-click', `  @State() n = 0;
  render() { return <button class="b" onClick={() => this.n++}>count {this.n}</button>; }`),
  'c-events': c('c-events', `  @State() n = 0;
  inc = () => this.n++;
  render() { return <div><p onInput={this.inc} onChange={() => this.n++} onClick={this.inc}>{this.n}</p></div>; }`),
  'c-events2': c('c-events2', `  @State() n = 0;
  @Prop() h: any = null;
  inc = () => this.n++;
  render() { return <div><a onClick={this.inc} onKeyDown={() => this.n++}>{this.n}</a><button onClick={this.h}>x</button><button onFocus={() => 1} onClick={() => 2}>y</button></div>; }`),
  'c-handler': c('c-handler', `  @Prop() h: any = () => 1;
  render() { return <button onClick={this.h}>{'go'}</button>; }`),
  // Locals before the return.
  'c-lead': c('c-lead', `  @Prop() first = 'Ada';
  @Prop() last = 'L';
  render() {
    const full = this.first + ' ' + this.last;
    let n = full.length;
    return <h1 class="name">{full} ({n})</h1>;
  }`),
  // Values that are not text: the runtime's path.
  'c-cond': c('c-cond', `  @Prop() n = 1;
  render() { return <div><p>{this.n > 0 && <b>yes</b>}</p><p>{this.n > 1 ? <i>big</i> : null}</p><em>{this.n > 1}</em></div>; }`),
  'c-list': c('c-list', `  @Prop() items: string[] = ['a', 'b'];
  render() { return <ul>{this.items.map((i) => <li>{i}</li>)}</ul>; }`),
  'c-obj': c('c-obj', `  @Prop() v: any = { a: 1 };
  render() { return <div><span>{this.v}</span></div>; }`),
  'c-fn': c('c-fn', `  @Prop() v: any = () => 'x';
  render() { return <div><span>{this.v}</span></div>; }`),
  'c-sym': c('c-sym', `  @Prop() v: any = 10n;
  render() { return <div><span>{this.v}</span></div>; }`),
  // Encapsulations.
  'c-sc-card': c('c-sc-card', `  @Prop() name = 'n';
  @Prop() price = 1.5;
  @State() likes = 0;
  render() { return <div class="a"><h3>{this.name}</h3><p>{this.price.toFixed(2)}</p><button onClick={() => this.likes++}>♥ {this.likes}</button></div>; }`),
  'c-ps-card': c('c-ps-card', `  @Prop() name = 'n';
  @State() likes = 0;
  render() { return <div class="card"><h3>{this.name}</h3><button onClick={() => this.likes++}>{this.likes}</button></div>; }`),
  'c-sh-card': c('c-sh-card', `  @Prop() name = 'n';
  @State() likes = 0;
  render() { return <div class="card"><h3>{this.name}</h3><button onClick={() => this.likes++}>{this.likes}</button></div>; }`),
  // Hooks and state changes around the render.
  'c-hooks': c('c-hooks', `  @Prop() v = 'p';
  @State() s = 'before';
  componentWillLoad() { this.s = 'loaded'; }
  componentDidLoad() {}
  render() { return <div><span>{this.v}</span><span>{this.s}</span></div>; }`),
  // Left to render(): shapes the compiler does not write.
  'c-attr': c('c-attr', `  @Prop() v = 'x';
  render() { return <div id={this.v} class={{ a: true }}>{this.v}</div>; }`),
  'c-child': c('c-child', `  render() { return <div><c-text v="in"></c-text></div>; }`),
  'c-slot': c('c-slot', `  render() { return <div><slot></slot></div>; }`),
  'c-host': c('c-host', `  @Prop() v = 'h';
  render() { return <Host class="h"><span>{this.v}</span></Host>; }`),
  'c-table': c('c-table', `  render() { return <div><table><tbody><tr><td>x</td></tr></tbody></table></div>; }`),
  'c-two': c('c-two', `  @Prop() v = 'x';
  render() { if (this.v === 'x') { return <b>{this.v}</b>; } return <i>{this.v}</i>; }`),
  'c-ref': c('c-ref', `  @Prop() v = 'x';
  el!: HTMLElement;
  render() { return <div ref={(e) => (this.el = e)}>{this.v}</div>; }`),
  'c-comment': c('c-comment', `  render() { return <div><span>a</span>{/* x */}</div>; }`),
  'c-html-comment': c('c-html-comment', `  render() { return <div innerHTML="<!-- x -->"></div>; }`),
  'c-p-block': c('c-p-block', `  @Prop() v = 'x';
  render() { return <p>{this.v}<div>b</div></p>; }`),
  'c-custom': c('c-custom', `  @Prop() v = 'x';
  render() { return <div><x-unknown>{this.v}</x-unknown></div>; }`),
};

/** Components the compiler must write `__ssr()` for. */
export const LEAF = ['c-vals', 'c-static', 'c-comment', 'c-text', 'c-escape', 'c-top', 'c-multi', 'c-void', 'c-click', 'c-events', 'c-events2', 'c-handler', 'c-lead', 'c-cond', 'c-obj', 'c-fn', 'c-sym', 'c-sc-card', 'c-ps-card', 'c-sh-card', 'c-hooks'];
/** Components it must leave to `render()`. */
export const NOT_LEAF = ['c-attr', 'c-child', 'c-slot', 'c-host', 'c-table', 'c-two', 'c-list', 'c-ref', 'c-html-comment', 'c-p-block', 'c-custom'];

const list = (tag, n, attrs = (i) => '') => Array.from({ length: n }, (_, i) => `<${tag} ${attrs(i)}></${tag}>`).join('');

export const PAGES = [
  ['text defaults', '<c-text></c-text>'],
  ['every kind of text value', Array.from({ length: 12 }, (_, k) => `<c-vals k="${k}"></c-vals>`).join('')],
  ['static', '<c-static></c-static><c-comment></c-comment>'],
  ['escape', '<c-escape></c-escape>'],
  ['top-level texts', '<c-top></c-top>'],
  ['multi', '<c-multi></c-multi><c-multi a="x" b="" d="0"></c-multi>'],
  ['void', '<c-void></c-void>'],
  ['click', '<c-click></c-click><c-click></c-click>'],
  ['events', '<c-events></c-events>'],
  ['events 2', '<c-events2></c-events2>'],
  ['handler', '<c-handler></c-handler>'],
  ['lead', '<c-lead first="Grace" last="Hopper"></c-lead>'],
  ['cond', '<c-cond></c-cond><c-cond n="0"></c-cond><c-cond n="5"></c-cond>'],
  ['list', '<c-list></c-list>'],
  ['obj', '<c-obj></c-obj>'],
  ['fn', '<c-fn></c-fn>'],
  ['bigint', '<c-sym></c-sym>'],
  ['scoped card', '<c-sc-card></c-sc-card><c-sc-card name="b" price="2"></c-sc-card>'],
  ['plain scoped card', '<c-ps-card name="q"></c-ps-card>'],
  ['shadow card', '<c-sh-card name="q"></c-sh-card>'],
  ['hooks', '<c-hooks></c-hooks>'],
  ['not compiled', '<c-attr></c-attr><c-child></c-child><c-host></c-host><c-two></c-two><c-two v="y"></c-two>'],
  ['list of cards', `<ul>${list('c-sc-card', 12, (i) => `name="n${i}" price="${i * 1.25}"`)}</ul>`],
  ['list of plain cards', list('c-ps-card', 7, (i) => `name="n${i}"`)],
  ['list of shadow cards', list('c-sh-card', 5, (i) => `name="n${i}"`)],
  ['mixed', '<c-sc-card></c-sc-card><c-attr></c-attr><c-click></c-click><c-cond></c-cond><c-multi></c-multi>'],
  ['nested in a page', '<main><c-multi></c-multi><section><c-lead></c-lead><c-top></c-top></section></main>'],
  ['not compiled falls back', '<c-slot></c-slot>'],
  ['dom touch', '<c-ref></c-ref>'],
  ['table', '<c-table></c-table>'],
  ['block in p', '<c-p-block></c-p-block>'],
  ['custom', '<c-custom></c-custom>'],
  ['html comment', '<c-html-comment></c-html-comment>'],
];

/** The components compiled for `runtime`, with the compiler's `ssrRender` on or off. */
export function sources(runtime, ssrRender) {
  return Object.fromEntries(
    Object.entries(COMPONENTS).map(([tag, src]) => {
      const { code, diagnostics } = transpile(src, { file: `${tag}.tsx`, componentExport: 'stencilrs', ssrRender });
      const errors = diagnostics.filter((d) => d.level === 'error');
      if (errors.length) throw new Error(`${tag}: ${errors.map((d) => d.message).join('\n')}`);
      return [tag, code.replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(runtime))];
    }),
  );
}

export function writeBundle(runtime, ssrRender) {
  const dir = mkdtempSync(join(tmpdir(), 'rs-ssrc-'));
  mkdirSync(dir, { recursive: true });
  const urls = [];
  for (const [tag, code] of Object.entries(sources(runtime, ssrRender))) {
    const file = join(dir, `${tag}.mjs`);
    writeFileSync(file, code);
    urls.push(pathToFileURL(file).href);
  }
  return { dir, urls, load: () => Promise.all(urls.map((u) => import(u))) };
}
