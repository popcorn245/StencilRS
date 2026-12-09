// `intlCache` (vite-intl.js): `new Intl.X(locales, options)` in project modules becomes `intl.X(locales, options)`. Building a formatter
// looks up locale data and generates its patterns, which costs far more than formatting with one, and code like Ionic's datetime
// builds one per calendar cell. Formatters are shared when the arguments can be compared exactly; anything else is built fresh.

const MAX_PER_CONSTRUCTOR = 256; // a page with many distinct option sets must not grow the cache forever

const caches = new Map(); // constructor name -> Map(key -> formatter), oldest first

/** A cache key when `locales` and `options` are plain data, else null (the call is not cached). */
function keyOf(locales, options) {
  if (locales !== undefined && typeof locales !== 'string' && !(Array.isArray(locales) && locales.every((l) => typeof l === 'string'))) return null;
  if (options === undefined) return JSON.stringify(locales ?? null);
  if (options === null || typeof options !== 'object') return null;
  const proto = Object.getPrototypeOf(options);
  if (proto !== Object.prototype && proto !== null) return null;
  for (const k of Object.keys(options)) {
    const v = options[k];
    const t = typeof v;
    // JSON cannot tell NaN from Infinity, and a getter may answer differently the next time.
    if (!(t === 'string' || t === 'boolean' || v === undefined || (t === 'number' && Number.isFinite(v))) || Object.getOwnPropertyDescriptor(options, k).get) return null;
  }
  // Own property order as written: equal option sets in another order are only a second entry.
  return JSON.stringify([locales ?? null, options]);
}

function make(name) {
  return (locales, options) => {
    const key = keyOf(locales, options);
    if (key === null) return new Intl[name](locales, options);
    let cache = caches.get(name);
    if (!cache) caches.set(name, (cache = new Map()));
    const hit = cache.get(key);
    if (hit !== undefined) {
      cache.delete(key); // most recently used goes last
      cache.set(key, hit);
      return hit;
    }
    const made = new Intl[name](locales, options); // a throw (bad locale or option) caches nothing
    if (cache.size >= MAX_PER_CONSTRUCTOR) cache.delete(cache.keys().next().value);
    cache.set(key, made);
    return made;
  };
}

/** The rewritten constructors: `intl.DateTimeFormat(locales, options)` for `new Intl.DateTimeFormat(locales, options)`. */
export const intl = Object.fromEntries(['DateTimeFormat', 'NumberFormat', 'Collator', 'PluralRules', 'RelativeTimeFormat', 'ListFormat', 'DisplayNames', 'Segmenter'].map((n) => [n, make(n)]));

export const INTL_CACHE_SIZE = MAX_PER_CONSTRUCTOR;
