// Components and pages for the string renderer's differential tests (test/runtime-string.test.js): every page is
// rendered by the happy-dom renderer (the oracle) and by the string renderer, and the two must be byte-identical,
// or the string renderer must fall back (`fb`: the page cannot be written without a DOM, and says why).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { transpile } from '../index.js';
import { compiledSources } from './runtime-ssr-fixture.mjs';

export const RUNTIME_URL = pathToFileURL(new URL('../runtime.js', import.meta.url).pathname).href;
export const STRING_URL = pathToFileURL(new URL('../runtime-string.js', import.meta.url).pathname).href;

export const EXTRA = {
  'x-attrs': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-attrs', encapsulation: { type: 'scoped' }, styles: '.a{color:red}' })
export class XAttrs {
  @Prop() on = true;
  @Prop() label = 'a & b <c> "q"';
  render() {
    return <div class={{ a: true, on: this.on, off: !this.on }} style={{ color: 'red', fontSize: '12px' }} data-x={this.label} title="T" hidden={false} aria-label={this.label}>
      <a class="lnk" href={'/x?a=1&b=2'}>{this.label}</a>
      {this.on ? <b>yes</b> : <i>no</i>}
      {null}{false}{0}{''}
    </div>;
  }
}`,
  'x-host': `import { Component, Prop, Host, h } from '@stencil/core';
@Component({ tag: 'x-host', encapsulation: { type: 'shadow' }, styles: ':host{display:block}' })
export class XHost {
  @Prop({ reflect: true }) kind = 'a';
  @Prop() n = 1;
  render() {
    return <Host class={{ k: true, [this.kind]: true }} role="note"><span>{this.n}</span><slot /></Host>;
  }
}`,
  'x-fn': `import { Component, Prop, State, h } from '@stencil/core';
const Row = (props: { label: string }, children: any) => <li class="row">{props.label}{children}</li>;
@Component({ tag: 'x-fn', encapsulation: { type: 'scoped' } })
export class XFn {
  @Prop() rows = 3;
  @State() ready = false;
  componentWillLoad() { this.ready = true; }
  render() {
    return <ul>{Array.from({ length: this.rows }, (_, i) => <Row label={'r' + i}><em>{i}</em></Row>)}{this.ready && <li>ready</li>}</ul>;
  }
}`,
  'x-nest': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-nest', encapsulation: { type: 'scoped' } })
export class XNest {
  render() {
    return <section>
      <x-fn rows={2}></x-fn>
      <x-attrs on={false} label="L"></x-attrs>
      <ssr-badge count={7}></ssr-badge>
      <ul>{[1, 2].map((n) => <li key={n}><x-attrs on={n === 1}></x-attrs>{[10, 20].map((m) => <ssr-badge key={m} count={m}></ssr-badge>)}</li>)}</ul>
    </section>;
  }
}`,
  // The order components run in, and what they take from a global counter in a field, a hook and a constructor.
  'x-uid': `import { Component, Prop, h } from '@stencil/core';
const g: any = globalThis;
@Component({ tag: 'x-uid', encapsulation: { type: 'scoped' } })
export class XUid {
  @Prop() name = '';
  fieldId = (g.__uid = (g.__uid || 0) + 1);
  loadId = 0;
  componentWillLoad() { this.loadId = (g.__uid = g.__uid + 1); }
  render() { return <i>{this.name}:{this.fieldId}/{this.loadId}</i>; }
}`,
  'x-order': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-order', encapsulation: { type: 'scoped' } })
export class XOrder {
  render() {
    return <div>
      <x-uid name="a"></x-uid>
      {[1, 2, 3].map((n) => <x-uid name={'l' + n} key={n}></x-uid>)}
      <x-uid name="b"></x-uid>
      {true && <section><x-uid name="s1"></x-uid><x-uid name="s2"></x-uid></section>}
      <x-uid name="c"></x-uid>
    </div>;
  }
}`,
  // render() returns a list directly: the entries connect last to first. A list in a list as well.
  'x-rootlist': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-rootlist', encapsulation: { type: 'scoped' } })
export class XRootList {
  render() {
    return [1, 2, 3].map((n) => <x-uid name={'r' + n} key={n}></x-uid>);
  }
}`,
  'x-nestlist': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-nestlist', encapsulation: { type: 'scoped' } })
export class XNestList {
  render() {
    return [[1, 2], [3]].map((row) => row.map((n) => <x-uid name={'n' + n} key={n}></x-uid>));
  }
}`,
  // A shadow component with light children from the parent: marks that belong to another component.
  'x-shell': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-shell', encapsulation: { type: 'shadow' } })
export class XShell { render() { return <div class="shell"><slot /></div>; } }`,
  'x-shellhost': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-shellhost', encapsulation: { type: 'scoped' } })
export class XShellHost {
  @Prop() n = 2;
  render() {
    return <x-shell>
      <p class="kid" onClick={() => {}}>{this.n}</p>
      {[1, 2].map((i) => <ssr-badge key={i} count={i}></ssr-badge>)}
      <x-attrs on={false}></x-attrs>
    </x-shell>;
  }
}`,
  // Property parts of native elements, a ref, a spread, svg.
  'x-parts': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-parts', encapsulation: { type: 'scoped' } })
export class XParts {
  @Prop() on = true;
  @Prop() extra: any = { id: 'sp', 'data-k': 'v', class: 'spc', style: { color: 'blue' }, title: 3 };
  box: any;
  render() {
    return <div ref={(el) => (this.box = el)}>
      <input placeholder={'p'} name={'n'} disabled={this.on} id={'i1'} />
      <button disabled={!this.on} name="b" title={this.on ? 'T' : null}>b</button>
      <a href={'/x?a=1&b=2'} target="_blank" rel="noopener" role="link" lang="en">a</a>
      <img src={'/i.png'} alt={'A'} width={10} />
      <p hidden={this.on} data-n={5} aria-hidden={true} tabindex={this.on ? 0 : -1}>t</p>
      <span {...this.extra}>spread</span>
      <b data-gone={null} data-no={false} data-yes={true}>x</b>
      <i foo={{ a: 1 }} bar={[1, 2]} baz={() => 1}>obj</i>
    </div>;
  }
}`,
  'x-svg': `import { Component, Prop, h } from '@stencil/core';
const Icon = ({ d }: { d: string }) => <path d={d} fill="none" stroke-width="2"></path>;
@Component({ tag: 'x-svg', encapsulation: { type: 'scoped' } })
export class XSvg {
  @Prop() size = 24;
  render() {
    return <svg viewBox={'0 0 ' + this.size + ' ' + this.size} class="ic" width={this.size}>
      <g class={{ on: true }}><Icon d="M0 0L10 10" /><circle cx={5} cy={5} r="2" /><linearGradient id="g1"><stop offset="0" stop-color="red" /></linearGradient></g>
      <text x="1" y="2">{this.size} &amp; co</text>
    </svg>;
  }
}`,
  'x-style': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-style', encapsulation: { type: 'scoped' } })
export class XStyle {
  @Prop() w = '10px';
  render() {
    return <div>
      <p style={{ color: 'red', fontSize: this.w, backgroundColor: '#fff', opacity: 0.5, zIndex: 3 }}>a</p>
      <p style={'color: red; margin-top: 4px'}>b</p>
      <p style={{ display: 'none' }}>c</p>
      <p style="width: 3px">d</p>
    </div>;
  }
}`,
  'x-styleunsafe': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-styleunsafe', encapsulation: { type: 'scoped' } })
export class XStyleUnsafe { render() { return <p style={{ margin: '0 auto' }}>m</p>; } }`,
  // Events: a component emitting in its hooks, the parent listening on the child's element or above it.
  'x-emit': `import { Component, Event, EventEmitter, Prop, h } from '@stencil/core';
@Component({ tag: 'x-emit', encapsulation: { type: 'scoped' } })
export class XEmit {
  @Prop() bubbles = false;
  @Event() ping: EventEmitter<string>;
  @Event({ bubbles: true }) bub: EventEmitter<string>;
  componentWillLoad() { this.ping.emit('hello'); this.bub.emit('up'); }
  render() { return <b>emit</b>; }
}`,
  'x-listenown': `import { Component, State, h } from '@stencil/core';
@Component({ tag: 'x-listenown', encapsulation: { type: 'scoped' } })
export class XListenOwn {
  @State() got = 'none';
  seen = '';
  render() { return <p><x-emit onPing={(e) => { this.seen = e.detail; }}></x-emit>{this.seen}</p>; }
}`,
  'x-listenabove': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-listenabove', encapsulation: { type: 'scoped' } })
export class XListenAbove {
  log = '';
  render() { return <div onBub={(e) => { this.log += e.detail; }}><x-emit></x-emit>{this.log}</div>; }
}`,
  'x-hostlisten': `import { Component, Listen, h } from '@stencil/core';
@Component({ tag: 'x-hostlisten', encapsulation: { type: 'scoped' } })
export class XHostListen {
  got = 'no';
  @Listen('bub') onBub() { this.got = 'yes'; }
  render() { return <div><x-emit></x-emit>{this.got}</div>; }
}`,
  'x-wait': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-wait', encapsulation: { type: 'scoped' } })
export class XWait {
  @Prop() fn: any = undefined;
  @Prop() obj: any = undefined;
  render() { return <span onClick={() => {}}>{this.obj ? 'obj' : 'no'}</span>; }
}`,
  'x-listenhost': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-listenhost', encapsulation: { type: 'scoped' } })
export class XListenHostEv {
  render() { return <div><span onFocus={() => {}}>f</span><span onClick={() => {}}>c</span><span onMouseEnter={() => {}}>e</span><span onFooBar={() => {}}>x</span><span on-custom-ev={() => {}}>y</span></div>; }
}`,
  // Lifecycle hooks, in the order the DOM runs them (they log into a global).
  'x-hooks': `import { Component, Prop, h } from '@stencil/core';
const g: any = globalThis;
@Component({ tag: 'x-hooks', encapsulation: { type: 'scoped' } })
export class XHooks {
  @Prop() name = 'h';
  connectedCallback() { (g.__hooks ||= []).push('conn ' + this.name); }
  disconnectedCallback() { (g.__hooks ||= []).push('disc ' + this.name); }
  componentWillLoad() { g.__hooks.push('wl ' + this.name); }
  componentWillRender() { g.__hooks.push('wr ' + this.name); }
  componentDidRender() { g.__hooks.push('dr ' + this.name); }
  componentDidLoad() { g.__hooks.push('dl ' + this.name); }
  render() { g.__hooks.push('render ' + this.name); return <div><x-hooks-in name={this.name + '.in'}></x-hooks-in></div>; }
}`,
  'x-hooks-in': `import { Component, Prop, h } from '@stencil/core';
const g: any = globalThis;
@Component({ tag: 'x-hooks-in', encapsulation: { type: 'scoped' } })
export class XHooksIn {
  @Prop() name = 'h';
  connectedCallback() { g.__hooks.push('conn ' + this.name); }
  disconnectedCallback() { g.__hooks.push('disc ' + this.name); }
  componentWillLoad() { g.__hooks.push('wl ' + this.name); }
  componentDidLoad() { g.__hooks.push('dl ' + this.name); }
  render() { return <u>{this.name}</u>; }
}`,
  'x-hookslog': `import { Component, h } from '@stencil/core';
const g: any = globalThis;
@Component({ tag: 'x-hookslog', encapsulation: { type: 'scoped' } })
export class XHooksLog {
  render() { return <p>{(g.__hooks || []).length}</p>; }
}`,
  'x-misc': `import { Component, Prop, h, getAssetPath, getMode, Build } from '@stencil/core';
@Component({ tag: 'x-misc', encapsulation: { type: 'scoped' } })
export class XMisc {
  @Prop() src = 'img/a.png';
  render() { return <img src={getAssetPath(this.src)} alt={String(Build.isServer) + String(Build.isBrowser) + String(getMode(this))}></img>; }
}`,
  'x-text': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-text', encapsulation: { type: 'scoped' } })
export class XText {
  @Prop() v: any = 'a < b & c > d';
  render() { return <div>{this.v}<p>{'x'}{1}{2}{'  sp  '}</p>{[this.v, 3, null, 'z']}<pre-x>{0}</pre-x>text &amp; &lt;tag&gt; &quot;q&quot; &copy;</div>; }
}`,
  'x-json': `import { Component, Prop, State, h } from '@stencil/core';
@Component({ tag: 'x-json', encapsulation: { type: 'scoped' } })
export class XJson {
  @Prop() n = 0;
  @Prop() s = 's';
  @Prop() o: any = { a: 1 };
  @Prop() arr: any[] = [1, 'two', { three: 3 }];
  @State() st = 'state';
  render() { return <p>{this.n}{this.s}{JSON.stringify(this.o)}{this.arr.length}{this.st}</p>; }
}`,
  'x-fnprop': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-fnprop', encapsulation: { type: 'scoped' } })
export class XFnProp {
  @Prop() cb: any;
  @Prop() d: any;
  render() { return <p>{typeof this.cb}{this.d ? this.d.constructor.name : '-'}</p>; }
}`,
  'x-fnprophost': `import { Component, h } from '@stencil/core';
class Thing { a = 1; }
@Component({ tag: 'x-fnprophost', encapsulation: { type: 'scoped' } })
export class XFnPropHost {
  render() { return <div><x-fnprop cb={() => 1} d={new Thing()}></x-fnprop><x-fnprop></x-fnprop></div>; }
}`,
  'x-shadowlist': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-shadowlist', encapsulation: { type: 'shadow' }, styles: 'li{margin:0}' })
export class XShadowList {
  @Prop() n = 3;
  render() { return <ul>{Array.from({ length: this.n }, (_, i) => <li key={i}><ssr-badge count={i}></ssr-badge><x-attrs on={i % 2 === 0}></x-attrs></li>)}</ul>; }
}`,
  'x-listskip': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-listskip', encapsulation: { type: 'scoped' } })
export class XListSkip {
  render() {
    return <div>
      <ul>{[1, 2, 3].map((n) => <li key={n}>{n}</li>)}</ul>
      <ul>{[1, 2].map((n) => <li key={n}><x-fnprop cb={() => 1}></x-fnprop></li>)}</ul>
      <ul>{[1, 2].map((n) => <li key={n}><x-attrs></x-attrs></li>)}</ul>
      <ul>{[1, 2].map((n) => <li key={n} onClick={() => {}}>{n}</li>)}</ul>
      <ul>{[1, 2].map((n) => <li key={n}>{[n, n + 1].map((m) => <b key={m}>{m}</b>)}</li>)}</ul>
      <ul>{[]}</ul>
    </div>;
  }
}`,
  'x-matrix': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-matrix', encapsulation: { type: 'scoped' } })
export class XMatrix {
  @Prop() v: any = 'a "q" & <b>';
  render() {
    const v = this.v;
    return <div>
      <a href={v} title={v} id={v} lang={v} role={v} slot={v} target={v} rel={v}>1</a>
      <a href={null} title={null} id={undefined} target={false} rel={true}>2</a>
      <a title={0} id={5} lang={''}>3</a>
      <img src={v} alt={v} width={5} height="7" />
      <img src={null} alt={null} width={0} />
      <input placeholder={v} name={v} disabled={true} />
      <input placeholder={null} name={0} disabled={false} />
      <button name={v} disabled={0} hidden={1}>b</button>
      <button disabled={'yes'} hidden={''}>b</button>
      <p hidden={true}>h</p><p hidden={false}>h</p><p hidden={null}>h</p><p hidden={'x'}>h</p>
      <div data-a={v} aria-label={v} data-n={0} data-f={false} data-t={true} data-u={undefined} data-null={null} data-s="">x</div>
      <span class={null}></span><span class={undefined}></span><span class={''}></span><span class={{}}></span>
      <span class="  a   b " ></span>
      <span class={v}></span>
    </div>;
  }
}`,
  'x-classes': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-classes', encapsulation: { type: 'scoped' } })
export class XClasses {
  @Prop() on = true;
  render() {
    return <div class="base  extra">
      <p class="a b" id="x"></p>
      <p class={{ a: true, b: false, 'c d': true }}></p>
      <p class={'a  b c'}></p>
      <p class="s" ></p>
      <i class={'x'} title="t"></i>
      <b class={this.on ? 'on' : ''} style={{ color: 'red' }}></b>
    </div>;
  }
}`,
  'x-frag': `import { Component, Fragment, h } from '@stencil/core';
@Component({ tag: 'x-frag', encapsulation: { type: 'scoped' } })
export class XFrag { render() { return <><p>a</p><p>b</p>text<x-uid name="f"></x-uid></>; } }`,
  'x-nullroot': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-nullroot', encapsulation: { type: 'scoped' } })
export class XNullRoot { @Prop() show = false; render() { return this.show ? <p>shown</p> : null; } }`,
  'x-textroot': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-textroot', encapsulation: { type: 'scoped' } })
export class XTextRoot { @Prop() t = 'plain & text'; render() { return this.t as any; } }`,
  'x-norender': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-norender', encapsulation: { type: 'scoped' } })
export class XNoRender { @Prop() t = 'x'; }`,
  'x-reflect': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-reflect', encapsulation: { type: 'shadow' } })
export class XReflect {
  @Prop({ reflect: true }) a = 'str';
  @Prop({ reflect: true }) b = true;
  @Prop({ reflect: true }) c = 0;
  @Prop({ reflect: true }) d: any = { k: 1 };
  @Prop({ reflect: true }) e?: string;
  @Prop({ reflect: true, mutable: true }) f = false;
  @Prop() g = 5;
  componentWillLoad() { this.f = true; this.a = 'changed'; }
  render() { return <slot />; }
}`,
  'x-reflecthost': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-reflecthost', encapsulation: { type: 'scoped' } })
export class XReflectHost { render() { return <div><x-reflect a="in" c={3} e="set"></x-reflect><x-reflect b={false} d={{ z: [1] }}></x-reflect></div>; } }`,
  'x-parse': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-parse', encapsulation: { type: 'scoped' } })
export class XParse {
  @Prop() n = 1;
  @Prop() b = false;
  @Prop() s = 'x';
  @Prop() o: any = null;
  @Prop({ attribute: 'my-attr' }) myAttr = '';
  render() { return <p>{typeof this.n}:{this.n}|{typeof this.b}:{String(this.b)}|{this.s}|{this.myAttr}</p>; }
}`,
  'x-mixed': `import { Component, h } from '@stencil/core';
const f = (n: number) => (n % 2 ? <b key={n}>{n}</b> : n % 3 ? 'text' + n : null);
@Component({ tag: 'x-mixed', encapsulation: { type: 'scoped' } })
export class XMixed {
  render() {
    return <div>
      {[0, 1, 2, 3, 4, 5, 6].map(f)}
      {['a', 'b']}
      {[[1, 2], [], [3]]}
      {[<i key="dup">x</i>, <i key="dup">y</i>]}
      {[undefined, null, false, true, 0, '']}
      <ul>{[]}</ul>
      <ul>{[null]}</ul>
      {[0].map(() => [1, 2].map((n) => <u key={n}>{n}</u>))}
    </div>;
  }
}`,
  'x-hostmix': `import { Component, Prop, Host, h } from '@stencil/core';
@Component({ tag: 'x-hostmix', encapsulation: { type: 'scoped' } })
export class XHostMix {
  @Prop() on = true;
  @Prop() mode = 'a';
  render() { return <Host class={{ on: this.on }} aria-label={this.mode} data-m={this.mode} hidden={!this.on} style={{ color: 'red' }}><p>{this.mode}</p></Host>; }
}`,
  'x-hostuse': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-hostuse', encapsulation: { type: 'scoped' } })
export class XHostUse {
  render() { return <div><x-hostmix class="outer" mode="z" data-p={1}></x-hostmix><x-hostmix on={false} id="i" class={{ k: true }}></x-hostmix><x-hostmix title="t" aria-hidden="true"></x-hostmix></div>; }
}`,
  'x-hostusestyle': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-hostusestyle', encapsulation: { type: 'scoped' } })
export class XHostUseStyle { render() { return <x-hostmix style={{ display: 'block' }}></x-hostmix>; } }`,
  'x-lightnested': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-lightnested', encapsulation: { type: 'none' } })
export class XLightNested { render() { return <section><x-lightplain n={2}></x-lightplain><x-attrs></x-attrs><x-shell><span>k</span></x-shell></section>; } }`,
  'x-twostyles': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-twostyles', encapsulation: { type: 'shadow' }, styles: 'a{color:red} b{color:blue}' })
export class XTwoStyles { render() { return <div><x-attrs></x-attrs><x-lightplain></x-lightplain><x-attrs></x-attrs></div>; } }`,
  'x-strkey': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-strkey', encapsulation: { type: 'scoped' } })
export class XStrKey {
  @Prop() items = ['a', 'b', 'c'];
  render() { return <ol>{this.items.map((i, n) => <li key={i} class={{ first: n === 0 }}><x-parse n={n}></x-parse>{i}</li>)}</ol>; }
}`,
  'x-click': `import { Component, State, h } from '@stencil/core';
@Component({ tag: 'x-click', encapsulation: { type: 'scoped' } })
export class XClick {
  @State() n = 0;
  render() { return <div class="c"><button onClick={() => (this.n = this.n + 1)}>+</button><span class="n">{this.n}</span></div>; }
}`,
  // Everything below falls back.
  'x-dom': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-dom', encapsulation: { type: 'scoped' } })
export class XDom {
  componentWillLoad() { document.title = 'x'; }
  render() { return <p>dom</p>; }
}`,
  'x-typeof': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-typeof', encapsulation: { type: 'scoped' } })
export class XTypeof {
  render() { return <p>{typeof window !== 'undefined' ? 'browser' : 'server'}</p>; }
}`,
  'x-swallow': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-swallow', encapsulation: { type: 'scoped' } })
export class XSwallow {
  w = 'no';
  componentWillLoad() { try { this.w = String(document.title); } catch { this.w = 'caught'; } }
  render() { return <p>{this.w}</p>; }
}`,
  'x-async': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-async', encapsulation: { type: 'scoped' } })
export class XAsync {
  async componentWillLoad() { await Promise.resolve(); }
  render() { return <p>async</p>; }
}`,
  'x-thenable': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-thenable', encapsulation: { type: 'scoped' } })
export class XThenable {
  componentWillLoad() { return Promise.resolve(); }
  render() { return <p>thenable</p>; }
}`,
  'x-timer': `import { Component, State, h } from '@stencil/core';
@Component({ tag: 'x-timer', encapsulation: { type: 'scoped' } })
export class XTimer {
  @State() v = 'a';
  connectedCallback() { setTimeout(() => (this.v = 'b'), 0); }
  render() { return <p>{this.v}</p>; }
}`,
  'x-late': `import { Component, State, h } from '@stencil/core';
@Component({ tag: 'x-late', encapsulation: { type: 'scoped' } })
export class XLate {
  @State() v = 'a';
  async load() { await null; this.v = 'b'; }
  componentWillLoad() { this.load(); }
  render() { return <p>{this.v}</p>; }
}`,
  'x-after': `import { Component, State, h } from '@stencil/core';
@Component({ tag: 'x-after', encapsulation: { type: 'scoped' } })
export class XAfter {
  @State() v = 'a';
  componentDidLoad() { this.v = 'b'; }
  render() { return <p>{this.v}</p>; }
}`,
  'x-didrender': `import { Component, State, h } from '@stencil/core';
@Component({ tag: 'x-didrender', encapsulation: { type: 'scoped' } })
export class XDidRender {
  @State() v = 'a';
  componentDidRender() { if (this.v === 'a') this.v = 'b'; }
  render() { return <p>{this.v}</p>; }
}`,
  'x-element': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-element', encapsulation: { type: 'scoped' } })
export class XElement {
  @Element() el!: HTMLElement;
  componentWillLoad() { this.el.setAttribute('data-x', '1'); }
  render() { return <p>el</p>; }
}`,
  'x-elementread': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-elementread', encapsulation: { type: 'scoped' } })
export class XElementRead {
  @Element() el!: HTMLElement;
  render() { return <p>{this.el.id}</p>; }
}`,
  'x-ref': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-ref', encapsulation: { type: 'scoped' } })
export class XRef {
  input?: HTMLInputElement;
  componentDidLoad() { this.input!.focus(); }
  render() { return <input ref={(el) => (this.input = el)} />; }
}`,
  'x-refuse': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-refuse', encapsulation: { type: 'scoped' } })
export class XRefUse {
  render() { return <input ref={(el) => el!.setAttribute('data-r', '1')} />; }
}`,
  'x-signal': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-signal', encapsulation: { type: 'scoped' } })
export class XSignal {
  render() { return <p>{{ peek: () => 'x', subscribe: () => () => {} } as any}</p>; }
}`,
  'x-vnode': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-vnode', encapsulation: { type: 'scoped' } })
export class XVnode {
  render() { const Tag = 'section' as any; return <Tag class="dyn">dynamic</Tag>; }
}`,
  'x-table': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-table', encapsulation: { type: 'scoped' } })
export class XTable { render() { return <table><tr><td>1</td></tr></table>; } }`,
  'x-tablesimple': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-tablesimple', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XTableSimple { render() { return <table><tbody><tr><td>1</td></tr></tbody></table>; } }`,
  'x-tablefull': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-tablefull', encapsulation: { type: 'scoped' } })
export class XTableFull {
  @Prop() v: string = 'a<b';
  render() {
    return <div><table class="data" aria-label={this.v}><caption>Cap</caption><colgroup><col span="2" /><col class="c" /></colgroup><thead><tr><th scope="col">A</th><th>{this.v}</th></tr></thead><tbody><tr><td>1</td><td class={this.v}>{this.v}</td></tr><tr><td><table><tbody><tr><td>n</td></tr></tbody></table></td><td><x-leaf a="z" b="y"></x-leaf></td></tr></tbody><tfoot><tr><td colspan="2">end</td></tr></tfoot></table><p>after</p></div>;
  }
}`,
  'x-tablerows': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-tablerows', styles: 'td{color:red}', encapsulation: { type: 'shadow' } })
export class XTableRows {
  @Prop() n: number = 3;
  render() {
    const rows = Array.from({ length: this.n }, (_, i) => i);
    return <table><thead><tr><th>#</th><th>sq</th></tr></thead><tbody>{rows.map((i) => <tr key={i}><td>{i}</td><td class={i % 2 ? 'odd' : 'even'}>{i * i}</td></tr>)}</tbody></table>;
  }
}`,
  'x-tableempty': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-tableempty', encapsulation: { type: 'scoped' } })
export class XTableEmpty {
  @Prop() on: boolean = false;
  render() { return <table><tbody>{this.on && <tr><td>x</td></tr>}{null}</tbody></table>; }
}`,
  'x-tablenotbody': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-tablenotbody', encapsulation: { type: 'scoped' } })
export class XTableNoTbody { render() { return <table><thead><tr><th>a</th></tr></thead><tr><td>1</td></tr></table>; } }`,
  'x-tabletext': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-tabletext', encapsulation: { type: 'scoped' } })
export class XTableText { render() { return <table><tbody><tr><td>1</td></tr>stray</tbody></table>; } }`,
  'x-tablediv': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-tablediv', encapsulation: { type: 'scoped' } })
export class XTableDiv { render() { return <table><div>a</div><tbody><tr><td>1</td></tr></tbody></table>; } }`,
  'x-tablecomp': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-tablecomp', encapsulation: { type: 'scoped' } })
export class XTableComp { render() { return <table><tbody><tr><x-leaf a="1" b="2"></x-leaf></tr></tbody></table>; } }`,
  'x-tabletextpart': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-tabletextpart', encapsulation: { type: 'scoped' } })
export class XTableTextPart {
  @Prop() v: string = 'x';
  render() { return <table><tbody><tr>{this.v}</tr></tbody></table>; }
}`,
  'x-tablebadlist': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-tablebadlist', encapsulation: { type: 'scoped' } })
export class XTableBadList { render() { return <table><tbody>{['a', 'b'].map((r) => <div>{r}</div>)}</tbody></table>; } }`,
  'x-tablecells': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-tablecells', encapsulation: { type: 'scoped' } })
export class XTableCells { render() { return <table><tbody><tr>{['a', 'b'].map((r) => <td>{r}</td>)}</tr></tbody></table>; } }`,
  'x-tablerowsindiv': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-tablerowsindiv', encapsulation: { type: 'scoped' } })
export class XTableRowsInDiv { render() { return <div>{['a', 'b'].map((r) => <tr><td>{r}</td></tr>)}</div>; } }`,
  'x-tablerowroot': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-tablerowroot', encapsulation: { type: 'scoped' } })
export class XTableRowRoot { render() { return <tr><td>1</td></tr>; } }`,
  'x-select': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-select', encapsulation: { type: 'scoped' } })
export class XSelect { render() { return <select><option value="1">1</option></select>; } }`,
  'x-textarea': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-textarea', encapsulation: { type: 'scoped' } })
export class XTextarea { render() { return <textarea>hi</textarea>; } }`,
  'x-pnest': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-pnest', encapsulation: { type: 'scoped' } })
export class XPNest { render() { return <p>a<div>b</div></p>; } }`,
  'x-valueprop': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-valueprop', encapsulation: { type: 'scoped' } })
export class XValueProp { render() { return <input value={'v'} checked={true} />; } }`,
  'x-propobj': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-propobj', encapsulation: { type: 'scoped' } })
export class XPropObj { render() { return <div title={{ a: 1 } as any}>x</div>; } }`,
  'x-tabindex': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-tabindex', encapsulation: { type: 'scoped' } })
export class XTabIndex { render() { return <div draggable={true}>x</div>; } }`,
  'x-writetask': `import { Component, h, writeTask } from '@stencil/core';
@Component({ tag: 'x-writetask', encapsulation: { type: 'scoped' } })
export class XWriteTask { componentDidLoad() { writeTask(() => {}); } render() { return <p>w</p>; } }`,
  'x-light': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-light', encapsulation: { type: 'none' }, styles: 'x-light{display:block}' })
export class XLight { render() { return <div class="l"><slot name="a" /><slot /></div>; } }`,
  'x-lightuse': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-lightuse', encapsulation: { type: 'scoped' } })
export class XLightUse { render() { return <x-light><b slot="a">A</b>rest</x-light>; } }`,
  'x-btn': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-btn', styles: '.b{color:red}', encapsulation: { type: 'scoped' } })
export class XBtn { render() { return <button class="b"><slot /></button>; } }`,
  'x-btnnone': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-btnnone', encapsulation: { type: 'none' } })
export class XBtnNone { render() { return <div class="w"><p>hi</p><slot /><em>e</em></div>; } }`,
  'x-btnstate': `import { Component, State, h } from '@stencil/core';
@Component({ tag: 'x-btnstate', encapsulation: { type: 'scoped' } })
export class XBtnState { @State() n = 1; render() { return <button class="b" onClick={() => this.n++}><span>{this.n}</span><slot /></button>; } }`,
  'x-btnuse': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-btnuse', encapsulation: { type: 'scoped' }, styles: '.u{color:blue}' })
export class XBtnUse {
  @Prop() items = ['a', 'b'];
  render() {
    return <form class="u"><x-btn>Save</x-btn><x-btn><b>Cancel</b> now</x-btn><ul>{this.items.map((i) => <li><x-btn>x</x-btn><x-btn>Go</x-btn></li>)}</ul><x-btnnone>Plain <i>kid</i></x-btnnone></form>;
  }
}`,
  'x-btnlist': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-btnlist', encapsulation: { type: 'scoped' } })
export class XBtnList {
  @Prop() items = ['a', 'b', 'c'];
  render() { return <div>{this.items.map((i) => <x-btn>Go</x-btn>)}<x-btn>last</x-btn></div>; }
}`,
  'x-slotnamed': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-slotnamed', encapsulation: { type: 'scoped' } })
export class XSlotNamed { render() { return <div><slot name="a" /></div>; } }`,
  'x-slottwo': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-slottwo', encapsulation: { type: 'scoped' } })
export class XSlotTwo { render() { return <div><slot /><p><slot /></p></div>; } }`,
  'x-slotcond': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-slotcond', encapsulation: { type: 'scoped' } })
export class XSlotCond { @Prop() on = true; render() { return <div>{this.on && <slot />}</div>; } }`,
  'x-slottop': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-slottop', encapsulation: { type: 'scoped' } })
export class XSlotTop { render() { return <slot />; } }`,
  'x-slotfb': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-slotfb', encapsulation: { type: 'scoped' } })
export class XSlotFb { render() { return <div><slot>default</slot></div>; } }`,
  'x-btndyn': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-btndyn', encapsulation: { type: 'scoped' } })
export class XBtnDyn { @Prop() label = 'L'; render() { return <x-btn>{this.label}</x-btn>; } }`,
  'x-btncmp': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-btncmp', encapsulation: { type: 'scoped' } })
export class XBtnCmp { render() { return <x-btn><x-lightplain></x-lightplain></x-btn>; } }`,
  'x-lightplain': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-lightplain', encapsulation: { type: 'none' }, styles: 'x-lightplain{display:block}' })
export class XLightPlain { @Prop() n = 1; render() { return <div class="lp">{this.n}</div>; } }`,
  // A template with no component and no attribute part, rendered again and again with texts, nulls, numbers and markup in its values
  // (the string renderer writes the text around the values once per shape of values, see `emitSimple`).
  'x-leaf': `import { Component, Prop, State, h } from '@stencil/core';
@Component({ tag: 'x-leaf', encapsulation: { type: 'scoped' }, styles: '.k{color:red}' })
export class XLeaf {
  @Prop() a: any;
  @Prop() b: any;
  @State() n = 0;
  render() { return <p class="k"><b>{this.a}</b><i onClick={() => this.n++}>{this.b}</i><u>x{this.a}{this.n}</u>tail</p>; }
}`,
  'x-leaves': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-leaves', encapsulation: { type: 'scoped' } })
export class XLeaves {
  render() {
    return <div>{[['t', 1], [null, 0], ['', 'x<y&z'], [false, 'tail'], ['t', 1], [0, null], [undefined, undefined], ['\u2665', 2.5], [true, ['a']]].map(([a, b]: any[], i) => <x-leaf key={i} a={a} b={b}></x-leaf>)}<x-leaf a="solo" b="one"></x-leaf></div>;
  }
}`,
  'x-leafhost': `import { Component, Host, Prop, h } from '@stencil/core';
@Component({ tag: 'x-leafhost', encapsulation: { type: 'scoped' } })
export class XLeafHost {
  @Prop() v: any = 'v';
  render() { return <Host class="h"><span>{this.v}</span><span>{this.v}</span></Host>; }
}`,
  // var() values: kept as written (docs/runtime.md, "Server rendering").
  'x-stylevar': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-stylevar', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XStyleVar {
  @Prop() c = 'background:var(--a);  color : var(--b) ;margin-top: 4px';
  @Prop() e = '--x:red; --y: 10px; border-color: var(--bc)';
  render() {
    return <div>
      <div style={{ background: 'var(--brand)' }}>tint</div>
      <p style={{ backgroundColor: 'var(--bg)', color: 'var(--fg)', margin: 'var(--m)', padding: 'var(--p)' }}>a</p>
      <p style={{ border: 'var(--b)', font: 'var(--f)', width: 'var(--w)', opacity: 'var(--o)', 'z-index': 'var(--z)' }}>b</p>
      <p style={this.c}>c</p>
      <p style={{ '--brand': '#FFF', '--Gap': '1.5em', '--ref': 'var(--brand)', color: 'red' }}>d</p>
      <p style={this.e}>e</p>
    </div>;
  }
}`,
  'x-varmix': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-varmix', encapsulation: { type: 'shadow' } })
export class Cx_varmix { render() { return <div style={{ background: 'var(--x)', backgroundColor: 'red' }}>a</div>; } }`,
  'x-varmix2': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-varmix2', encapsulation: { type: 'shadow' } })
export class Cx_varmix2 { render() { return <div style={{ marginTop: '4px', margin: 'var(--x)' }}>a</div>; } }`,
  'x-varborder': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-varborder', encapsulation: { type: 'shadow' } })
export class Cx_varborder { render() { return <div style={{ border: '1px solid var(--x)' }}>a</div>; } }`,
  'x-varfallback': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-varfallback', encapsulation: { type: 'shadow' } })
export class Cx_varfallback { render() { return <div style={{ color: 'var(--x, red)' }}>a</div>; } }`,
  'x-varimportant': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-varimportant', encapsulation: { type: 'shadow' } })
export class Cx_varimportant { @Prop() s = 'color: var(--x) !important'; render() { return <div style={this.s}>a</div>; } }`,
  'x-varmulti': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-varmulti', encapsulation: { type: 'shadow' } })
export class Cx_varmulti { render() { return <div style={{ margin: '0 var(--x)' }}>a</div>; } }`,
  'x-varcalc': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-varcalc', encapsulation: { type: 'shadow' } })
export class Cx_varcalc { render() { return <div style={{ width: 'calc(var(--w) * 2)' }}>a</div>; } }`,
  'x-varcustomlong': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-varcustomlong', encapsulation: { type: 'shadow' } })
export class Cx_varcustomlong { render() { return <div style={{ '--x': 'red blue' }}>a</div>; } }`,
  'x-varrepeat': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-varrepeat', encapsulation: { type: 'shadow' } })
export class Cx_varrepeat { @Prop() s = 'color: var(--a); color: var(--b)'; render() { return <div style={this.s}>a</div>; } }`,
  // h() vnodes with a static tag, plain props and text or vnode children.
  'x-icon': `import { Component, h } from '@stencil/core';
const SHAPES: [string, Record<string, string>][] = [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M12 7v5' }]];
const Icon = () => <svg viewBox="0 0 24 24">{SHAPES.map(([tag, attrs]) => h(tag, { ...attrs }))}</svg>;
@Component({ tag: 'x-icon', styles: ':host{display:inline-block}', encapsulation: { type: 'shadow' } })
export class XIcon {
  render() { return <Icon />; }
}`,
  'x-hdom': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-hdom', styles: '.a{color:red}', encapsulation: { type: 'scoped' } })
export class XHdom {
  @Prop() label = 'a & b <c> "q"';
  render() {
    return <section>
      {h('div', { class: { on: true, off: false }, id: 'd1', 'data-x': this.label, hidden: false, title: null, tabindex: 3 }, 'text ', h('b', { className: 'bold' }, this.label, 7), null, false, ['x', h('i', null)], 0)}
      {h('p', { style: { color: 'red' } }, 'styled')}
      {[1, 2].map((n) => h('span', { key: n }, 'n', n))}
      {h('ul', null, h('li', null, 'one'), h('li', { class: 'two' }, h('em', null, 'two')))}
      {h('div', null)}
    </section>;
  }
}`,
  'x-hsvg': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-hsvg', encapsulation: { type: 'shadow' } })
export class XHsvg {
  render() {
    return <div>
      {h('svg', { viewBox: '0 0 10 10', class: 'a', width: 10 }, h('linearGradient', { id: 'g' }, h('stop', { offset: '0', 'stop-color': 'red' })), h('g', { class: 'grp' }, h('rect', { x: 1, y: 2, width: '3', height: 4 }), h('text', { x: 1 }, 'a<b & c')))}
      <svg viewBox="0 0 4 4"><g>{h('circle', { r: 1, fill: true, stroke: false, 'data-n': null })}</g>{[h('path', { d: 'M0 0' }), 'tail']}</svg>
    </div>;
  }
}`,
  'x-hevent': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-hevent', encapsulation: { type: 'shadow' } })
export class XHevent { render() { return <div>{h('button', { onClick: () => {} }, 'go')}</div>; } }`,
  'x-hevent2': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-hevent2', encapsulation: { type: 'shadow' } })
export class XHevent2 { render() { return <div>{h('button', { onclick: () => {} }, 'go')}</div>; } }`,
  'x-href': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-href', encapsulation: { type: 'shadow' } })
export class XHref { render() { return <div>{h('span', { ref: () => {} }, 'r')}</div>; } }`,
  'x-hfn': `import { Component, h } from '@stencil/core';
const Row = (p: any, kids: any) => <li>{p.n}{kids}</li>;
@Component({ tag: 'x-hfn', encapsulation: { type: 'shadow' } })
export class XHfn { render() { return <ul>{h(Row, { n: 1 }, 'kid')}</ul>; } }`,
  'x-hmix': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'x-hmix', encapsulation: { type: 'scoped' } })
