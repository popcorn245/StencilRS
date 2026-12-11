// `@popcorn245/stencilrs/page`: what a @Page component imports (docs/pages.md). Runtime-neutral: nothing here knows a renderer.
//
// The compiler consumes `@Page(...)` (it writes `static __page` from the options); the function below is what an uncompiled module gets
// (a test, a build that skipped the transform), which does the same.

/** `<Dynamic load={(rq) => ...} fallback={...} error={...} cache={...} defer timeout={ms}>{(value) => <body/>}</Dynamic>`: a part of the page rendered per request. */
export const Dynamic = (props, children) => ({ $d: 1, p: props || {}, c: children });

/** The page's options (`route`, `prerender`, `fallback`, `streaming`, ...), kept as `Class.__page`. */
export const Page = (options) => (cls) => {
  cls.__page = options;
  return cls;
};

/** What `static load` returns for a path that does not exist: the build skips it, a 'blocking' request answers 404. */
export const NOT_FOUND = Symbol.for('stencilrs.page.notFound');
export const notFound = () => NOT_FOUND;
/** `redirect('/login')` from `guard` (or `load`): the response is a redirect. */
export const redirect = (location, status = 302) => ({ $redirect: location, status });
