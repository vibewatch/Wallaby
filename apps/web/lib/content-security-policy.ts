/**
 * Pages get a per-request nonce from the proxy, so only scripts Next.js and
 * the layout emit can run: a script or event handler that reached saved
 * article HTML is inert. Routes the proxy does not handle (API, feeds, media)
 * render no markup and get the nonce-free policy. Style attributes cannot
 * carry a nonce, so styles keep 'unsafe-inline'.
 */
export function contentSecurityPolicy(nonce?: string): string {
  const development = process.env.NODE_ENV === "development";
  // 'wasm-unsafe-eval' lets the on-device voice compile its WebAssembly; it does not allow eval().
  const scripts = `${nonce ? `'self' 'nonce-${nonce}' 'strict-dynamic'` : "'self'"} 'wasm-unsafe-eval'`;
  return [
    "default-src 'self'",
    `script-src ${scripts}${development ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: http: https:",
    "media-src 'self' data: blob: http: https:",
    "font-src 'self' data:",
    `connect-src 'self'${development ? " ws: wss:" : ""}`,
    "worker-src 'self' blob:",
    // Only the video embeds the article sanitizer keeps (sandboxed there); no other page can be framed.
    "frame-src https://www.youtube.com https://www.youtube-nocookie.com https://player.vimeo.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "manifest-src 'self'",
  ].join("; ");
}

/** A fresh, unguessable value for every page response. */
export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}
