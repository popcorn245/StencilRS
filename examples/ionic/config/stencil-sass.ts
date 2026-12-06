// The Sass plugin of the harness's Stencil v5 builds (`npm run build:stencil`, `npm run build:ssr`): a drop-in for
// `@stencil/sass` 3.3.3 that keeps ONE sass-embedded compiler process for the whole build.
//
// Why: @stencil/sass calls sass-embedded's legacy `render()` once per stylesheet, and every legacy call starts its own
// Dart compiler process; its `importer` callback (there for `~pkg/...` URLs) also makes each @import a JS round trip
// (an Ionic sheet makes about 17). Here Sass resolves relative and load-path imports itself, and only `~` URLs go
// through JS. Output is byte-identical to @stencil/sass for Ionic (docs/spike-sass.md, round 2). About 7 s off the
// 21 s `build:stencil` and 3 s off the 14 s `build:ssr` on a 4-vCPU box.
//
// The options are @stencil/sass's `includePaths` and `injectGlobalPaths`, and any option of Sass' modern API
// (silenceDeprecations, style, ...). `IONIC_STENCIL_SASS=stock` (scripts/migrate.mjs) uses @stencil/sass instead;
// `npm run bench` always does, so its Stencil rows measure the stock toolchain.
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { availableParallelism } from 'node:os';
import { initAsyncCompiler, type AsyncCompiler, type FileImporter, type StringOptions } from 'sass-embedded';

export type SharedCompilerSassOptions = Omit<StringOptions<'async'>, 'url' | 'syntax' | 'importer'> & {
  includePaths?: string[];
  injectGlobalPaths?: string[];
};

export function sharedCompilerSass(opts: SharedCompilerSassOptions = {}) {
  const { includePaths = [], injectGlobalPaths = [], loadPaths = [], importers = [], ...modern } = opts;
  let compiler: Promise<AsyncCompiler> | null = null;
  // At most one compilation per core in flight: more only slows each one down (docs/spike-sass.md, round 2).
  const limit = Math.max(1, availableParallelism());
  let running = 0;
  const waiting: Array<() => void> = [];
  const slot = () => (running < limit ? (running++, Promise.resolve()) : new Promise<void>((r) => waiting.push(r)));
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else running--;
  };
  // A running compiler process keeps Node alive: stop it once nothing has compiled for a moment (a watch rebuild starts a new one).
  let idle: ReturnType<typeof setTimeout> | undefined;
  const armIdle = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (running > 0 || !compiler) return;
      const c = compiler;
      compiler = null;
      c.then((x) => x.dispose()).catch(() => {});
    }, 250);
    idle.unref?.();
  };

  return {
    name: 'sass',
    pluginType: 'css',
    async transform(sourceText: string, fileName: string, context: any) {
      if (!/\.s[ac]ss$/i.test(fileName) || typeof sourceText !== 'string') return null;
      const id = fileName.replace(/\.[^.]+$/, '.css');
      if (sourceText.trim() === '') return { id, code: '', dependencies: [] };
      const indented = /\.sass$/i.test(fileName);
      const rootDir: string = context.config.rootDir;
      const abs = (p: string) => (isAbsolute(p) ? p : resolve(rootDir, p));
      // As @stencil/sass: the stylesheet's own folder is a load path, and each injected global is `@use`d `as *`.
      const paths = [...includePaths, ...loadPaths, dirname(fileName)].map(abs);
      const inject = injectGlobalPaths.map((p) => `@use "${(isAbsolute(p) ? p : join(rootDir, p)).replaceAll('\\', '/')}" as *${indented ? '\n' : ';'}`).join('');
      // `~pkg/x`, the webpack convention @stencil/sass supports, through Stencil's module resolution.
      const tilde: FileImporter<'async'> = {
        async findFileUrl(url) {
          if (!url.startsWith('~') || typeof context.sys?.resolveModuleId !== 'function') return null;
          const m = url.slice(1).match(/^((?:@[^/]+\/)?[^/]+)(?:\/(.*))?$/);
          if (!m) return null;
          const r = await context.sys.resolveModuleId({ moduleId: m[1], containingFile: fileName });
          return r?.pkgDirPath ? pathToFileURL(join(r.pkgDirPath, m[2] ?? '')) : null;
        },
      };
      await slot();
      try {
        compiler ??= initAsyncCompiler();
        const result = await (await compiler).compileStringAsync(inject + sourceText, {
          ...modern,
          syntax: indented ? 'indented' : 'scss',
          url: pathToFileURL(fileName),
          loadPaths: paths,
          importers: [...importers, tilde],
        });
        // Other CSS plugins (Stencil's autoprefixer) read the result from Stencil's in-memory fs, as with @stencil/sass.
        await context.fs.writeFile(id, result.css, { inMemoryOnly: true });
        const self = context.sys.normalizePath(fileName);
        const dependencies = result.loadedUrls
          .filter((u) => u.protocol === 'file:')
          .map((u) => context.sys.normalizePath(fileURLToPath(u)))
          .filter((p: string) => p !== self);
        return { id, code: result.css, dependencies };
      } catch (err: any) {
        context.diagnostics.push({ level: 'error', type: 'css', language: 'scss', header: 'sass error', relFilePath: null, absFilePath: fileName, messageText: err?.message ?? String(err), lines: [] });
        return { id, code: `/**  sass error${err?.message ? ': ' + err.message : ''}  **/`, dependencies: [] };
      } finally {
        release();
        armIdle();
      }
    },
  };
}