export class XHmix {
  @Prop() n = 2;
  render() {
    return <div>
      {Array.from({ length: this.n }, (_, i) => <p key={i}><x-leaf a={i} b="b"></x-leaf>{h('em', { class: 'e' + i }, 'e', i)}{[1, 2].map((j) => h('u', null, j))}</p>)}
      {h('div', null, h('span', null, 'a'), h('span', null, 'b'))}
      <x-leaf a="after" b="x"></x-leaf>
    </div>;
  }
}`,
  'x-hlight': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-hlight', styles: 'b{color:red}' })
export class XHlight { render() { return <div>{h('b', { class: 'x' }, 'light')}</div>; } }`,
  'x-hsvgdiv': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-hsvgdiv', encapsulation: { type: 'shadow' } })
export class XHsvgdiv { render() { return <svg><g>{h('div', null, 'x')}</g></svg>; } }`,
  'x-hsvgstyle': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-hsvgstyle', encapsulation: { type: 'shadow' } })
export class XHsvgstyle { render() { return <svg>{h('rect', { style: { fill: 'red' } })}</svg>; } }`,
  'x-hvoid': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-hvoid', encapsulation: { type: 'shadow' } })
export class XHvoid { render() { return <div>{h('br', null)}</div>; } }`,
  'x-hdomprop': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-hdomprop', encapsulation: { type: 'shadow' } })
export class XHdomprop { render() { return <div>{h('div', { innerHTML: '<b>x</b>' })}</div>; } }`,
  'x-hcustom': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-hcustom', encapsulation: { type: 'shadow' } })
