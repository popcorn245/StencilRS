// The ui-kit specs in headless Chrome (the Chrome installed on this machine), instead of jsdom.
import { playwright } from '@vitest/browser-playwright';
import { defineConfig, mergeConfig } from 'vitest/config';

import base, { include } from './vitest.config';

// Every spec file in a page of its own: the shared / isolated projects of vitest.config.ts are for the jsdom workers.
const { projects: _, ...test } = base.test!;

export default mergeConfig(
  { ...base, test: { ...test, include } },
  defineConfig({
    test: {
      browser: {
        enabled: true,
        headless: true,
        provider: playwright({ launchOptions: { channel: 'chrome' } }),
        instances: [{ browser: 'chromium' }],
      },
    },
  }),
);
