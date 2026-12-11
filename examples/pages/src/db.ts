// Server-only data. A page's `load` runs at build time (static data); `<Dynamic load>` runs per request.
export interface Product { id: string; name: string; price: number; blurb: string; tags: string[]; reviews: { who: string; stars: number; text: string }[] }

const REVIEWS = Array.from({ length: 12 }, (_, i) => ({
  who: `Reviewer ${i + 1}`,
  stars: 3 + (i % 3),
  text: `Review ${i + 1}: sturdy, well made, arrived on time and does what it says. Would buy again, and has held up after a few months of daily use.`,
}));

export const PRODUCTS: Record<string, Product> = {
  '1': { id: '1', name: 'Trail Lantern', price: 39, blurb: 'A rechargeable lantern for camping and power cuts.', tags: ['camping', 'lighting', 'usb-c'], reviews: REVIEWS },
  '2': { id: '2', name: 'Field Notebook', price: 12, blurb: 'Waterproof paper, 96 pages.', tags: ['paper', 'outdoor'], reviews: REVIEWS },
  '3': { id: '3', name: 'Pocket Stove', price: 24, blurb: 'Folds flat, boils a litre in four minutes.', tags: ['camping', 'cooking'], reviews: REVIEWS },
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Stock per warehouse region: the per-request part (a cookie picks the region). */
export async function stockFor(id: string, region: string, delay = 20): Promise<{ level: 'in-stock' | 'low' | 'out'; units: number; region: string }> {
  if (delay) await sleep(delay);
  const units = (Number(id) * 7 + region.length * 13) % 40;
  return { level: units === 0 ? 'out' : units < 10 ? 'low' : 'in-stock', units, region };
}

/** Delivery estimate for a region (the slow, optional part of the page: streamed out of order). */
export async function deliveryDays(region: string, delay = 60): Promise<number> {
  if (delay) await sleep(delay);
  return 2 + (region.length % 4);
}
