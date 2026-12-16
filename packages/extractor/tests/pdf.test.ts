import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { extractPdf, PdfTimeoutError, PdfTooLongError, ScannedPdfError } from "../src";
import { headerFooterPdf, prose, scannedPdf, singleColumnPdf, twoColumnPdf } from "./pdf-fixtures";

async function buildPdf(configure: (pdf: PDFDocument) => Promise<void> | void): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  await configure(pdf);
  return pdf.save();
}

function blocks(html: string): { tag: string; page: number; text: string }[] {
  return [...html.matchAll(/<(h2|h3|p) data-page="(\d+)">(.*?)<\/\1>/g)].map(([, tag, page, text]) => ({ tag, page: Number(page), text }));
}

describe("extractPdf", () => {
  it("extracts title, author, and creation date", async () => {
    const bytes = await buildPdf(async (pdf) => {
      pdf.setTitle("A Portable Story");
      pdf.setAuthor("Ada Reader, Lin Writer");
      pdf.setCreationDate(new Date("2024-03-02T10:20:30Z"));
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      pdf.addPage().drawText("Readable offline article text.", { x: 50, y: 500, size: 12, font });
    });

    const result = await extractPdf(bytes);
    expect(result.title).toBe("A Portable Story");
    expect(result.authors).toEqual(["Ada Reader", "Lin Writer"]);
    expect(result.date).toBe("2024-03-02T10:20:30.000Z");
    expect(result.html).toBe('<article class="wallaby-pdf"><p data-page="1">Readable offline article text.</p></article>');
    expect(result.summary).toBe("Readable offline article text.");
    expect(result.pages).toBe(1);
  });

  it("rebuilds headings and paragraphs of a single-column document", async () => {
    const result = await extractPdf(await singleColumnPdf());
    const found = blocks(result.html);
    expect(found.filter((block) => block.tag === "h2").map((block) => block.text)).toEqual(["Reading the Tides"]);
    expect(found.filter((block) => block.tag === "h3").map((block) => block.text)).toEqual(["Why tides happen", "Reading a chart"]);
    const paragraphs = found.filter((block) => block.tag === "p");
    expect(paragraphs).toHaveLength(5);
    expect(paragraphs.map((block) => block.text)).toContain("Harbour pilots learned to read the water long before the season charts were printed, and they still check them today.");
    // The last paragraph starts on page 1 and continues on page 2 as one paragraph.
    expect(paragraphs[4]).toMatchObject({ page: 1, text: prose(700, 5) });
    expect(paragraphs.slice(0, 2).map((block) => block.text)).toEqual([prose(90, 1), prose(90, 2)]);
  });

  it("reads a two-column page column by column, after its full-width title", async () => {
    const found = blocks((await extractPdf(await twoColumnPdf())).html);
    expect(found.map((block) => block.tag)).toEqual(["h2", "p", "p", "p", "p", "p", "p"]);
    expect(found.slice(1).map((block) => block.text)).toEqual([11, 12, 13, 14, 15, 16].map((seed) => prose(55, seed)));
  });

  it("drops running headers, footers, and page numbers", async () => {
    const result = await extractPdf(await headerFooterPdf());
    const found = blocks(result.html);
    expect(found).toHaveLength(6);
    expect(found.every((block) => block.tag === "p")).toBe(true);
    expect(found.map((block) => block.page)).toEqual([1, 1, 2, 2, 3, 3]);
    expect(result.html).not.toContain("Harbour Almanac");
    expect(result.html).not.toMatch(/Page \d of 3/);
  });

  it("refuses a scanned PDF with no text layer", async () => {
    await expect(extractPdf(await scannedPdf())).rejects.toThrow(ScannedPdfError);
    await expect(extractPdf(await scannedPdf())).rejects.toThrow("This PDF is a scan; text recognition isn't supported yet");
    await expect(extractPdf(await buildPdf((pdf) => { pdf.addPage(); }))).rejects.toThrow(ScannedPdfError);
  });

  it("refuses documents over the page limit", async () => {
    await expect(extractPdf(await headerFooterPdf(), { maxPages: 2 })).rejects.toThrow(PdfTooLongError);
  });

  it("stops reading a PDF that takes too long", async () => {
    await expect(extractPdf(await headerFooterPdf(), { timeoutMs: 0 })).rejects.toThrow(PdfTimeoutError);
  });

  it("escapes HTML-significant characters in extracted text", async () => {
    const bytes = await buildPdf(async (pdf) => {
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      pdf.addPage().drawText("a < b & c > d, which is a comparison", { x: 50, y: 500, size: 12, font });
    });
    const result = await extractPdf(bytes);
    expect(result.html).toContain("a &lt; b &amp; c &gt; d");
  });

  it("rejects a non-PDF byte payload", async () => {
    await expect(extractPdf(new TextEncoder().encode("this is not a pdf"))).rejects.toThrow();
  });
});
