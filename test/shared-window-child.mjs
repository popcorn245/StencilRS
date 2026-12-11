// Child of test/runtime-server-shared.test.js: a 'dom' and a 'string' renderer of the same components in one process,
// created in the order given, each rendering a page that makes the string renderer fall back. Prints both outputs as JSON.
//   node test/shared-window-child.mjs <dom-first|string-first>
import { createRenderer } from '../runtime-server.js';
import { RUNTIME_URL, STRING_URL, writeBundle } from './string-fixtures.mjs';

const dom = writeBundle(RUNTIME_URL);
const str = writeBundle(STRING_URL);
const makeDom = () => createRenderer(() => dom.load(), { renderer: 'dom', lazyDefine: null });
const makeStr = () => createRenderer(({ renderer }) => (renderer === 'string' ? str : dom).load(), { renderer: 'string', lazyDefine: null });
let d, s;
if (process.argv[2] === 'dom-first') [d, s] = [await makeDom(), await makeStr()];
else [s, d] = [await makeStr(), await makeDom()];
const page = '<x-async></x-async>'; // falls back on the string path
const out = { str: await s(page), fallbacks: s.fallbacks, strAgain: await s(page), dom: await d(page), domAgain: await d(page) };
process.stdout.write(JSON.stringify(out), () => process.exit(0));
