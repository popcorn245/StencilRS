import base from './vite.config.ts';
import { join } from 'node:path';
const b = base as any;
export default { ...b, experimental: { ...b.experimental, bundledDev: true }, build: { ...b.build, rollupOptions: { ...b.build?.rollupOptions, input: join(import.meta.dirname, 'migrated/_gap.html') } } };
