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

/** A quoted CSS `url()` that a stored image address cannot break out of. */
export function cssUrl(value: string): string {
  return `url("${value.replace(/["\\\n\r\f]/g, (character) => `\\${character.charCodeAt(0).toString(16)} `)}")`;
}
