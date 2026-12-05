// The Playwright browser the browser tests run in: PW_BROWSER=chromium (default) | firefox | webkit.
// Launch options are the same for every engine (Chromium's included, so it behaves as it always did).
import { createRequire } from 'node:module';

let playwright;
try {
  playwright = createRequire(import.meta.url)('playwright');
} catch {
  // no browser here
}

export const engine = process.env.PW_BROWSER || 'chromium';
if (!['chromium', 'firefox', 'webkit'].includes(engine)) throw new Error(`PW_BROWSER must be chromium, firefox or webkit, got ${engine}`);

/** The Playwright browser type of the chosen engine, or undefined when playwright is not installed. */
export const browserType = playwright?.[engine];
/** Only for the tests that were written for Chromium and are not engine-parameterized: undefined under another engine. */
export const chromium = engine === 'chromium' ? browserType : undefined;
export const skipReason = browserType ? false : 'playwright not installed';
