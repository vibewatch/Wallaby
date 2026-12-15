export function parseTags(value: string | string[] | null | undefined): string[] {
  const values = Array.isArray(value) ? value : (value ?? "").split(",");
  return [...new Set(values.map((tag) => tag.trim()).filter(Boolean))].slice(0, 50);
}

export function stripHtml(value: string): string {
  return value
    .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[character]!);
}

/**
 * Article HTML whose pictures and embeds load as they near the screen, for articles saved before
 * the extractor marked them so. Attributes the article already has are left as they are.
 */
export function lazyMedia(html: string): string {
  return html.replace(/<(img|iframe)\b([^>]*)>/gi, (tag, name: string, attributes: string) => {
    let added = /\sloading\s*=/i.test(attributes) ? "" : ' loading="lazy"';
    if (name.toLowerCase() === "img" && !/\sdecoding\s*=/i.test(attributes)) added += ' decoding="async"';
    return added ? `<${name}${added}${attributes}>` : tag;
  });
}

/** A quoted CSS `url()` that a stored image address cannot break out of. */
export function cssUrl(value: string): string {
  return `url("${value.replace(/["\\\n\r\f]/g, (character) => `\\${character.charCodeAt(0).toString(16)} `)}")`;
}

/**
 * Text that XML 1.0 can carry. Scraped pages contain control characters and unpaired surrogates that it
 * forbids, and one of them makes a whole feed or export unreadable, so they are dropped or replaced.
 */
function xmlSafe(value: string): string {
  return value
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "");
}

export function escapeXml(value: string): string {
  return xmlSafe(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character]!);
}

/** A CDATA section's text, split around any `]]>` that would end it early. */
export function xmlCdata(value: string): string {
  return xmlSafe(value).replace(/]]>/g, "]]]]><![CDATA[>");
}