export class XHcustom { render() { return <div>{h('x-leaf', { a: 'v' })}</div>; } }`,
  'x-hobj': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-hobj', encapsulation: { type: 'shadow' } })
export class XHobj { render() { return <div>{h('span', { data: { a: 1 } }, 'o')}</div>; } }`,
  'x-hkidtpl': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-hkidtpl', encapsulation: { type: 'shadow' } })
export class XHkidtpl { render() { return <div>{h('div', null, <b>tpl</b>)}</div>; } }`,
  'x-htable': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-htable', encapsulation: { type: 'shadow' } })
export class XHtable { render() { return <div>{h('table', null, h('tr', null))}</div>; } }`,
  'x-hfo': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-hfo', encapsulation: { type: 'shadow' } })
export class XHfo { render() { return <svg>{h('foreignObject', null, h('div', null, 'x'))}</svg>; } }`,
  'x-htbody': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-htbody', encapsulation: { type: 'shadow' } })
export class XHtbody { render() { return <table><tbody>{h('div', null, 'x')}</tbody></table>; } }`,
  'x-hroot': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-hroot', encapsulation: { type: 'shadow' } })
export class XHroot { render() { return h('div', { class: 'r' }, 'root', h('b', null, 'x')) as any; } }`,
  'x-card': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-card', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XCard {
  @Element() el!: HTMLElement;
  render() {
    const hasFooter = !!this.el.querySelector('[slot="footer"]');
    return <div><slot />{hasFooter && <footer><slot name="footer" /></footer>}</div>;
  }
}`,
  'x-cardq': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-cardq', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XCardQ {
  @Element() el!: HTMLElement;
  render() {
    const e = this.el;
    const all = e.querySelectorAll('[slot]');
    const first = e.querySelector('.hi');
    return <ul>
      <li>{String(all.length)}</li>
      <li>{String(e.children.length)}</li>
      <li>{String(e.querySelectorAll('p, b').length)}</li>
      <li>{String(e.querySelectorAll('div.a.b').length)}/{String(e.querySelectorAll('.B').length)}/{String(e.querySelectorAll('#one').length)}/{String(e.querySelectorAll('#ONE').length)}</li>
      <li>{String(e.querySelectorAll('span[data-k="v"]').length)}/{String(e.querySelectorAll('[data-k]:not([hidden])').length)}</li>
      <li>{first ? first.tagName + first.getAttribute('id') + first.hasAttribute('nope') + String(first.getAttribute('nope')) : 'none'}</li>
      <li>{String(e.hasAttribute('data-a'))}/{String(e.getAttribute('data-a'))}/{String(e.getAttribute('DATA-A'))}/{String(e.hasAttribute('data-z'))}/{String(e.querySelector('i') === e.querySelector('i'))}</li>
      <li>{String(e.querySelector('div')!.children[0].localName)}/{String(e.querySelector('div')!.querySelectorAll('*[data-k]').length)}</li>
    </ul>;
  }
}`,
  'x-cardhook': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-cardhook', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XCardHook {
  @Element() el!: HTMLElement;
  n = 0;
  componentWillLoad() { this.n = this.el.querySelectorAll('li').length + (this.el.hasAttribute('open') ? 10 : 0); }
  render() {
    return <p>{String(this.n)}</p>;
  }
}`,
  'x-cardreflect': `import { Component, Element, Prop, h } from '@stencil/core';
@Component({ tag: 'x-cardreflect', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XCardReflect {
  @Element() el!: HTMLElement;
  @Prop({ reflect: true }) mode = 'dark';
  render() {
    return <p>{String(this.el.getAttribute('mode'))}/{String(this.el.hasAttribute('open'))}</p>;
  }
}`,
  'x-cardwrap': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-cardwrap', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XCardWrap {
  @Element() el!: HTMLElement;
  show = true;
  render() {
    return <x-card>{this.show && <footer slot="footer">f</footer>}<p>b</p></x-card>;
  }
}`,
  'x-cardcomb': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-cardcomb', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XCardComb {
  @Element() el!: HTMLElement;
  render() {
    return <p>{String(!!this.el.querySelector('div p'))}</p>;
  }
}`,
  'x-cardpseudo': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-cardpseudo', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XCardPseudo {
  @Element() el!: HTMLElement;
  render() {
    return <p>{String(!!this.el.querySelector('p:first-child'))}</p>;
  }
}`,
  'x-cardtext': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-cardtext', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XCardText {
  @Element() el!: HTMLElement;
  render() {
    return <p>{this.el.querySelector('p')!.textContent}</p>;
  }
}`,
  'x-cardmut': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-cardmut', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XCardMut {
  @Element() el!: HTMLElement;
  render() {
    this.el.querySelector('p')!.setAttribute('a', 'b');
    return <p>m</p>;
  }
}`,
  'x-cardnode': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-cardnode', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XCardNode {
  @Element() el!: HTMLElement;
  render() {
    return <div>{this.el.querySelector('p') as any}</div>;
  }
}`,
  'x-cardclass': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-cardclass', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XCardClass {
  @Element() el!: HTMLElement;
  render() {
    return <p>{String(this.el.hasAttribute('class'))}</p>;
  }
}`,
  'x-cardattrsel': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-cardattrsel', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XCardAttrSel {
  @Element() el!: HTMLElement;
  render() {
    return <p>{String(!!this.el.querySelector('[lang=en]'))}</p>;
  }
}`,
  'x-cardnull': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-cardnull', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XCardNull {
  @Element() el!: HTMLElement;
  render() {
    return <p>{String(!!this.el.querySelector('.null'))}</p>;
  }
}`,
  'x-cardscoped': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-cardscoped', styles: ':host{display:block}', encapsulation: { type: 'scoped' } })
export class XCardScoped {
  @Element() el!: HTMLElement;
  render() {
    return <p>{String(!!this.el.querySelector('p'))}</p>;
  }
}`,
  'x-cardinit': `import { Component, Element, h } from '@stencil/core';
@Component({ tag: 'x-cardinit', styles: ':host{display:block}', encapsulation: { type: 'shadow' } })
export class XCardInit {
  @Element() el!: HTMLElement;
  found = !!this.el.querySelector('p');
  render() {
    return <p>{String(this.found)}</p>;
  }
}`,
};

