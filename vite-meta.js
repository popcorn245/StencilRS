// The few helpers the Vite plugin's fold scan needs from the docs generators, in a file of their own so that a build that does not
// write `docs` or `types` loads 46 KB less (vite-docs.js re-exports all of these).
/** Stencil's `normalizePath`: forward slashes, `.` and `..` folded, a leading `./` kept on a relative path. */
export const normalizePath = (path, relativize = true) => {
  path = path.trim().replace(/\\/g, '/');
  const root = /^(?:\/\/[^/]+\/|\/|[A-Za-z]:\/?)?/.exec(path)[0];
  const out = [];
  for (const part of path.slice(root.length).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length && out[out.length - 1] !== '..') {
        out.pop();
        continue;
      }
      if (root) continue;
    }
    out.push(part);
  }
  const normalized = root + out.join('/');
  if (normalized === '') return '.';
  if (root === '' && out[0] && path.includes('/') && !out[0].startsWith('.') && !out[0].startsWith('@') && relativize) return `./${normalized}`;
  return normalized;
};

const COMPONENT_DECORATOR_RE = /(@Component|@Prop|@State|@Event|@Method|@Watch|@Listen)\s*[(\s]/;
export const hasComponentDecorator = (code) => COMPONENT_DECORATOR_RE.test(code);

/** The object literal `static get COMPILER_META()` returns (JSON strings, `undefined`, `null`, `true`, `false`, nesting). */
export const compilerMetaOf = (code) => {
  const at = code.indexOf('static get COMPILER_META()');
  if (at < 0) return null;
  const start = code.indexOf('return {', at) + 7;
  let depth = 0;
  let i = start;
  do {
    const ch = code[i++];
    if (ch === '"') {
      while (code[i] !== '"') i += code[i] === '\\' ? 2 : 1;
      i++;
    } else if (ch === '{') depth++;
    else if (ch === '}') depth--;
  } while (depth > 0);
  return new Function(`return ${code.slice(start, i)}`)();
};

/** The same metadata from Stencil's own compiler (`transpileSync`, as @stencil/unplugin reads it): loads TypeScript. */
export async function stencilMeta(file, source) {
  const { transpileSync } = await import('@stencil/core/compiler');
  file = normalizePath(file, false);
  const result = transpileSync(source, { file, componentExport: 'customelement' });
  return (result.data ?? []).filter((c) => c.tagName).map((c) => ({ ...c, sourceFilePath: c.sourceFilePath ?? file }));
}
