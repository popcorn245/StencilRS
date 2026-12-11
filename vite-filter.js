// `include` / `exclude` of the Vite plugin: a filter that does not need the project scan (vite-project.js), so a build with neither
// option never loads the scan and the docs generators.
import { createRequire } from 'node:module';
import { join, posix } from 'node:path';

// ---- include / exclude (@rollup/pluginutils' `createFilter`, as @stencil/unplugin's `transformInclude` uses it) ----

/** A glob as picomatch reads it (`*`, `**`, `?`, `[a-z]`, `{a,b}`), as a regular expression over a `/` path. */
function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      let depth = 1;
      let j = i + 1;
      for (; j < glob.length && depth; j++) depth += glob[j] === '{' ? 1 : glob[j] === '}' ? -1 : 0;
      const inner = glob.slice(i + 1, j - 1);
      const parts = [];
      let start = 0;
      let d = 0;
      for (let k = 0; k <= inner.length; k++) {
        if (inner[k] === '{') d++;
        else if (inner[k] === '}') d--;
        else if ((inner[k] === ',' && d === 0) || k === inner.length) {
          parts.push(inner.slice(start, k));
          start = k + 1;
        }
      }
      re += `(?:${parts.map((p) => globToRegExp(p).source.slice(1, -1)).join('|')})`;
      i = j - 1;
    } else if (c === '[') {
      const end = glob.indexOf(']', i + 1);
      if (end < 0) re += '\\[';
      else {
        re += `[${glob[i + 1] === '!' ? '^' : ''}${glob.slice(glob[i + 1] === '!' ? i + 2 : i + 1, end)}]`;
        i = end;
      }
    } else re += c.replace(/[.+^$()|\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/**
 * `createFilter` of @rollup/pluginutils itself, which @stencil/unplugin filters with: found from where unplugin is
 * (it depends on it; resolving does not load unplugin), then from the working directory. Null when it is not installed.
 */
let pluginutilsCreateFilter;
function findCreateFilter() {
  if (pluginutilsCreateFilter !== undefined) return pluginutilsCreateFilter;
  pluginutilsCreateFilter = null;
  for (const base of [() => import.meta.resolve('@stencil/unplugin'), () => join(process.cwd(), 'noop.js'), () => import.meta.url]) {
    try {
      const { createFilter } = createRequire(base())('@rollup/pluginutils');
      if (typeof createFilter === 'function') {
        pluginutilsCreateFilter = createFilter;
        break;
      }
    } catch {}
  }
  return pluginutilsCreateFilter;
}

/**
 * `createFilter(include, exclude)`: a path passes when it matches `include` (all, if empty) and not `exclude`. This is
 * @rollup/pluginutils' own filter when it can be found, so every glob reads as it does for @stencil/unplugin; the
 * matcher written here (`globFileFilter`) covers `*`, `**`, `?`, `[a-z]` and `{a,b}` for an install without it.
 */
export function createFileFilter(include, exclude, base = process.cwd()) {
  const createFilter = findCreateFilter();
  if (!createFilter) return globFileFilter(include, exclude, base);
  const filter = createFilter(include, exclude, { resolve: base });
  return (id) => filter(id);
}

export function globFileFilter(include, exclude, base = process.cwd()) {
  const toList = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
  const toMatcher = (pattern) => {
    if (pattern instanceof RegExp) {
      return (id) => {
        pattern.lastIndex = 0;
        return pattern.test(id);
      };
    }
    const normalized = String(pattern).replaceAll('\\', '/');
    const absolute = /^(?:\*\*|[A-Za-z]:\/|\/)/.test(normalized) ? normalized : posix.join(base.replaceAll('\\', '/'), normalized);
    const re = globToRegExp(absolute.replace(/^\.\//, ''));
    return (id) => re.test(id);
  };
  const includes = toList(include).map(toMatcher);
  const excludes = toList(exclude).map(toMatcher);
  return (id) => {
    if (typeof id !== 'string' || /\0/.test(id)) return false;
    const path = id.replaceAll('\\', '/');
    for (const m of excludes) if (m(path)) return false;
    for (const m of includes) if (m(path)) return true;
    return !includes.length;
  };
}