/** Pages: [name, html, options?, fallbackReason?]. A reason (substring) means the string renderer must fall back. */
export const PAGES = [
  ['shadow + style + prop', '<ssr-badge count="3"></ssr-badge>'],
  ['keyed list of shadow components + event', '<ssr-shop items="a,bb,ccc"></ssr-shop>'],
  ['same, not resumable', '<ssr-shop items="a,bb,ccc"></ssr-shop>', { resumable: false }],
  ['class, style, attr parts, scoped style, conditional', '<x-attrs></x-attrs>'],
  ['<Host>, reflect, shadow + slot element', '<x-host kind="b" n="2"></x-host>'],
  ['functional component, state set in componentWillLoad', '<x-fn rows="4"></x-fn>'],
  ['nested components, list in list', '<x-nest></x-nest>'],
  ['text-only templates in a list of components, every shape of values', '<x-leaves></x-leaves>'],
  ['the same page again: the text around the values is made once', '<x-leaves></x-leaves><x-leafhost></x-leafhost><x-leafhost v="w"></x-leafhost>'],
  ['the same page, not resumable', '<x-leaves></x-leaves><x-leafhost></x-leafhost>', { resumable: false }],
  ['text around two components', 'hello <ssr-badge count="1"></ssr-badge> and <ssr-badge count="2"></ssr-badge>!'],
  ['a global counter in fields and hooks: the order components run in', '<x-order></x-order>'],
  ['a list returned straight from render: entries connect last to first', '<x-rootlist></x-rootlist>'],
  ['a list of lists returned from render', '<x-nestlist></x-nestlist>'],
  ['page-level components in order', '<x-uid name="p1"></x-uid><x-uid name="p2"></x-uid>'],
  ['shadow component with parts in its light children', '<x-shellhost n="5"></x-shellhost>'],
  ['properties, refs, spreads of native elements', '<x-parts></x-parts>'],
  ['properties, with the state flipped', '<x-parts on="false"></x-parts>'],
  ['svg: attributes, class, functional component, text', '<x-svg size="12"></x-svg>'],
  ['style objects and strings', '<x-style w="1.5em"></x-style>'],
  ['an event emitted to the element\'s own listener', '<x-listenown></x-listenown>'],
  ['a component with props the page cannot serialize (s-rh)', '<x-fnprophost></x-fnprophost>'],
  ['lists with and without something to run, skipped or not', '<x-listskip></x-listskip>'],
  ['shadow component list in a shadow root', '<x-shadowlist n="4"></x-shadowlist>'],
  ['a regular list (compactIds elides its marks), and an empty one', '<ssr-regular></ssr-regular><ssr-regular items=""></ssr-regular><ssr-regular items="x"></ssr-regular><ssr-regular items="x,yy"></ssr-regular>'],
  ['a list whose entries differ in shape keeps its marks', '<ssr-mixed></ssr-mixed><ssr-mixed items="a,b"></ssr-mixed>'],
  ['lists in a list', '<ssr-nest></ssr-nest><ssr-nest rows="ab,c,def"></ssr-nest>'],
  ['hooks order and disconnected', '<x-hooks name="a"></x-hooks><x-hooks name="b"></x-hooks><x-hookslog></x-hookslog>'],
  ['getAssetPath, Build, getMode', '<x-misc></x-misc><x-misc src="/abs.png"></x-misc>'],
  ['text: escaping, entities, lists of text', '<x-text></x-text><x-text v="0"></x-text><x-text v="  &amp;  "></x-text>'],
  ['state script: numbers, objects, arrays, state', '<x-json n="5" s="t" st="x"></x-json><x-json></x-json>'],
  ['page markup: comments, void elements, attributes, entities, nested', '<!-- c --><div class="a  b" id=x data-q=\'1"2\' hidden><br><img src="a.png" alt=""><span>a &amp; b &lt; &gt; &quot; &nbsp; &#169;</span><!----></div> tail <p>para</p>'],
  ['page markup: svg', '<svg viewBox="0 0 10 10" class="x"><path d="M0 0" stroke-width="1"/><g><circle r="2"/></g></svg>'],
  ['page with only text', 'just text'],
  ['page with unknown custom element', '<unknown-el a="1"><b>x</b></unknown-el><ssr-badge count="1"></ssr-badge>'],
  ['light-DOM component, own content only', '<x-lightplain n="3"></x-lightplain>'],
  ['lazyDefine', '<ssr-badge count="1"></ssr-badge><x-fnprop></x-fnprop><x-listenhost></x-listenhost>', { lazyDefine: 'wake' }],
  ['lazyDefine idle', '<ssr-badge count="1"></ssr-badge><x-fnprop></x-fnprop>', { lazyDefine: 'idle' }],
  ['event types that wait, and ones that hydrate on load', '<x-listenhost></x-listenhost>'],
  ['property matrix on native elements', '<x-matrix></x-matrix>'],
  ['property matrix, plain values', '<x-matrix v="ok"></x-matrix>'],
  ['class forms', '<x-classes></x-classes>'],
  ['fragment root', '<x-frag></x-frag>'],
  ['null root', '<x-nullroot></x-nullroot><x-nullroot show></x-nullroot>'],
  ['text root', '<x-textroot></x-textroot><x-textroot t=""></x-textroot>'],
  ['no render method', '<x-norender></x-norender>'],
  ['reflected props, set in componentWillLoad', '<x-reflect a="attr" b="false" c="2" g="7"></x-reflect>'],
  ['reflected props set by a parent', '<x-reflecthost></x-reflecthost>'],
  ['attribute parsing of props', '<x-parse n="42" b="" s="y" my-attr="ma"></x-parse><x-parse n="abc" b="false"></x-parse>'],
  ['mixed lists: elements, text, null, nested, duplicate keys', '<x-mixed></x-mixed>'],
  ['<Host> with class, aria, hidden, style', '<x-hostmix></x-hostmix><x-hostmix on="false" mode="q"></x-hostmix>'],
  ['a component with attributes set by its parent', '<x-hostuse></x-hostuse>'],
  ['light components in light components', '<x-lightnested></x-lightnested>'],
  ['styles of several components in a shadow root', '<x-twostyles></x-twostyles>'],
  ['string keys, a component per entry', '<x-strkey></x-strkey>'],
  ['a component with state and a click handler', '<x-click></x-click>'],
  ['lazyDefine wake: a waiting tag is listed in lt', '<x-click></x-click>', { lazyDefine: 'wake' }],
  ['lazyDefine idle, with a :defined rule in the page', '<style>x-click:not(:defined){visibility:hidden}</style><x-click></x-click>', { lazyDefine: 'idle' }],
  ['a page <table> with tbody, next to a component', '<x-attrs></x-attrs><table><tbody><tr><td>1</td></tr></tbody></table>'],
  ['a page table with thead, tbody, tfoot, attributes and a component in cells', '<table class="t" id="a-b"><thead><tr><th scope="col">N</th><th>V</th></tr></thead><tbody><tr><td><x-attrs></x-attrs></td><td>a <b>b</b> &amp; c</td></tr><tr><td><x-uid name="t"></x-uid></td><td></td></tr></tbody><tfoot><tr><td colspan="2">end</td></tr></tfoot></table>'],
  ['a page table with whitespace between its parts and a nested table', '<table>\n  <tbody>\n    <tr>\n      <td><table><tbody><tr><td>in</td></tr></tbody></table></td>\n    </tr>\n  </tbody>\n</table>'],
  ['a page table with comments between its parts', '<table><!--a--><tbody><!--b--><tr><!--c--><td>1<!--d--></td></tr></tbody></table>'],
  // Fallbacks
  ['FALLBACK style set by a parent and by <Host>', '<x-hostusestyle></x-hostusestyle>', undefined, 'style set by'],
  ['scoped component with a default <slot> and a text child', '<x-btn>Save</x-btn>'],
  ['scoped <slot>: an element child and text', '<x-btn><b>S</b> a</x-btn>'],
  ['scoped <slot>: whitespace child', '<x-btn> </x-btn>'],
  ['scoped <slot>: whitespace around text and elements', '<x-btn>\n  <b>S</b>\n  <i class="k" title="a>b">x<br>y</i> &amp; z &lt;\n</x-btn>'],
  ['scoped <slot>: no children', '<x-btn></x-btn>'],
  ['scoped <slot>: several hosts, text around', 'a<x-btn>One</x-btn> b <x-btn><u>Two</u></x-btn><p>c</p><x-btn>Three</x-btn>'],
  ['light <slot> (no encapsulation), text and elements', '<x-btnnone>q<b>w</b> e</x-btnnone><x-btnnone></x-btnnone>'],
  ['scoped <slot> with state and an event', '<x-btnstate>a</x-btnstate><x-btnstate><b>b</b></x-btnstate>'],
  ['scoped <slot>: children of a host in a template, in lists', '<x-btnlist></x-btnlist><x-btnlist items=\'["a"]\'></x-btnlist>'],
  ['scoped <slot> in a template with static children', '<x-btnuse items=\'["a","b","c"]\'></x-btnuse>'],
  ['FALLBACK a named <slot> with children', '<x-slotnamed><b slot="a">x</b></x-slotnamed>', undefined, 'slot'],
  ['FALLBACK a named <slot>, unnamed children', '<x-slotnamed>x</x-slotnamed>', undefined, 'slot'],
  ['FALLBACK two <slot>s', '<x-slottwo>x</x-slottwo>', undefined, 'slot'],
  ['FALLBACK a conditional <slot>', '<x-slotcond>x</x-slotcond>', undefined, 'slot'],
  ['FALLBACK a conditional <slot> that is off', '<x-slotcond on={false}>x</x-slotcond>', undefined, 'slot'],
  ['FALLBACK a <slot> at the top of the template', '<x-slottop>x</x-slottop>', undefined, 'slot'],
  ['FALLBACK a <slot> with fallback content', '<x-slotfb>x</x-slotfb>', undefined, 'slot'],
  ['FALLBACK a <slot> with fallback content, no children', '<x-slotfb></x-slotfb>', undefined, 'slot'],
  ['FALLBACK a component among the slotted children', '<x-btn><x-lightplain></x-lightplain></x-btn>', undefined, 'slot'],
  ['FALLBACK a component among the slotted children of a template', '<x-btncmp></x-btncmp>', undefined, 'slot'],
  ['FALLBACK a comment among the slotted children', '<x-btn>a<!--c-->b</x-btn>', undefined, 'slot'],
  ['FALLBACK slotted children with a part', '<x-btndyn label="Z"></x-btndyn>', undefined, 'slot'],
  ['FALLBACK a <style> among the slotted children', '<x-btn><style>.a{color:red}</style></x-btn>', undefined, 'slot'],
  ['FALLBACK children for a light component that renders no <slot>', '<x-lightplain n="1">kid</x-lightplain>', undefined, 'slot'],
  ['FALLBACK scoped <slot>', '<ssr-card heading="Hi"><b slot="title">T</b>body</ssr-card>', undefined, 'slot'],
  ['FALLBACK light children of a light component in the page', '<x-lightplain n="3"><b>kid</b></x-lightplain>', undefined, 'light'],
  ['FALLBACK light slots in a template', '<x-lightuse></x-lightuse>', undefined, 'slot'],
  ['FALLBACK document in a hook', '<x-dom></x-dom>', undefined, 'document'],
  ['FALLBACK typeof window in render', '<x-typeof></x-typeof>', undefined, 'window'],
  ['FALLBACK a hook that catches the DOM access', '<x-swallow></x-swallow>', undefined, 'document'],
  ['FALLBACK async componentWillLoad', '<x-async></x-async>', undefined, 'async'],
  ['FALLBACK a hook returning a promise', '<x-thenable></x-thenable>', undefined, 'promise'],
  ['FALLBACK a timer started by a hook', '<x-timer></x-timer>', undefined, 'setTimeout'],
  ['FALLBACK a promise continuation that sets state', '<x-late></x-late>', undefined, 'after'],
  ['FALLBACK state set in componentDidLoad', '<x-after></x-after>', undefined, 'after the first render'],
  ['FALLBACK state set in componentDidRender', '<x-didrender></x-didrender>', undefined, 'first render'],
  ['FALLBACK @Element used in a hook', '<x-element></x-element>', undefined, 'element'],
  ['FALLBACK @Element read in render', '<x-elementread></x-elementread>', undefined, 'element'],
  ['FALLBACK a ref used in a hook', '<x-ref></x-ref>', undefined, 'ref'],
  ['FALLBACK a ref callback using the element', '<x-refuse></x-refuse>', undefined, 'ref'],
  ['FALLBACK a signal in a part', '<ssr-live></ssr-live>', undefined, 'signal'],
  ['FALLBACK a dynamic tag (vnode)', '<x-vnode></x-vnode>', undefined, 'tag'],
  ['FALLBACK a table in a template', '<x-table></x-table>', undefined, 'table'],
  ['a table with an explicit tbody, in a shadow root', '<x-tablesimple></x-tablesimple>'],
  ['a table with caption, colgroup, thead, tbody, tfoot, nested table, parts', '<x-tablefull></x-tablefull><x-tablefull v="q"></x-tablefull>'],
  ['a list of rows in a tbody', '<x-tablerows></x-tablerows><x-tablerows n="0"></x-tablerows><x-tablerows n="5"></x-tablerows>'],
  ['a tbody whose part is empty or a row', '<x-tableempty></x-tableempty><x-tableempty on></x-tableempty>'],
  ['FALLBACK a table without tbody (rows in the table)', '<x-tablenotbody></x-tablenotbody>', undefined, '<tr> in <table>'],
  ['FALLBACK text in a table', '<x-tabletext></x-tabletext>', undefined, 'text in a table'],
  ['FALLBACK a div in a table', '<x-tablediv></x-tablediv>', undefined, '<div> in <table>'],
  ['FALLBACK a component in a row', '<x-tablecomp></x-tablecomp>', undefined, '<x-leaf> in <tr>'],
  ['FALLBACK a text part in a row', '<x-tabletextpart></x-tabletextpart>', undefined, 'text in a table'],
  ['FALLBACK a list of divs in a tbody', '<x-tablebadlist></x-tablebadlist>', undefined, 'outside the parent'],
  ['a list of cells in a row', '<x-tablecells></x-tablecells>'],
  ['FALLBACK rows in a div', '<x-tablerowsindiv></x-tablerowsindiv>', undefined, 'outside the parent'],
  ['FALLBACK a row as the root of a template', '<x-tablerowroot></x-tablerowroot>', undefined, 'outside the parent'],
  ['FALLBACK a select in a template', '<x-select></x-select>', undefined, 'select'],
  ['FALLBACK a textarea in a template', '<x-textarea></x-textarea>', undefined, 'textarea'],
  ['FALLBACK <div> inside <p>', '<x-pnest></x-pnest>', undefined, '<p>'],
  ['FALLBACK the value property', '<x-valueprop></x-valueprop>', undefined, 'property'],
  ['FALLBACK an object for a property', '<x-propobj></x-propobj>', undefined, 'property'],
  ['an attribute that happy-dom has no property for', '<x-tabindex></x-tabindex>'],
  ['FALLBACK writeTask', '<x-writetask></x-writetask>', undefined, 'writeTask'],
  ['FALLBACK an event that bubbles to a listener above the emitter', '<x-listenabove></x-listenabove>', undefined, 'listeners'],
  ['FALLBACK an event that a @Listen on the host hears', '<x-hostlisten></x-hostlisten>', undefined, 'listeners'],
  ['FALLBACK a style the DOM would rewrite', '<x-styleunsafe></x-styleunsafe>', undefined, 'style'],
  ['style values that are var(), shorthands and custom properties', '<x-stylevar></x-stylevar>'],
  ['FALLBACK var() style: x-varmix', '<x-varmix></x-varmix>', undefined, 'family'],
  ['FALLBACK var() style: x-varmix2', '<x-varmix2></x-varmix2>', undefined, 'family'],
  ['FALLBACK var() style: x-varborder', '<x-varborder></x-varborder>', undefined, 'style border'],
  ['FALLBACK var() style: x-varfallback', '<x-varfallback></x-varfallback>', undefined, 'style color'],
  ['FALLBACK var() style: x-varimportant', '<x-varimportant></x-varimportant>', undefined, 'style color'],
  ['FALLBACK var() style: x-varmulti', '<x-varmulti></x-varmulti>', undefined, 'style margin'],
  ['FALLBACK var() style: x-varcalc', '<x-varcalc></x-varcalc>', undefined, 'style width'],
  ['FALLBACK var() style: x-varcustomlong', '<x-varcustomlong></x-varcustomlong>', undefined, 'style --x'],
  ['FALLBACK var() style: x-varrepeat', '<x-varrepeat></x-varrepeat>', undefined, 'repeated'],
  ['FALLBACK page markup the HTML parser restructures', '<table><tr><td>1</td></tr></table>', undefined, 'table'],
  ['FALLBACK a page table with a row outside a section', '<table><tbody><tr><td>1</td></tr></tbody><tr><td>2</td></tr></table>', undefined, 'table'],
  ['FALLBACK a page table with text directly in a row', '<table><tbody><tr>x<td>1</td></tr></tbody></table>', undefined, 'moves it out'],
  ['FALLBACK a page table with text directly in a table', '<table>x<tbody><tr><td>1</td></tr></tbody></table>', undefined, 'moves it out'],
  ['FALLBACK a page table with a component directly in a section', '<table><tbody><x-attrs></x-attrs><tr><td>1</td></tr></tbody></table>', undefined, 'moves it out'],
  ['FALLBACK a page table with a component directly in a row', '<table><tbody><tr><x-attrs></x-attrs><td>1</td></tr></tbody></table>', undefined, 'moves it out'],
  ['FALLBACK a page table with an element directly in a table', '<table><div>x</div><tbody><tr><td>1</td></tr></tbody></table>', undefined, 'moves it out'],
  ['a page table with a caption', '<table><caption>c</caption><tbody><tr><td>1</td></tr></tbody></table>'],
  ['FALLBACK a page table with unclosed cells', '<table><tbody><tr><td>1<td>2</tr></tbody></table>', undefined, 'restructures'],
  ['FALLBACK a page cell outside a table', '<div><td>1</td></div>', undefined, 'restructures'],
  ['FALLBACK a page <p> that a <div> closes', '<p>a<div>b</div></p>', undefined, '<p>'],
  ['page text: legacy entities without a semicolon', '<x-text></x-text><p>Fish &amp chips &copy 2020, &lt 3 &gt x &quot q &nbsp x &reg &para; &eacute</p>'],
  ['page text: numeric references without a semicolon', '<p>&#38 a &#x26 b &#65 &#x41g &#169x &#8364 &#34</p>'],
  ['page text: non-entities stay literal', '<p>&b=2 &1 &amp;amp &zzz-1 a & b &&amp</p>'],
  ['page attributes: entities without a semicolon', '<a href="/p?a=1&b=2&amp=3&copy=4&c=&copy_id=5" title="&amp chips &copy 2020" data-x=\'&lt 3 &#38 &#x26 &xyz\' lang=&copy>x &amp</a>'],
  ['page attributes: a bare ampersand and unquoted values', '<div id=a&b class="x &amp" data-y=&#65 data-z="&quot q">t</div>'],
  ['FALLBACK a name that is not a legacy entity and starts a longer one', '<p>&euro &foo &Amp x</p>', undefined, 'entity'],
  ['FALLBACK an upper-case legacy entity without a semicolon', '<p>&AMP x</p>', undefined, 'entity'],
  ['FALLBACK a legacy entity followed by more name', '<p>&ampx &notin &copy2020 &lt3</p>', undefined, 'entity'],
  ['FALLBACK a name happy-dom decodes erratically', '<p>&eta= &Psi-</p>', undefined, 'entity'],
  ['FALLBACK a name that starts a longer entity in an attribute value', '<a href="?page=2&lang=en">x</a>', undefined, 'entity'],
  ['FALLBACK a numeric reference without digits', '<p>&#xg</p>', undefined, 'character reference'],
  ['FALLBACK a control numeric reference without a semicolon', '<p>&#128 &#0</p>', undefined, 'character reference'],
  ['FALLBACK an unknown entity', 'a &acd; b', undefined, 'entity'],
  // CR is kept as it is (happy-dom does not normalize CRLF or lone CR to LF)
  ['CRLF line endings around a component (#353)', '<div>\r\n  <x-uid name="a"></x-uid>\r\n</div>'],
  ['lone CR in text and between tags', 'a\rb<div>\r<x-uid name="a"></x-uid>\r</div>\r'],
  ['CR and CRLF in attribute values and in a tag', '<div\r\ntitle="a\r\nb\rc" data-x=\'q\rr\'\r></div>'],
  ['CRLF in a component\'s light children and attribute', '<x-host kind="b\r\nc" n="2">\r\n  <b>x\r\ny</b>\r\n</x-host>'],
  ['CR in a prop value rendered as text', '<x-uid name="a\r\nb\rc"></x-uid>'],
  ['CR in a comment and a <style>', '<!--a\r\nb\rc--><style>.a{\r\n}\r</style>'],
  ['FALLBACK CR in a <pre>', '<pre>\r\nx\r\ny</pre>', undefined, '<pre>'],
  ['FALLBACK CR in a <textarea>', '<textarea>\r\nx</textarea>', undefined, 'textarea'],
  ['FALLBACK a control character with CRLF', '<div>\r\n\u0001</div>', undefined, 'control'],
  ['h(): an svg icon drawn from data (static tags, attributes)', '<x-icon></x-icon>'],
  ['h(): scoped, nested children, text escaping, class, style, keys', '<x-hdom label="x &amp; <y>"></x-hdom>'],
  ['h(): svg namespace, standalone and inside an svg template', '<x-hsvg></x-hsvg>'],
  ['h(): a vnode as the render result', '<x-hroot></x-hroot>'],
  ['h(): in a page with other components, twice', '<x-icon></x-icon><x-hdom></x-hdom><x-icon></x-icon>'],
  ['FALLBACK h() with an event handler', '<x-hevent></x-hevent>', undefined, 'event handler'],
  ['FALLBACK h() with a lowercase on* handler', '<x-hevent2></x-hevent2>', undefined, 'plain value'],
  ['FALLBACK h() with a ref', '<x-href></x-href>', undefined, 'ref'],
  ['h(): a functional component as the tag (called, as the DOM runtime does)', '<x-hfn></x-hfn>'],
  ['h(): among components and lists, with and without a scope', '<x-hmix n="3"></x-hmix><x-hlight></x-hlight>'],
  ['FALLBACK h() a void element', '<x-hvoid></x-hvoid>', undefined, '<br>'],
  ['FALLBACK h() an html tag inside svg', '<x-hsvgdiv></x-hsvgdiv>', undefined, '<div>'],
  ['FALLBACK h() style on an svg element', '<x-hsvgstyle></x-hsvgstyle>', undefined, 'style'],
  ['FALLBACK h() with a custom element tag', '<x-hcustom></x-hcustom>', undefined, 'custom element'],
  ['FALLBACK h() with a DOM property', '<x-hdomprop></x-hdomprop>', undefined, 'property'],
  ['FALLBACK h() with an object prop', '<x-hobj></x-hobj>', undefined, 'plain value'],
  ['FALLBACK h() with a template child', '<x-hkidtpl></x-hkidtpl>', undefined, 'child'],
  ['FALLBACK h() with a table tag', '<x-htable></x-htable>', undefined, '<table>'],
  ['FALLBACK h() foreignObject', '<x-hfo></x-hfo>', undefined, 'foreignObject'],
  ['FALLBACK h() in a table section', '<x-htbody></x-htbody>', undefined, 'h() vnode in a table'],
  ['light children: a named slot that is filled', '<x-card><p>Body</p><div slot="footer">F</div></x-card>'],
  ['light children: a named slot that is empty', '<x-card><p>Body</p></x-card>'],
  ['light children: no children', '<x-card></x-card>'],
  ['light children: a slot attribute on a nested child only', '<x-card><section><b slot="footer">x</b></section></x-card>'],
  ['light children: queries, lists, attributes and identity', '<x-cardq data-a="1"><div class="a b" id="one"><b class="hi" id="i1">x</b></div><p slot="s">p</p><span data-k="v">s</span><span data-k="w" hidden>t</span><i>i</i></x-cardq>'],
  ['light children: queries over an empty host', '<x-cardq><div><u></u></div></x-cardq>'],
  ['light children: an unknown custom element among them', '<x-cardq><x-nothing slot="s" class="hi"><b>b</b></x-nothing><div><u></u></div></x-cardq>'],
  ['light children: several hosts, one filled', '<x-card><div slot="footer">1</div></x-card><x-card><p>2</p></x-card>'],
  ['light children in a hook', '<x-cardhook open><ul><li>a</li><li>b</li></ul></x-cardhook>'],
  ['light children in a hook, no children', '<x-cardhook></x-cardhook>'],
  ['host attributes: a reflected prop', '<x-cardreflect open></x-cardreflect>'],
  ['FALLBACK light children that a template builds from parts', '<x-cardwrap></x-cardwrap>', undefined, 'parts'],
  ['FALLBACK a light child component among the light children', '<x-cardq><x-attrs></x-attrs><div><u></u></div></x-cardq>', undefined, 'component'],
  ['FALLBACK a shadow component among the light children', '<x-card><x-host></x-host></x-card>', undefined, 'component'],
  ['FALLBACK a descendant selector on the light children', '<x-cardcomb><div><p>a</p></div></x-cardcomb>', undefined, 'selector'],
  ['FALLBACK a pseudo-class on the light children', '<x-cardpseudo><p>a</p></x-cardpseudo>', undefined, 'selector'],
  ['FALLBACK a caseless attribute selector', '<x-cardattrsel><p lang="EN">a</p></x-cardattrsel>', undefined, 'selector'],
  ['FALLBACK the class named null', '<x-cardnull><p>a</p></x-cardnull>', undefined, 'selector'],
  ['FALLBACK textContent of a light child', '<x-cardtext><p>a</p></x-cardtext>', undefined, 'textContent'],
  ['FALLBACK a write to a light child', '<x-cardmut><p>a</p></x-cardmut>', undefined, 'setAttribute'],
  ['FALLBACK a light child used as a value', '<x-cardnode><p>a</p></x-cardnode>', undefined, 'light child'],
  ['FALLBACK the host class attribute', '<x-cardclass class="k"></x-cardclass>', undefined, 'class'],
  ['FALLBACK a query in a light-DOM component', '<x-cardscoped></x-cardscoped>', undefined, 'light-DOM'],
  ['FALLBACK a query before the light children are known', '<x-cardinit><p>a</p></x-cardinit>', undefined, 'before its light children'],
];

