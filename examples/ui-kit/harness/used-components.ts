/**
 * Test only: each component and spec of the ui-kit also imports the components whose tags it mentions, so a spec that imports (or writes the html of) a
 * parent gets its children registered as real elements, as in an app using the library, and no component it does not use. Vitest then
 * knows which specs an edit to a component reaches. (Importing every component from a setup file did the same for the DOM, but made
 * each edit re-run all 107 files.)
 */
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Plugin } from 'vite';

export function usedComponents(root: string): Plugin {
  const tags = new Map<string, string>();
  const scan = () => {
    tags.clear();
    for (const file of globSync('src/**/*.tsx', { cwd: root })) {
      if (/\.(spec|stories)\.tsx$/.test(file)) continue;
      const path = join(root, file).replaceAll('\\', '/');
      const tag = /@Component\(\s*\{[^}]*?\btag:\s*['"]([\w-]+)['"]/.exec(readFileSync(path, 'utf8'))?.[1];
      if (tag) tags.set(tag, path);
    }
  };
  return {
    name: 'ui-kit-used-components',
    enforce: 'pre',
    buildStart: scan,
    // Vitest's module cache keys on a module's own source: the imports added here follow the tag map as well.
    configureVitest({ defineCacheKeyGenerator }: any) {
      defineCacheKeyGenerator(() => JSON.stringify([...tags]));
    },
    transform(code, id) {
      const file = id.split('?')[0];
      // Components and specs only: a helper that imported components would close a cycle with a component that imports it (and hang a `vi.mock` of it).
      if (!file.startsWith(join(root, 'src/').replaceAll('\\', '/')) || !/\.tsx$|\.spec\.ts$/.test(file)) return null;
      const used = new Set<string>();
      for (const [tag] of code.matchAll(/\bpop-[\w-]+/g)) {
        const from = tags.get(tag);
        if (from && from !== file) used.add(from);
      }
      return used.size ? { code: `${code}\n${[...used].map((f) => `import ${JSON.stringify(f)};`).join('\n')}`, map: null } : null;
    },
  };
}
