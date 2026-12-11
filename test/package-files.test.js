// Every module the published package loads must be in package.json `files`, or npm leaves it
// out of the tarball and the import fails only for users (0.12.0 shipped vite.js importing a
// pages-dev.js that was not packed).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8'));
const files = new Set(pkg.files);

/** Relative specifiers of static imports, re-exports and literal dynamic imports. */
function relativeImports(source) {
  // Comments quote example imports (`import './button'`) that are not the module's own.
  source = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const found = new Set();
  const patterns = [/\bfrom\s*['"](\.\.?\/[^'"]+)['"]/g, /\bimport\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g, /\bimport\s*['"](\.\.?\/[^'"]+)['"]/g];
  for (const re of patterns) for (const m of source.matchAll(re)) found.add(m[1]);
  return [...found];
}

test('every relative import of a shipped module is shipped too', () => {
  const missing = [];
  for (const file of files) {
    if (!file.endsWith('.js')) continue;
    assert.ok(existsSync(`${root}${file}`), `${file} is in files but does not exist`);
    for (const spec of relativeImports(readFileSync(`${root}${file}`, 'utf8'))) {
      const target = new URL(spec, `file:///${file}`).pathname.slice(1);
      if (!files.has(target)) missing.push(`${file} imports ${spec}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('every export target is shipped', () => {
  const targets = [];
  const walk = (value) => {
    if (typeof value === 'string') targets.push(value.replace(/^\.\//, ''));
    else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  walk(pkg.exports);
  assert.deepEqual(targets.filter((t) => !files.has(t)), []);
});
