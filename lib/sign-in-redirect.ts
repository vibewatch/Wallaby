/** Where to go after signing in: a path on this site, never another site, defaulting to the library. */
export function safeSignInRedirect(value: string | undefined): string {
  if (!value) return "/entries";
  try {
    const url = new URL(value, "http://wallaby.local");
    // A path beginning with two slashes would leave the site as a protocol-relative address.
    if (url.origin !== "http://wallaby.local" || !url.pathname.startsWith("/") || url.pathname.startsWith("//")) return "/entries";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch { return "/entries"; }
}
