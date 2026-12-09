import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

import { build } from 'vite';

import { generateTypes } from '../index.js';
import stencilrs from '../vite.js';

const require = createRequire(import.meta.url);
const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const project = mkdtempSync(join(tmpdir(), 'stencilrs-types-'));
after(() => rmSync(project, { recursive: true, force: true }));
// So `@stencil/core/runtime` and `typescript` resolve from the project.
symlinkSync(join(repo, 'node_modules'), join(project, 'node_modules'), 'dir');

const write = (name, text) => {
  const file = join(project, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};

write('stubs/some-package.d.ts', 'export interface Config { debug: boolean }\n');
write('src/types.ts', `export interface Foo { a: string }\nexport type Bar = number;\n`);
const cornProbe = `import { Component, Prop, Event, EventEmitter, Method } from '@stencil/core';
import { Foo, Bar as Baz } from './types';
import type { Config } from 'some-package';

export interface Local { x: number }
interface Secret { y: number }

/** A probe. */
@Component({ tag: 'corn-probe', styleUrl: 'corn-probe.css', encapsulation: { type: 'shadow' } })
export class CornProbe {
  /** The topology to show. */
  @Prop() topology: { nodes: { id: string }[] } = { nodes: [] };
  @Prop() src?: string;
  @Prop() required!: Foo;
  @Prop() renamed: Baz;
  @Prop() local: Local;
  @Prop() secret: Secret;
  @Prop() config: Config;
  @Prop() unknown: SomeAmbientThing;
  @Event() cornSelect!: EventEmitter<{ id: string }>;
  /** Fired with a Foo. */
  @Event() fooPicked: EventEmitter<Foo>;
  @Event() plain: EventEmitter;
  /** Focus a node. */
  @Method() async focusNode(id: string): Promise<void> {}
  @Method() async getFoo(): Promise<Foo> { return null as any; }
}
`;
const cornProbeFile = write('src/corn-probe.tsx', cornProbe);
const outFile = join(project, 'dist/components.d.ts');
const gen = generateTypes([{ file: cornProbeFile, source: cornProbe }], { outFile });
const dts = gen.code;
// `tag: 'x'` plus the second component, in a file of its own.
const plainSource = `import { Component, h } from '@stencil/core';
@Component({ tag: 'app-plain' })
export class AppPlain { render() { return <p/>; } }
`;

test('element interface carries @Prop properties and @Method methods', () => {
  assert.deepEqual(gen.components, ['corn-probe']);
  assert.match(dts, /export namespace Components \{[\s\S]*interface CornProbe \{/);
  assert.match(dts, /"topology": \{ nodes: \{ id: string \}\[\] \};/);
  assert.match(dts, /"focusNode": \(id: string\) => Promise<void>;/);
  assert.match(dts, /"getFoo": \(\) => Promise<Foo>;/);
  assert.match(dts, /interface HTMLCornProbeElement extends Components\.CornProbe, HTMLStencilElement \{/);
  assert.match(dts, /var HTMLCornProbeElement: \{\n\s+prototype: HTMLCornProbeElement;\n\s+new \(\): HTMLCornProbeElement;/);
});

test('the tag is in HTMLElementTagNameMap', () => {
  assert.match(dts, /interface HTMLElementTagNameMap \{\n\s+"corn-probe": HTMLCornProbeElement;/);
});

test('custom events are typed, with Stencil\'s CustomEvent interface and addEventListener overloads', () => {
  assert.match(dts, /export interface CornProbeCustomEvent<T> extends CustomEvent<T> \{\n\s+detail: T;\n\s+target: HTMLCornProbeElement;/);
  assert.match(dts, /interface HTMLCornProbeElementEventMap \{\n\s+"cornSelect": \{ id: string \};/);
  assert.match(dts, /addEventListener<K extends keyof HTMLCornProbeElementEventMap>\(type: K, listener: \(this: HTMLCornProbeElement, ev: CornProbeCustomEvent<HTMLCornProbeElementEventMap\[K\]>\)/);
  assert.match(dts, /"plain": any;/);
});

test('JSX: LocalJSX, IntrinsicElements and the @stencil/core augmentation', () => {
  assert.match(dts, /declare namespace LocalJSX \{\n\s+\/\*\* A probe\. \*\/\n\s+interface CornProbe \{/);
  assert.match(dts, /"onCornSelect"\?: \(event: CornProbeCustomEvent<\{ id: string \}>\) => void;/);
  assert.match(dts, /"onFooPicked"\?: \(event: CornProbeCustomEvent<Foo>\) => void;/);
  // Props with an attribute are also accepted as `attr:name` / `prop:name`, as Stencil v5 writes it.
  assert.match(dts, /interface CornProbeAttributes \{[^}]*"src": string;/);
  assert.match(dts, /interface IntrinsicElements \{\n\s+"corn-probe": Omit<CornProbe, keyof CornProbeAttributes> & /);
  assert.match(dts, /export \{ LocalJSX as JSX \};/);
  assert.match(dts, /declare module "@stencil\/core" \{[\s\S]*"corn-probe": LocalJSX\.IntrinsicElements\["corn-probe"\] & JSXBase\.HTMLAttributes<HTMLCornProbeElement>;/);
  assert.match(dts, /import \{ HTMLStencilElement, JSXBase \} from "@stencil\/core\/runtime";/);
});

test('required props lose the ? in JSX, optional ones keep it on the element too', () => {
  const [components, , jsx] = dts.split(/^declare (?:global|namespace LocalJSX)/m);
  assert.match(components, /"src"\?: string;/);
  assert.match(components, /"topology": \{/); // has a default: not optional on the element
  assert.match(components, /"required": Foo;/);
  assert.match(jsx, /"required": Foo;/);
  assert.match(jsx, /"topology"\?: \{/);
  assert.match(jsx, /"src"\?: string;/);
});

test('JSDoc from the source is carried over', () => {
  assert.match(dts, /\/\*\* A probe\. \*\/\n\s+interface CornProbe/);
  assert.match(dts, /\* The topology to show\.\n\s+\* @default \{ nodes: \[\] \}\n\s+\*\/\n\s+"topology"/);
  assert.match(dts, /\/\*\* Focus a node\. \*\/\n\s+"focusNode"/);
  assert.match(dts, /\/\*\* Fired with a Foo\. \*\/\n\s+"onFooPicked"/);
});

test('types imported from a relative module are written in; packages stay as written (#226)', () => {
  assert.match(dts, /export interface Foo \{ a: string \}/);
  assert.match(dts, /export type Bar = number;/);
  assert.match(dts, /"renamed": Bar;/);
  assert.doesNotMatch(dts, /from "\.\.\/src\//);
  assert.match(dts, /import type \{ Config \} from "some-package";/);
  // A type declared in the component file is written in as well, exported or not.
  assert.match(dts, /export interface Local \{ x: number \}/);
  // What cannot be written in is imported, relative to the declaration file.
  const fallback = generateTypes([{ file: cornProbeFile, source: cornProbe }], { outFile, readFile: () => null }).code;
  assert.match(fallback, /import type \{ Foo, Bar as Baz \} from "\.\.\/src\/types";/);
  assert.match(fallback, /export type \{ Foo, Bar as Baz \} from "\.\.\/src\/types";/);
  assert.match(fallback, /"renamed": Baz;/);
});

test('a type that cannot be resolved is any, with a comment, and a diagnostic', () => {
  assert.match(dts, /"secret": Secret;/);
  assert.match(dts, /\ninterface Secret \{ y: number \}/);
  assert.match(dts, /"unknown": any \/\* unresolved: SomeAmbientThing \*\/;/);
  assert.ok(gen.diagnostics.some((d) => /SomeAmbientThing/.test(d.message)));
});

test('imports from different modules with the same name do not collide', () => {
  const source = `import { Component, Prop } from '@stencil/core';
import { Item } from './a';
import { Item as Other } from './b';
@Component({ tag: 'x-y' })
export class XY { @Prop() one: Item; @Prop() two: Other[]; }`;
  write('src/a.ts', 'export type Item = 1;');
  write('src/b.ts', 'export type Item = 2;');
  const { code } = generateTypes([{ file: join(project, 'src/x-y.tsx'), source }], { outFile });
  assert.match(code, /export type Item = 1;\nexport type Item1 = 2;/);
  assert.match(code, /"one": Item;/);
  assert.match(code, /"two": Item1\[\];/);
  const imported = generateTypes([{ file: join(project, 'src/x-y.tsx'), source }], { outFile, readFile: () => null }).code;
  assert.match(imported, /import type \{ Item \} from "\.\.\/src\/a";/);
  assert.match(imported, /import type \{ Item as Other \} from "\.\.\/src\/b";/);
  assert.match(imported, /"two": Other\[\];/);
});

test('components in several modules are sorted by tag, once each', () => {
  const { code, components } = generateTypes(
    [
      { file: join(project, 'src/plain.tsx'), source: plainSource },
      { file: cornProbeFile, source: cornProbe },
    ],
    { outFile },
  );
  assert.deepEqual(components, ['app-plain', 'corn-probe']);
  assert.ok(code.indexOf('"app-plain": HTMLAppPlainElement') < code.indexOf('"corn-probe": HTMLCornProbeElement'));
  assert.doesNotMatch(code.split('declare global')[0].split('export namespace')[1] ?? '', /CustomEvent<T>[\s\S]*AppPlain/);
});

// The generated file and a consumer, through the TypeScript compiler.
const typecheck = (files, extra = {}, base = project) => {
  const ts = require('typescript');
  const program = ts.createProgram(files, {
    noEmit: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    lib: ['lib.esnext.d.ts', 'lib.dom.d.ts'],
    baseUrl: base,
    paths: { 'some-package': ['./stubs/some-package.d.ts'] },
    ...extra,
  });
  // Only what is in the generated file and the consumer: not Stencil's own typings or the component sources.
  const mine = (d) => d.file && !/[\\/](node_modules|src)[\\/]/.test(d.file.fileName);
  return ts.getPreEmitDiagnostics(program).filter(mine).map((d) => `${d.file?.fileName ?? ''}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
};

// A project of its own with nothing installed: what a consumer of the published `dist/` has.
const typecheckIn = (dir, files) => typecheck(files, { paths: undefined, baseUrl: undefined, typeRoots: [] }, dir);

test('the generated declarations type-check, and a consumer sees typed props, events and JSX', () => {
  // Without the unresolvable members, which are `any` anyway.
  const good = cornProbe.replace(/  @Prop\(\) (secret|unknown).*\n/g, '');
  const { code } = generateTypes([{ file: cornProbeFile, source: good }], { outFile });
  const dtsFile = write('dist/components.d.ts', code);
  const consumer = write(
    'consumer/use.tsx',
    `import type { CornProbeCustomEvent, JSX } from '../dist/components';
const el = document.querySelector('corn-probe')!;
el.topology = { nodes: [] };
el.src = 'x';
el.addEventListener('cornSelect', (event) => { const id: string = event.detail.id; void id; });
el.addEventListener('click', (event) => { void event.clientX; });
const done: Promise<void> = el.focusNode('a');
void done;
const onSel = (e: CornProbeCustomEvent<{ id: string }>) => e.detail.id;
const props: JSX.CornProbe = { topology: { nodes: [{ id: 'a' }] }, required: { a: 'x' }, onCornSelect: onSel };
void props;
const tag: HTMLElementTagNameMap['corn-probe'] = el;
void tag;
`,
  );
  assert.deepEqual(typecheck([dtsFile, consumer]), []);

  // And it rejects what it should.
  const bad = write(
    'consumer/bad.ts',
    `import '../dist/components';
const el = document.querySelector('corn-probe')!;
el.topology = 5;
el.addEventListener('cornSelect', (event) => { event.detail.nope; });
`,
  );
  const errors = typecheck([dtsFile, bad]);
  assert.equal(errors.length, 2, errors.join('\n'));
});

test('the declarations with unresolved members still type-check', () => {
  const dtsFile = write('dist/components.d.ts', dts);
  assert.deepEqual(typecheck([dtsFile]), []);
});

test('vite build with dts: true writes components.d.ts beside the library output', async () => {
  const root = join(project, 'lib');
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/types.ts'), 'export interface Foo { a: string }\n');
  writeFileSync(join(root, 'src/corn-probe.css'), ':host { display: block; }\n');
  writeFileSync(
    join(root, 'src/corn-probe.tsx'),
    `import { Component, Prop, Event, EventEmitter, Method, h } from '@stencil/core';
import { Foo } from './types';
@Component({ tag: 'corn-probe', styleUrl: 'corn-probe.css', encapsulation: { type: 'shadow' } })
export class CornProbe {
  @Prop() topology: { nodes: { id: string }[] } = { nodes: [] };
  @Prop() src?: string;
  @Prop() foo?: Foo;
  @Event() cornSelect!: EventEmitter<{ id: string }>;
  @Method() async focusNode(id: string): Promise<void> {}
  render() { return <div />; }
}
`,
  );
  writeFileSync(join(root, 'src/index.ts'), `export { CornProbe } from './corn-probe';\n`);
  const run = (dts, dir) =>
    build({
      root,
      logLevel: 'silent',
      configFile: false,
      plugins: [stencilrs({ dts })],
      build: { outDir: dir, lib: { entry: 'src/index.ts', formats: ['es'], fileName: 'components' } },
    });
  await run(true, 'dist');
  assert.ok(existsSync(join(root, 'dist/components.mjs')) || existsSync(join(root, 'dist/components.js')));
  const text = readFileSync(join(root, 'dist/components.d.ts'), 'utf8');
  assert.match(text, /"corn-probe": HTMLCornProbeElement;/);
  assert.match(text, /export interface Foo \{ a: string \}/);
  assert.doesNotMatch(text, /src\/types/);
  assert.deepEqual(typecheck([join(root, 'dist/components.d.ts')]), []);

  await run({ fileName: 'types/corn.d.ts' }, 'dist2');
  const nested = readFileSync(join(root, 'dist2/types/corn.d.ts'), 'utf8');
  assert.match(nested, /export interface Foo \{ a: string \}/);

  await run(false, 'dist3');
  assert.ok(!existsSync(join(root, 'dist3/components.d.ts')), 'off by default');
});

// Stencil names every generated declaration from the tag (`dashToPascalCase`), not from the class.
const accordion = `import { Component, Prop, Event, EventEmitter, Method, h } from '@stencil/core';

/**
 * @virtualProp {"ios" | "md"} mode - The mode determines which platform styles to use.
 */
@Component({ tag: 'ion-accordion', encapsulation: { type: 'shadow' } })
export class Accordion {
  @Prop() value: string = \`ion-accordion-\${1}\`;
  @Prop() disabled = false;
  @Prop() required!: string;
  @Event() ionChange!: EventEmitter<{ value: string }>;
  @Method() async getAccordions(): Promise<HTMLIonAccordionElement[]> { return []; }
  @Method() async focus(): Promise<void> {}
  /** Opens it. */
  @Method()
  async open<T = any>(value?: T, flag = true): Promise<boolean> { return flag; }
  render() { return <slot />; }
}
`;

test('names come from the tag, not from the class (class Accordion, tag ion-accordion)', () => {
  const file = write('src/ion-accordion.tsx', accordion);
  const { code } = generateTypes([{ file, source: accordion }], { outFile: join(project, 'dist/parity.d.ts') });
  assert.match(code, /namespace Components \{[\s\S]*interface IonAccordion \{/);
  assert.match(code, /interface HTMLIonAccordionElement extends Omit<Components\.IonAccordion, "focus">, HTMLStencilElement/);
  assert.match(code, /var HTMLIonAccordionElement: \{\n\s+prototype: HTMLIonAccordionElement;/);
  assert.match(code, /interface HTMLIonAccordionElementEventMap \{\n\s+"ionChange": \{ value: string \};/);
  assert.match(code, /export interface IonAccordionCustomEvent<T> extends CustomEvent<T> \{\n\s+detail: T;\n\s+target: HTMLIonAccordionElement;/);
  assert.match(code, /"ion-accordion": HTMLIonAccordionElement;/);
  assert.match(code, /declare namespace LocalJSX \{[\s\S]*interface IonAccordion \{/);
  assert.match(code, /"onIonChange"\?: \(event: IonAccordionCustomEvent<\{ value: string \}>\) => void;/);
  assert.match(code, /"ion-accordion": Omit<IonAccordion, keyof IonAccordionAttributes>.*& OneOf<"required", IonAccordion\["required"\], IonAccordionAttributes\["required"\]>;/);
  // Nothing is named after the class.
  assert.doesNotMatch(code, /(?<![A-Za-z])Accordion(?![A-Za-z])/);
  assert.doesNotMatch(code, /HTMLAccordionElement/);
});

test('members are sorted by name, a virtual prop is a prop, a method named like an HTMLElement method replaces it', () => {
  const file = write('src/ion-accordion.tsx', accordion);
  const { code } = generateTypes([{ file, source: accordion }], { outFile: join(project, 'dist/parity.d.ts') });
  const components = /namespace Components \{([\s\S]*?)\n\}/.exec(code)[1];
  const names = [...components.matchAll(/^ {8}"(\w+)"/gm)].map((m) => m[1]);
  assert.deepEqual(names, [...names].sort());
  assert.deepEqual(names, ['disabled', 'focus', 'getAccordions', 'mode', 'open', 'required', 'value']);
  assert.match(components, /"mode"\?: "ios" \| "md";/);
  assert.match(code, /interface HTMLIonAccordionElement extends Omit<Components\.IonAccordion, "focus">, HTMLStencilElement \{\n\s+"focus": \(\) => Promise<void>;/);
  // Signatures the analyzer cannot compute are written from the declaration; generics are not types to import.
  assert.match(components, /"getAccordions": \(\) => Promise<HTMLIonAccordionElement\[\]>;/);
  assert.match(components, /"open": <T = any>\(value\?: T, flag\?: boolean\) => Promise<boolean>;/);
});

test('Stencil\'s names type-check in a consumer: HTMLIonAccordionElement, Components.IonAccordion, LocalJSX.IonAccordion', () => {
  const file = write('src/ion-accordion.tsx', accordion);
  const { code } = generateTypes([{ file, source: accordion }], { outFile: join(project, 'dist/components.d.ts') });
  const dtsFile = write('dist/components.d.ts', code);
  const consumer = write(
    'consumer/parity.ts',
    `import type { Components, IonAccordionCustomEvent, JSX } from '../dist/components';
const el: HTMLIonAccordionElement = document.createElement('ion-accordion');
const same: Components.IonAccordion = el;
void same;
const mode: 'ios' | 'md' | undefined = (null as unknown as JSX.IonAccordion).mode;
void mode;
const props: JSX.IonAccordion = { required: 'x', onIonChange: (e: IonAccordionCustomEvent<{ value: string }>) => void e.detail.value };
void props;
el.addEventListener('ionChange', (event) => { const v: string = event.detail.value; void v; });
const tagged: HTMLElementTagNameMap['ion-accordion'] = el;
void tagged;
const view: JSX.IntrinsicElements['ion-accordion'] = { required: 'x', mode: 'md', 'attr:disabled': false };
void view;
`,
  );
  assert.deepEqual(typecheck([dtsFile, consumer]), []);
});

// ---- #226: a published library has dist/ only, so the declarations must not import component sources.

const ownDeclaredA = `import { Component, Prop, Event, EventEmitter } from '@stencil/core';
import type { Config } from 'some-package';

/** What a selection carries. */
export interface CornSelectDetail { id: string | null; kind: 'node' | 'edge' | null; source: string }
export type Mode = 'a' | 'b';
interface Hidden { depth: Mode; self?: Hidden; config?: Config }
export enum Level { Low = 'low', High = 'high' }
// don't let an apostrophe in a comment confuse the scan
export interface Tree<T = string> { value: T; children: Tree<T>[] }
@Component({ tag: 'corn-map', encapsulation: { type: 'shadow' } })
export class CornMap {
  @Event() cornSelect!: EventEmitter<CornSelectDetail>;
  @Prop() mode: Mode = 'a';
  @Prop() inner?: Hidden;
  @Prop() level?: Level;
  @Prop() tree?: Tree;
}
`;
const ownDeclaredB = `import { Component, Event, EventEmitter } from '@stencil/core';
/** What a selection carries. */
export interface CornSelectDetail { id: string | null; kind: 'node' | 'edge' | null; source: string }
export interface Other { b: number }
@Component({ tag: 'corn-list', encapsulation: { type: 'shadow' } })
export class CornList {
  @Event() cornSelect!: EventEmitter<CornSelectDetail>;
  @Event() other!: EventEmitter<Other>;
}
`;
const ownDeclaredC = `import { Component, Event, EventEmitter } from '@stencil/core';
export interface Other { c: string }
@Component({ tag: 'corn-pick' })
export class CornPick {
  @Event() other!: EventEmitter<Other>;
}
`;
const ownModules = [
  { file: join(project, 'src/components/corn-map/corn-map.tsx'), source: ownDeclaredA },
  { file: join(project, 'src/components/corn-list/corn-list.tsx'), source: ownDeclaredB },
  { file: join(project, 'src/components/corn-pick/corn-pick.tsx'), source: ownDeclaredC },
];

test('#226: types declared in a component file are written into the declarations, not imported from it', () => {
  const { code, diagnostics } = generateTypes(ownModules, { outFile: join(project, 'dist/types/components.d.ts') });
  assert.doesNotMatch(code, /src\/components/);
  assert.deepEqual(diagnostics, []);
  assert.match(code, /\/\*\* What a selection carries\. \*\/\nexport interface CornSelectDetail \{ id: string \| null;/);
  assert.match(code, /export type Mode = 'a' \| 'b';/);
  assert.match(code, /export enum Level \{ Low = 'low', High = 'high' \}/);
  assert.match(code, /export interface Tree<T = string> \{ value: T; children: Tree<T>\[\] \}/);
  // A type that is not exported from the source is still written (and is not exported from here either).
  assert.match(code, /\ninterface Hidden \{ depth: Mode; self\?: Hidden; config\?: Config \}/);
  assert.match(code, /import type \{ Config \} from "some-package";/);
  // The same declaration in two components is written once; different ones with the same name are told apart.
  assert.equal(code.match(/interface CornSelectDetail /g).length, 1);
  assert.match(code, /interface Other \{ b: number \}/);
  assert.match(code, /interface Other1 \{ c: string \}/);
  assert.match(code, /"onOther"\?: \(event: CornListCustomEvent<Other>\) => void;/);
  assert.match(code, /"onOther"\?: \(event: CornPickCustomEvent<Other1>\) => void;/);
});

test('#226: the declarations compile with only dist/ installed (no component sources, no @stencil/core)', () => {
  const iso = mkdtempSync(join(tmpdir(), 'stencilrs-types-iso-'));
  try {
    const { code } = generateTypes(ownModules, { outFile: join(project, 'dist/types/components.d.ts'), standalone: true });
    mkdirSync(join(iso, 'dist/types'), { recursive: true });
    writeFileSync(join(iso, 'dist/types/components.d.ts'), code);
    writeFileSync(join(iso, 'stubs.d.ts'), `declare module 'some-package' { export interface Config { debug: boolean } }\n`);
    writeFileSync(join(iso, 'use.ts'), `import type { CornSelectDetail, Level, Mode } from './dist/types/components';
const el = document.querySelector('corn-map')!;
el.addEventListener('cornSelect', (e) => { const d: CornSelectDetail = e.detail; const k: 'node' | 'edge' | null = d.kind; void k; });
const m: Mode = el.mode;
const l: Level | undefined = el.level;
void m; void l;
const bad: number = el.tree!.children[0].value;
void bad;
`);
    const errors = typecheckIn(iso, [join(iso, 'stubs.d.ts'), join(iso, 'use.ts')]);
    assert.equal(errors.length, 1, errors.join('\n'));
    assert.match(errors[0], /use\.ts.*string.*number/);
  } finally {
    rmSync(iso, { recursive: true, force: true });
  }
});

// ---- #227: declarations for a consumer that does not use Stencil.

test('#227: standalone declarations need nothing from @stencil/core', () => {
  const std = generateTypes([{ file: cornProbeFile, source: cornProbe.replace(/  @Prop\(\) (secret|unknown).*\n/g, '') }], { outFile, standalone: true }).code;
  assert.doesNotMatch(std, /@stencil\/core/);
  assert.doesNotMatch(std, /HTMLStencilElement|JSXBase/);
  assert.match(std, /interface HTMLCornProbeElement extends Components\.CornProbe, HTMLElement \{/);
  assert.match(std, /export \{ LocalJSX as JSX, LocalJSX \};/);
  assert.match(std, /addEventListener<K extends keyof HTMLCornProbeElementEventMap>/);
  // The default output is unchanged.
  assert.match(dts, /import \{ HTMLStencilElement, JSXBase \} from "@stencil\/core\/runtime";/);
  assert.match(dts, /declare module "@stencil\/core"/);
});

test('#227: a plain TS consumer compiles with the standalone declarations, and lib.dom stays sound', () => {
  const iso = mkdtempSync(join(tmpdir(), 'stencilrs-types-iso-'));
  try {
    const good = cornProbe.replace(/  @Prop\(\) (secret|unknown|local).*\n/g, '').replace(/import \{ Foo, Bar as Baz \} from '\.\/types';\n/, 'type Foo = { a: string }; type Baz = number;\n');
    const { code } = generateTypes([{ file: cornProbeFile, source: good }], { outFile: join(project, 'dist/components.d.ts'), standalone: true });
    writeFileSync(join(iso, 'components.d.ts'), code);
    writeFileSync(join(iso, 'stubs.d.ts'), `declare module 'some-package' { export interface Config { debug: boolean } }\n`);
    writeFileSync(join(iso, 'use.ts'), `import type { CornProbeCustomEvent, LocalJSX } from './components';
const el = document.querySelector('corn-probe')!;
const made: HTMLCornProbeElement = document.createElement('corn-probe');
const div: HTMLDivElement = document.createElement('div');
el.addEventListener('cornSelect', (e) => { const id: string = e.detail.id; void id; });
el.addEventListener('click', (e) => { void e.clientX; });
const p: LocalJSX.CornProbe = { topology: { nodes: [] }, required: { a: 'x' }, onCornSelect: (e: CornProbeCustomEvent<{ id: string }>) => void e.detail.id };
void made; void div; void p;
`);
    assert.deepEqual(typecheckIn(iso, [join(iso, 'components.d.ts'), join(iso, 'stubs.d.ts'), join(iso, 'use.ts')]), []);
    // The default output does not compile there: that is what the option is for.
    writeFileSync(join(iso, 'components.d.ts'), generateTypes([{ file: cornProbeFile, source: good }], { outFile: join(project, 'dist/components.d.ts') }).code);
    assert.ok(typecheckIn(iso, [join(iso, 'components.d.ts'), join(iso, 'stubs.d.ts'), join(iso, 'use.ts')]).some((e) => /@stencil\/core/.test(e)));
  } finally {
    rmSync(iso, { recursive: true, force: true });
  }
});

test('#227: dts: { standalone: true } reaches the file the plugin writes', async () => {
  const root = join(project, 'lib-std');
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(
    join(root, 'src/corn-std.tsx'),
    `import { Component, Event, EventEmitter, h } from '@stencil/core';
export interface Detail { id: string }
@Component({ tag: 'corn-std', encapsulation: { type: 'shadow' } })
export class CornStd { @Event() picked!: EventEmitter<Detail>; render() { return <div />; } }
`,
  );
  writeFileSync(join(root, 'src/index.ts'), `export { CornStd } from './corn-std';\n`);
  await build({
    root,
    logLevel: 'silent',
    configFile: false,
    plugins: [stencilrs({ dts: { standalone: true, fileName: 'types/components.d.ts' } })],
    build: { outDir: 'dist', lib: { entry: 'src/index.ts', formats: ['es'], fileName: 'components' } },
  });
  const text = readFileSync(join(root, 'dist/types/components.d.ts'), 'utf8');
  assert.doesNotMatch(text, /@stencil\/core/);
  assert.doesNotMatch(text, /src\/corn-std/);
  assert.match(text, /export interface Detail \{ id: string \}/);
  assert.match(text, /extends Components\.CornStd, HTMLElement/);
});

// ---- #228: a method signature in an object literal type is a member, not a type reference.

test('#228: a prop typed as an object literal with a method signature keeps its type', () => {
  const source = `import { Component, Prop } from '@stencil/core';
@Component({ tag: 'corn-review', encapsulation: { type: 'shadow' } })
export class CornReview {
  @Prop() checker?: { check(items: unknown[], options?: { signal?: AbortSignal }): unknown; apps?: unknown; max?: number } | null;
  @Prop() generic?: { map<T extends object>(x: T): T; get?(): void; readonly [key: string]: unknown };
  @Prop() mapped?: { [K in 'a' | 'b']: K };
  @Prop() fn?: <T>(x: T) => T;
}
`;
  const { code, diagnostics } = generateTypes([{ file: join(project, 'src/corn-review.tsx'), source }], { outFile });
  assert.deepEqual(diagnostics, []);
  assert.match(code, /"checker"\?: \{ check\(items: unknown\[\], options\?: \{ signal\?: AbortSignal \}\): unknown; apps\?: unknown; max\?: number \} \| null;/);
  assert.match(code, /"generic"\?: \{ map<T extends object>\(x: T\): T;/);
  assert.doesNotMatch(code, /unresolved/);
  // A genuinely unknown type is still reported.
  const bad = source.replace('max?: number', 'max?: Nope');
  const again = generateTypes([{ file: join(project, 'src/corn-review.tsx'), source: bad }], { outFile });
  assert.ok(again.diagnostics.some((d) => /Nope/.test(d.message)));
});
