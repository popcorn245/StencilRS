// Server-renders the Solid page into ../../dist-load-solid/index.html.
import { readFileSync, writeFileSync } from 'node:fs';
const { render } = await import(new URL('../../dist-load-solid-server/entry-server.js', import.meta.url));
const { head, body } = render();
const file = new URL('../../dist-load-solid/index.html', import.meta.url);
const html = readFileSync(file, 'utf8').replace('<!--head-->', head).replace('<!--app-->', body);
writeFileSync(file, html);
console.log(`Solid page: ${html.length} B`);
