const libraryLayouts = ["list", "grid"] as const;
export type LibraryLayout = (typeof libraryLayouts)[number];

export function parseLibraryLayout(value: unknown): LibraryLayout {
  return (libraryLayouts as readonly unknown[]).includes(value) ? value as LibraryLayout : "list";
}

/**
 * Reader typefaces. OpenDyslexic and Atkinson Hyperlegible are bundled under the SIL Open Font
 * Licence 1.1 and only downloaded by browsers when a reader picks them.
 */
export const readerFonts = ["sans", "serif", "dyslexic", "hyperlegible"] as const;
export type ReaderFont = (typeof readerFonts)[number];

export function parseReaderFont(value: unknown): ReaderFont {
  return (readerFonts as readonly unknown[]).includes(value) ? value as ReaderFont : "sans";
}

/** The CSS font stack for a reader typeface; the variables are set in app/layout.tsx and globals.css. */
export function readerFontFamily(font: unknown): string {
  return `var(--reader-font-${parseReaderFont(font)})`;
}

/** Soft background tints behind the article, which some readers with dyslexia find easier than white. */
const readerTints = ["none", "cream", "blue", "green", "grey"] as const;
export type ReaderTint = (typeof readerTints)[number];

export function parseReaderTint(value: unknown): ReaderTint {
  return (readerTints as readonly unknown[]).includes(value) ? value as ReaderTint : "none";
}

const maximumLetterSpacing = 0.3;

/** Extra letter spacing in em, from 0 to 0.3; anything else falls back to none. */
export function parseLetterSpacing(value: unknown): number {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : 0;
  return Number.isFinite(number) ? Math.round(Math.min(Math.max(number, 0), maximumLetterSpacing) * 100) / 100 : 0;
}

export function sanitizeReaderCss(value: string): string | null {
  const input = value.trim();
  if (!input) return null;
  if (input.length > 20_000) throw new Error("Custom reader CSS is limited to 20,000 characters");
  // A backslash escape (\75rl\28) would spell url( past the check below.
  if (/[{}<>@\\]/.test(input) || /(?:url|expression|image-set)\s*\(/i.test(input) || /javascript:|behavior\s*:|-moz-binding/i.test(input)) {
    throw new Error("Custom reader CSS may contain declarations only and cannot load external resources");
  }
  const declarations = input.split(";").map((part) => part.trim()).filter(Boolean);
  if (!declarations.length || declarations.some((declaration) => !/^[-a-zA-Z][\w-]*\s*:\s*[^:]+$/.test(declaration))) {
    throw new Error("Custom reader CSS must be a semicolon-separated declaration list");
  }
  return `${declarations.join("; ")};`;
}