/** The component sources: the SSR fixtures, then the extra ones. */
export function sources({ ssrRender = false } = {}) {
  return { ...compiledSources('@popcorn245/stencilrs/runtime', { ssrRender }), ...Object.fromEntries(Object.entries(EXTRA).map(([tag, src]) => [tag, compile(tag, src, ssrRender)])) };
}
function compile(tag, src, ssrRender) {
  const { code, diagnostics } = transpile(src, { file: `${tag}.tsx`, componentExport: 'stencilrs', ssrRender });
  const errors = diagnostics.filter((d) => d.level === 'error');
  if (errors.length) throw new Error(`${tag}: ${errors.map((d) => d.message).join('\n')}`);
  return code;
}

/** Writes every component for `runtimeUrl` into a fresh temp dir, and returns the loader of them all. */
export function writeBundle(runtimeUrl, { ssrRender = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rs-str-'));
  mkdirSync(dir, { recursive: true });
  const urls = [];
  for (const [tag, code] of Object.entries(sources({ ssrRender }))) {
    const file = join(dir, `${tag}.mjs`);
    writeFileSync(file, code.replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(runtimeUrl)));
    urls.push(pathToFileURL(file).href);
  }
  return { dir, urls, load: () => Promise.all(urls.map((u) => import(u))) };
}
