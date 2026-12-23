import base from './vite.config.ts';
const m = (n: string) => (globalThis as any).__mark?.(n);
m('config-evaluated');
const marks = { name: 'marks', enforce: 'pre' as const, configResolved() { m('configResolved'); }, buildStart() { m('buildStart'); }, buildEnd() { m('buildEnd'); }, renderStart() { m('renderStart'); }, generateBundle() { m('generateBundle'); }, writeBundle() { m('writeBundle'); }, closeBundle() { m('closeBundle'); } };
export default { ...base, plugins: [marks, ...(base as any).plugins] };
