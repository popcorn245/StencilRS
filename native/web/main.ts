// The WebView side of the native spike: mounts a demo component and, with `?bench=true`, runs
// the same steps as the native activity (native/android/.../Bench.kt), timed to the next frame.
import '../demo/row-list.tsx';
import '../demo/my-counter.tsx';

declare const StencilBench: { ready(): void; report(line: string): void } | undefined;

const STEPS: [string, string][] = [
  ['select a row', 'selected = 5'],
  ['swap rows', 'swap()'],
  ['update every 10th', 'updateTenth()'],
  ['remove every 10th', 'removeTenth()'],
  ['replace 1,000 rows', 'replace()'],
  ['append 1,000 rows', 'append()'],
];

const params = new URLSearchParams(location.search);
const tag = params.get('tag') || 'row-list';
const report = (s: string) => (typeof StencilBench !== 'undefined' ? StencilBench.report(s) : console.log(s));
/** Resolves after the next frame has been rendered (rAF, then a task after it). */
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r)));

const t0 = performance.now();
const el = document.createElement(tag) as any;
document.body.appendChild(el);
await customElements.whenDefined(tag);
await el.componentOnReady?.();
await nextFrame();
report(`first frame since navigation start=${performance.now().toFixed(2)}ms mount=${(performance.now() - t0).toFixed(2)}ms`);
if (typeof StencilBench !== 'undefined') StencilBench.ready();

if (params.get('bench') === 'true') {
  await new Promise((r) => setTimeout(r, 1000));
  for (const [name, js] of STEPS) {
    const s = performance.now();
    new Function('el', `el.${js}`)(el);
    await nextFrame();
    report(`step "${name}" total_to_frame=${(performance.now() - s).toFixed(2)}ms`);
    await new Promise((r) => setTimeout(r, 500));
  }
  report('bench done');
}
