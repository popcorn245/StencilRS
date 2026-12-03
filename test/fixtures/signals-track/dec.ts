// A third-party field decorator: it never imports stencilrs; the page hands it `track` and a signal.
export const lib: { track?: (proto: object) => void; store?: { get(): string; set(v: string): void } } = {};
export const Record = () => (proto: object, key: string) => {
  lib.track!(proto);
  Object.defineProperty(proto, key, { configurable: true, get: () => 'record' });
};
