/**
 * The instance's origin and path from what the reader typed, or why it can't be used. Plain HTTP is
 * accepted only on this computer, so the token never crosses a network in the clear.
 */
export function instanceBase(input: string): { base: string } | { problem: string } {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return { problem: "the instance address isn't a web address" };
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return { problem: "the instance address must start with https://" };
  if (url.username || url.password || url.search || url.hash) return { problem: "the instance address must be just the address, such as https://read.example.com" };
  return { base: `${url.origin}${url.pathname.replace(/\/+$/, "")}` };
}

/**
 * Whether a token entered for the address `before` may go with the address `after`: only to the
 * same server (origin). A token entered before any usable address isn't tied to one yet.
 */
export function keepsToken(before: string, after: string): boolean {
  const old = instanceBase(before);
  if ("problem" in old) return true;
  const next = instanceBase(after);
  return "base" in next && new URL(next.base).origin === new URL(old.base).origin;
}
