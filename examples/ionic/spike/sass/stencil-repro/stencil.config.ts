import type { Config } from '@stencil/core';
import { sass } from '@stencil/sass';
import { sharedCompilerSass } from './shared-sass';

// Records every CSS transform Stencil asks for, by file and source (it returns null, so the Sass plugin after it runs as usual).
const countCalls = {
  name: 'count-calls',
  pluginType: 'css',
  transform(source: string, fileName: string) {
    if (!/\.scss$/.test(fileName)) return null;
    const g = globalThis as any;
    g.__transformCalls ??= new Map();
    const key = fileName;
    g.__transformCalls.set(key, (g.__transformCalls.get(key) ?? 0) + 1);
    (g.__sources ??= new Map()).set(key, new Set([...(g.__sources.get(key) ?? []), source]));
    return null;
  },
};

export const config: Config = {
  namespace: 'repro',
  enableCache: false,
  plugins: [countCalls, process.env.SHARED === '1' ? sharedCompilerSass() : sass()],
  outputTargets: [{ type: 'loader-bundle', dir: 'dist' }, { type: 'standalone', dir: 'components' }, { type: 'docs-json', file: 'docs.json' }],
};
