/**
 * `@popcorn245/stencilrs/pages`: the server half of `@Page` (docs/pages.md). Reads what the `pages` option of the Vite plugin wrote (`dist/pages`) and answers requests.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { RequestCtx } from './page.js';

export interface CreatePagesOptions {
  /** The directory the build wrote (default `dist/pages`). */
  dir?: string;
  /** The string variant of the server bundle (default: the one the build recorded, relative to `dir`). */
  entry?: string;
  /** The document template for a shell built on a request (`fallback: 'blocking'`). Default: the build's. */
  template?: string;
  /** The hydration chunk's URL, for such a shell. */
  hydrateChunk?: string | null;
  /** How many parsed shells are kept in memory (default 1000). */
  shells?: number;
  /** Send `103 Early Hints` with the route's stylesheets and modules where the host can (default true). The response's `Link` header is always sent. */
  earlyHints?: boolean;
  /** A loader, a body, a guard or a write failed. The default logs to `console.error`. */
  onError?: (err: unknown, info: { route: string; hole?: number; phase: string }) => void;
  /** A CSP nonce per request, for the scripts the server writes. */
  nonce?: (rq: RequestCtx) => string | undefined | Promise<string | undefined>;
  /** gzip or brotli the response (default false: compress in front of the app, or pass true). */
  compress?: boolean;
  /** An existing string renderer (tests, hosts that have one). */
  renderer?: object;
  /** A route table in place of `dir`'s routes.json (the dev server's). */
  table?: object;
}

/** What `pages.respond` answers: a status, headers and a body of strings (or a file stream for a page with no hole). */
export interface PageResponse {
  status: number;
  headers: Record<string, string>;
  body: AsyncIterable<string | Uint8Array>;
  /** The file the body streams, when the page is served from disk. */
  file?: string;
}

export interface Pages {
  /** The routes of the build, as `routes.json` lists them. */
  routes: unknown[];
  /** Express: `app.use(pages.middleware())`. A path that is not a page goes to the next handler. */
  middleware(): (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void;
  /** Node's `http`: `createServer((req, res) => pages.handle(req, res, () => { res.statusCode = 404; res.end(); }))`. */
  handle(req: IncomingMessage, res: ServerResponse, next?: (err?: unknown) => void): void;
  /** A fetch host: a `Response` with a streamed body, or `null` for a request that is not a page. */
  fetch(request: Request): Promise<Response | null>;
  /** The route and shell of a request context, or `null`. */
  match(rq: RequestCtx): Promise<unknown | null>;
  /** The response of a match. */
  respond(match: unknown, rq: RequestCtx): Promise<PageResponse>;
  /** `match` and `respond` in one: the core every adapter sits on. `null` when the path is not a page. */
  stream(rq: RequestCtx): Promise<PageResponse | null>;
}

/** The request context `guard`, `dynamicHead` and `<Dynamic load>` receive, from a URL, method and headers. */
export function requestContext(o: { url: URL; method?: string; headers?: Record<string, string | string[] | undefined>; signal?: AbortSignal; locals?: object }): RequestCtx;

export function createPages(options?: CreatePagesOptions): Promise<Pages>;
