import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";

import { signIn } from "./helpers";

async function pdf(title: string, paragraphs: string[]): Promise<Buffer> {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.TimesRoman);
  const page = document.addPage([612, 792]);
  page.drawText(title, { x: 72, y: 700, size: 20, font });
  paragraphs.forEach((text, index) => page.drawText(text, { x: 72, y: 660 - index * 30, size: 11, font }));
  return Buffer.from(await document.save());
}

test("a PDF chosen in the save form is uploaded, read as an article, and its original kept", async ({ page }) => {
  await signIn(page);
  const unique = randomUUID().slice(0, 8);
  await page.goto("/entries?view=all");
  await page.getByText("Save an article", { exact: true }).click();
  await page.locator(".add-entry").getByLabel("Tags", { exact: true }).fill(`pdf-${unique}`);
  await page.locator(".add-entry").getByLabel("Upload a PDF").setInputFiles({
    name: `tides-${unique}.pdf`,
    mimeType: "application/pdf",
    buffer: await pdf(`Tide Tables ${unique}`, ["The tide rises twice a day.", "Pilots read the water before they sail."]),
  });

  await expect(page).toHaveURL(/\/entries\/[^/?]+$/);
  const id = new URL(page.url()).pathname.split("/").at(-1)!;
  try {
    await expect(page.getByRole("heading", { level: 1, name: `Tide Tables ${unique}` })).toBeVisible();
    await expect(page.locator(".article-content p[data-page='1']").first()).toHaveText("The tide rises twice a day.");
    await expect(page.getByText(`#pdf-${unique}`)).toBeVisible();
    await expect(page.getByTitle("Download the original PDF")).toHaveAttribute("href", `/api/entries/${id}/original`);
    const original = await page.request.get(`/api/entries/${id}/original`);
    expect(original.headers()["content-type"]).toBe("application/pdf");
    expect((await original.body()).subarray(0, 5).toString()).toBe("%PDF-");
  } finally {
    await page.request.delete(`/api/entries/${id}`);
  }
  expect((await page.request.get(`/api/entries/${id}/original`)).status()).toBe(404);
});

test("a scanned PDF is refused with an explanation and nothing is saved", async ({ page }) => {
  await signIn(page);
  const blank = await PDFDocument.create();
  blank.addPage();
  await page.goto("/entries/new");
  await page.getByLabel("Upload a PDF").setInputFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from(await blank.save()) });
  await expect(page.locator(".save-entry-form").getByRole("alert")).toHaveText("This PDF is a scan; text recognition isn't supported yet");
  await expect(page).toHaveURL(/\/entries\/new$/);
});
