// Golden output: compile every fixture with real Stencil v5 and write snapshots/.
//
//   node snapshot.mjs [suite] [--mode customelement|module|lazy|ssr]
//
// For each fixture `fixtures/<suite>/<path>.tsx`:
//   snapshots/<suite>/<path>.js    the code transpileSync emits
//   snapshots/<suite>/<path>.json  component metadata, diagnostics and imports
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { createCompiler, loadConfig, versions } from '@stencil/core/compiler';

import { listFixtures, modeArg, root, plain, portable, snapshotsDirFor, transpileOptions } from './lib.mjs';
import { stencilTranspile } from './stencil.mjs';

/** An error Stencil threw carries its stack, with this machine's paths: keep the message. */
const withoutStack = (text) => text.split('\n    at ')[0];

/**
 * `validateSsrReservedAttributes` is a build step of the `ssr` output target, so `transpileSync` never
 * reports it. The `ssr-reserved/` fixtures are built as a one-component project with an `ssr`
 * output target (the `ssr` mode only; the other modes are builds without one, which report nothing).
 */
const reservedAttributes = async (file) => {
  const dir = mkdtempSync(join(tmpdir(), 'stencilrs-parity-ssr-'));
  const cwd = process.cwd();
  try {
    mkdirSync(join(dir, 'src'));
    cpSync(file, join(dir, 'src', 'component.tsx'));
    symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'junction');
    process.chdir(dir);
    const loaded = await loadConfig({ config: { rootDir: dir, namespace: 'parity', outputTargets: [{ type: 'ssr' }], logLevel: 'error' }, initTsConfig: true });
    const compiler = await createCompiler(loaded.config);
    const built = await compiler.build();
    await compiler.destroy();
    const others = built.diagnostics.filter((d) => d.header !== 'Reserved Attribute Name');
    if (others.length) throw new Error(`${file}: ${others.map((d) => d.messageText).join('\n')}`);
    return built.diagnostics.map((d) => ({ level: d.level, messageText: d.messageText }));
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
};

const mode = modeArg(process.argv);
const snapshotsDir = snapshotsDirFor(mode);
const suite = process.argv.slice(2).find((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--mode');
const fixtures = listFixtures(suite);
if (suite) rmSync(join(snapshotsDir, suite), { recursive: true, force: true });
else rmSync(snapshotsDir, { recursive: true, force: true });

let errors = 0;
for (const { id, file } of fixtures) {
  const code = readFileSync(file, 'utf8');
  const result = stencilTranspile(code, transpileOptions(code, id, mode));
  if (mode === 'ssr' && id.startsWith('ssr-reserved/')) result.diagnostics.push(...(await reservedAttributes(file)));
  const base = join(snapshotsDir, id.replace(/\.tsx?$/, ''));
  mkdirSync(dirname(base), { recursive: true });
  writeFileSync(`${base}.js`, portable(result.code));
  writeFileSync(
    `${base}.json`,
    portable(
      JSON.stringify(
        {
          data: plain(result.data ?? []),
          diagnostics: result.diagnostics.map((d) => ({ level: d.level, messageText: withoutStack(d.messageText) })),
          imports: result.imports ?? [],
        },
        null,
        2,
      ),
    ) + '\n',
  );
  if (result.diagnostics.some((d) => d.level === 'error')) errors++;
}

writeFileSync(
  join(snapshotsDir, 'manifest.json'),
  JSON.stringify(
    {
      stencil: versions.stencil,
      typescript: versions.typescript,
      options: transpileOptions('', '<file>', mode),
      fixtures: listFixtures().length,
    },
    null,
    2,
  ) + '\n',
);
console.log(`stencil ${versions.stencil} (typescript ${versions.typescript}): ${fixtures.length} fixtures, ${errors} with errors`);
