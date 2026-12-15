import { generateStructured, type Usage } from "@/lib/ai/llm";
import { TranslationSchema, translationInstruction, translationSystemPrompt } from "@/lib/ai/prompts";
import { languageName } from "@/lib/translation-language";

/** What a translation artifact holds: one translated string per `articleParagraphs` paragraph. */
export type TranslationContent = { language: string; paragraphs: string[] };

/** Paragraphs are translated in batches of about this many characters, so each reply stays well inside the output limit. */
const batchCharacters = 8_000;

/** The model returned a different number of paragraphs twice; the job fails and nothing is charged. */
export class TranslationMismatchError extends Error {
  constructor() {
    super("The translation did not keep the article's paragraphs aligned. Nothing was charged; try again.");
    this.name = "TranslationMismatchError";
  }
}

/** Consecutive runs of paragraphs of at most `batchCharacters` (a longer paragraph is a batch of its own). */
export function translationBatches(paragraphs: string[], limit = batchCharacters): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let size = 0;
  for (const paragraph of paragraphs) {
    if (current.length && size + paragraph.length > limit) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(paragraph);
    size += paragraph.length;
  }
  if (current.length) batches.push(current);
  return batches;
}

/** Paragraphs as numbered, delimited blocks; a closing tag inside the text is neutralised. */
function formatParagraphs(title: string, paragraphs: string[]): string {
  const blocks = paragraphs.map((paragraph, index) => `<paragraph n="${index + 1}">\n${paragraph.replace(/<\/?paragraph\b/gi, (tag) => tag.replace("<", "‹"))}\n</paragraph>`);
  return [`Article: ${title.replace(/[<>]/g, "")}`, ...blocks].join("\n\n");
}

/**
 * Translates an article's paragraphs into `language`, keeping them aligned 1:1. Each batch asks
 * for structured output and checks its length; a mismatch is retried once, then fails.
 */
export async function translateParagraphs(title: string, paragraphs: string[], language: string, { signal }: { signal?: AbortSignal } = {}): Promise<{ content: TranslationContent; usage: Usage }> {
  const name = languageName(language);
  const translated: string[] = [];
  const usage: Usage = { input: 0, output: 0 };
  for (const batch of translationBatches(paragraphs)) {
    let result: string[] | null = null;
    for (let attempt = 0; attempt < 2 && !result; attempt += 1) {
      const { value, usage: used } = await generateStructured({
        feature: "translation",
        schema: TranslationSchema,
        name: "translation",
        system: translationSystemPrompt,
        sources: formatParagraphs(title, batch),
        instruction: translationInstruction(name, batch.length),
        effort: "low",
        signal,
      });
      usage.input += used.input;
      usage.output += used.output;
      if (value.paragraphs.length === batch.length) result = value.paragraphs.map((paragraph) => paragraph.trim());
    }
    if (!result) throw new TranslationMismatchError();
    translated.push(...result);
  }
  return { content: { language, paragraphs: translated }, usage };
}
