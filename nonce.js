// The CSP nonce validator shared by the stream path (express-stream.js) and the resumable string renders (runtime-string.js, runtime-server.js).

const NONCE = /^[A-Za-z0-9+/_=-]+$/;

/** The `nonce="..."` attribute for an inline script or style (a CSP nonce), or ''. A nonce is injected into markup: only base64 and base64url characters are accepted. */
export const nonceAttr = (nonce) => {
  if (nonce == null || nonce === '') return '';
  if (typeof nonce !== 'string' || !NONCE.test(nonce)) throw new TypeError('stencilEngine: a CSP `nonce` must be a base64 or base64url string');
  return ` nonce="${nonce}"`;
};
