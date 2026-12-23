/**
 * `@popcorn245/stencilrs/page`: what a `@Page` component imports (docs/pages.md). `runtime: 'stencilrs'` apps only.
 */

/** The params of a route, from its literal: `PageParams<'/products/:id'>` is `{ id: string }`; `:id?` is optional, `*rest` takes the rest of the path. */
export type PageParams<R extends string> = R extends `${infer _A}:${infer P}/${infer Rest}`
  ? Param<P> & PageParams<`/${Rest}`>
  : R extends `${infer _A}:${infer P}`
    ? Param<P>
    : R extends `${infer _A}*${infer P}`
      ? { [K in P]: string }
      : {};
type Param<P extends string> = P extends `${infer N}?` ? { [K in N]?: string } : { [K in P]: string };

/** What `static load` is given at build time: the params, and nothing of a request. */
export interface BuildCtx<R extends string = string> {
  params: PageParams<R>;
}

/** The request, as `guard`, `dynamicHead` and a `<Dynamic load>` see it (the same shape under Express, Node's `http` and fetch hosts). */
export interface RequestCtx {
  url: URL;
  method: string;
  headers: Headers | Record<string, string | string[] | undefined>;
  /** `cookies.get('sid')`, parsed from the `Cookie` header. */
  cookies: { get(name: string): string | undefined; all(): Record<string, string> };
  /** Aborts when the client goes away. */
  signal: AbortSignal;
  /** What the host framework put there: `res.locals` under Express. */
  locals: Record<string, any>;
  /** The route's params. */
  params: Record<string, string>;
}

export interface PageOptions<R extends string = string> {
  /** `/a/:id`, `/a/:id?`, `/docs/*rest`, `/`. A string literal: the compiler reads it. */
  route: R;
  /** The params sets to prerender at build. Omitted: a route without params is prerendered once, one with params is not (see `fallback`). */
  prerender?: boolean | (() => PageParams<R>[] | Promise<PageParams<R>[]>);
  /** A path that was not prerendered: `'404'` (default, `next()`) or `'blocking'` (the shell is built on the first request and kept). */
  fallback?: '404' | 'blocking';
  /** `'in-order'` (default) or `'out-of-order'` for every hole of the page (`<Dynamic defer>` chooses per hole). */
  streaming?: 'in-order' | 'out-of-order';
  /** false: `data` and `params` stay out of the page's resumable state (smaller page; for a page whose own markup has no handler). */
  resumeData?: boolean;
  /**
   * When the client takes over a tag on this page, over what the build decides (`lazy: 'auto'`): `'load'` at once, `'idle'` when the browser is idle,
   * `'visible'` when an element of it scrolls into view, `'static'` never (the server's elements stay as written). String literals: the compiler reads them.
   */
  client?: Record<string, 'load' | 'idle' | 'visible' | 'static'>;
}

/** `@Page({ route })` on a `@Component` class. */
export declare function Page<R extends string>(options: PageOptions<R>): ClassDecorator;

export interface Head {
  title?: string;
  meta?: Record<string, string | boolean>[];
  link?: Record<string, string | boolean>[];
  /** `{ src }`, or `{ type: 'application/ld+json', json }` / `{ text }`. */
  script?: ({ json?: unknown; text?: string } & Record<string, unknown>)[];
}

export interface DynamicProps<T> {
  /** Per request, on the server only (dropped from browser builds), started before the first byte, in parallel with the other holes. */
  load: (rq: RequestCtx) => T | Promise<T>;
  /** Written in the hole's place until it resolves (out of order only: in order the hole is not written before it has resolved). */
  fallback?: any;
  /** Written when `load` throws or exceeds `timeout`. */
  error?: (err: unknown) => any;
  /** Keep the rendered hole: `ttl` seconds, `key(rq)` to tell requests apart, `max` entries. */
  cache?: { ttl: number; key?: (rq: RequestCtx) => string; max?: number; swr?: number };
  /** Out of order: the hole streams after the page's shell and swaps into place. */
  defer?: boolean;
  /** ms before `error` (default 2000). */
  timeout?: number;
  /** `(value) => markup`: components may be in it, handlers on plain elements may not. */
  children: [(value: T) => any];
}
/** A part of the page rendered per request: delimited in the HTML by two comments, no element. */
export declare function Dynamic<T>(props: DynamicProps<T>, children: [(value: T) => any]): any;

/** What `static load` returns for a path that does not exist. */
export declare const NOT_FOUND: unique symbol;
export declare function notFound(): typeof NOT_FOUND;
/** From `guard`: answer with a redirect. */
export declare function redirect(location: string, status?: 301 | 302 | 303 | 307 | 308): { $redirect: string; status: number };
