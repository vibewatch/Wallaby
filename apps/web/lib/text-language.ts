/**
 * The language of an article's text when its page or file did not say: Chinese when most of its
 * letters are Han characters, Japanese when kana are mixed in, otherwise unknown. Used so a
 * Chinese article without a `lang` tag (a PDF, a newsletter, supplied HTML) gets the Chinese voice.
 */
export function guessTextLanguage(text: string): string | null {
  const sample = text.slice(0, 4_000);
  const han = sample.match(/\p{Script=Han}/gu)?.length ?? 0;
  const kana = sample.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu)?.length ?? 0;
  const latin = sample.match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (han + kana < 10 || han + kana < latin) return null;
  return kana * 10 > han + kana ? "ja" : "zh";
}
