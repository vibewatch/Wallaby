import { JSDOM } from "jsdom";
import { simpleParser } from "mailparser";

import { escapeHtml } from "@/lib/text";

export type Newsletter = {
  messageId: string;
  subject: string;
  sender: { name: string | null; address: string };
  date: Date | null;
  /** The message's HTML (or its text as paragraphs), with trackers and unsubscribe footers removed. Not yet sanitized. */
  html: string;
};

/** Images that only report that the mail was opened: tiny, hidden, or served by a known open-tracking path. */
const trackerSource = /(?:\/(?:open|opened|track|tracking|pixel|beacon|wf\/open|e\/o|o\.gif|open\.gif|t\.gif)(?:[/.?_-]|$))|[?&](?:open|track)=|list-manage\.com\/track|mailchimp\.com\/track|sendgrid\.net\/wf\/open|mandrillapp\.com\/track|cmail\d*\.com\/t\/|exct\.net\/open|hubspotlinks?\.com\/.*\/open|substack\.com\/o\//i;

function isTrackingImage(image: Element): boolean {
  const size = (name: "width" | "height") => {
    const attribute = image.getAttribute(name);
    const style = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`, "i").exec(image.getAttribute("style") ?? "")?.[1];
    const value = attribute ?? style;
    return value === undefined || value === null ? null : Number.parseFloat(value);
  };
  const width = size("width");
  const height = size("height");
  if ((width !== null && width <= 2) || (height !== null && height <= 2)) return true;
  if (/display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0*)?\s*(?:;|$)/i.test(image.getAttribute("style") ?? "")) return true;
  return trackerSource.test(image.getAttribute("src") ?? "");
}

const footerLink = /unsubscribe|opt[\s-]?out|manage (?:your )?(?:email )?(?:preferences|subscriptions?)|email preferences|update (?:your )?preferences|view (?:this email |it )?(?:in|on) (?:your |a )?(?:browser|web)|view online|forward (?:this|to a friend)/i;
const BLOCKS = "p, div, td, tr, table, footer, section, center, li";

/**
 * Removes the boilerplate around a newsletter: the "view in browser" header and the footer with
 * the unsubscribe and preference links. The smallest block around such a link that holds little
 * else is removed, so a link in the middle of the newsletter's own writing keeps its paragraph.
 */
function stripFooters(document: Document): void {
  const length = (element: Element) => (element.textContent ?? "").replace(/\s+/g, " ").trim().length;
  const bodyLength = length(document.body);
  // Short, and clearly not the newsletter itself.
  const removable = (element: Element | null | undefined): element is Element => Boolean(element) && element !== document.body && length(element!) <= 400 && length(element!) < bodyLength * 0.5;
  for (const link of Array.from(document.querySelectorAll("a"))) {
    if (!link.isConnected || !footerLink.test(`${link.textContent ?? ""} ${link.getAttribute("href") ?? ""}`)) continue;
    let block = link.closest(BLOCKS);
    if (!removable(block)) {
      link.remove();
      continue;
    }
    for (let parent = block.parentElement?.closest(BLOCKS); removable(parent); parent = parent.parentElement?.closest(BLOCKS)) block = parent;
    block.remove();
  }
}

/** Cleans a newsletter's HTML before it is sanitized like any article. */
export function cleanNewsletterHtml(html: string): string {
  const dom = new JSDOM(html);
  try {
    const { document } = dom.window;
    for (const image of Array.from(document.querySelectorAll("img"))) if (isTrackingImage(image)) image.remove();
    for (const hidden of Array.from(document.querySelectorAll("[style]"))) {
      // Preheader text is hidden from readers on purpose.
      if (/display\s*:\s*none/i.test(hidden.getAttribute("style") ?? "")) hidden.remove();
    }
    stripFooters(document);
    return document.body.innerHTML;
  } finally {
    dom.window.close();
  }
}

function textAsParagraphs(text: string): string {
  return text.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean).map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`).join("");
}

/**
 * Reads a raw RFC 5322 message. Attachments are never kept: only the HTML body (or the text body)
 * becomes the article.
 */
export async function parseNewsletter(source: Buffer | string): Promise<Newsletter | null> {
  const mail = await simpleParser(source, { skipImageLinks: true, skipTextToHtml: true, skipTextLinks: true, maxHtmlLengthToParse: 5_000_000 });
  const from = mail.from?.value[0];
  if (!from?.address) return null;
  const html = mail.html ? cleanNewsletterHtml(mail.html) : mail.text ? textAsParagraphs(mail.text) : "";
  return {
    messageId: mail.messageId?.trim() || "",
    subject: mail.subject?.trim() || "Newsletter",
    sender: { name: from.name?.trim() || null, address: from.address.toLowerCase() },
    date: mail.date && !Number.isNaN(mail.date.getTime()) ? mail.date : null,
    html,
  };
}

/** `allowed` holds addresses (`news@example.com`) or domains (`example.com`, `@example.com`); empty allows everyone. */
export function senderAllowed(address: string, allowed: string[]): boolean {
  if (!allowed.length) return true;
  const sender = address.toLowerCase();
  const domain = sender.split("@").at(-1) ?? "";
  return allowed.some((rule) => {
    const value = rule.trim().toLowerCase().replace(/^@/, "");
    if (!value) return false;
    return value.includes("@") ? value === sender : domain === value || domain.endsWith(`.${value}`);
  });
}
