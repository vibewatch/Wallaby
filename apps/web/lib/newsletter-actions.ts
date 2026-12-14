"use server";

import { revalidatePath } from "next/cache";

import { requireUser } from "@/lib/auth-user";
import { db } from "@/lib/db";
import { checkNewsletterInbox, NewsletterInboxError, saveNewsletterInbox } from "@/lib/newsletters/inbox";
import { isCredentialEncryptionConfigured } from "@/lib/secret-box";

export type NewsletterInboxState = { error?: string; message?: string } | null;

function field(formData: FormData, name: string, limit = 2_000): string {
  return String(formData.get(name) ?? "").slice(0, limit);
}

export async function saveNewsletterInboxSettings(_state: NewsletterInboxState, formData: FormData): Promise<NewsletterInboxState> {
  const user = await requireUser();
  if (!isCredentialEncryptionConfigured()) return { error: "Set a valid 32-byte SITE_CREDENTIALS_KEY before connecting a mailbox." };
  try {
    await saveNewsletterInbox(user.id, {
      host: field(formData, "host", 255),
      port: Number(field(formData, "port", 10)),
      tls: formData.get("tls") === "1",
      username: field(formData, "username", 320),
      password: field(formData, "password", 10_000),
      importedFolder: field(formData, "importedFolder", 200),
      allowedSenders: field(formData, "allowedSenders", 20_000),
      tags: field(formData, "tags", 6_000),
    });
  } catch (error) {
    if (error instanceof NewsletterInboxError) return { error: error.message };
    throw error;
  }
  revalidatePath("/entries/settings");
  return { message: "Saved. Wallaby checks the mailbox within a minute, then every 15 minutes." };
}

/** Checks the mailbox right away and reports what happened. */
export async function checkNewsletterInboxNow(): Promise<NewsletterInboxState> {
  const user = await requireUser();
  const inbox = await db.newsletterInbox.findUnique({ where: { userId: user.id } });
  if (!inbox) return { error: "Connect a mailbox first." };
  const { inbox: checked, result } = await checkNewsletterInbox(inbox);
  revalidatePath("/entries/settings");
  revalidatePath("/entries", "layout");
  if (!result) return { error: checked.error ?? "The mailbox could not be checked." };
  const { imported, duplicates, skipped } = result;
  return { message: `Saved ${imported} ${imported === 1 ? "newsletter" : "newsletters"}${duplicates ? `, ${duplicates} already saved` : ""}${skipped ? `, ${skipped} left in the inbox` : ""}.` };
}

export async function removeNewsletterInbox(): Promise<void> {
  const user = await requireUser();
  await db.newsletterInbox.deleteMany({ where: { userId: user.id } });
  revalidatePath("/entries/settings");
}
