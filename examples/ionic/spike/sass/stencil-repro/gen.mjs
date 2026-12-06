// Writes N components (default 20), each with an ios and an md stylesheet that @import a small shared theme.
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
const n = Number(process.env.N ?? 20);
rmSync('src/components', { recursive: true, force: true });
mkdirSync('src/theme', { recursive: true });
writeFileSync('src/theme/_globals.scss', `$brand: #3880ff !default;\n$pad: 8px !default;\n@mixin pad($v) { padding: $v; }\n@function tint($c) { @return mix(white, $c, 10%); }\n`);
for (let i = 0; i < n; i++) {
  const dir = `src/components/x-c${i}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/x-c${i}.tsx`, `import { Component, h } from '@stencil/core';\n\n@Component({ tag: 'x-c${i}', styleUrls: { ios: 'x-c${i}.ios.scss', md: 'x-c${i}.md.scss' }, encapsulation: { type: 'shadow' } })\nexport class XC${i} {\n  render() {\n    return <slot />;\n  }\n}\n`);
  for (const mode of ['ios', 'md'])
    writeFileSync(`${dir}/x-c${i}.${mode}.scss`, `@use "../../theme/globals" as *;\n\n:host {\n  display: block;\n  color: tint($brand);\n  @include pad($pad * ${mode === 'ios' ? 1 : 2});\n}\n`);
}
console.log(`generated ${n} components, ${2 * n} stylesheets`);
