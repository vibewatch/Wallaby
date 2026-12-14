"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { requireAdmin, requireUser } from "@/lib/auth-user";
import { clearThread } from "@/lib/ai/ask";
import { removeAiMedia } from "@/lib/ai/media";
import { maximumNotebookSources } from "@/lib/ai/sources";
import { grantPlan } from "@/lib/billing/entitlements";
import { isPlanId } from "@/lib/billing/plans";
import { createCheckoutSession, createPortalSession } from "@/lib/billing/stripe";
import { db } from "@/lib/db";
import type { ActionResult } from "@/lib/toast";

function text(formData: FormData, name: string, limit: number): string {
  return String(formData.get(name) ?? "").trim().slice(0, limit);
}

/** Only entries the reader owns, at most the notebook's limit. */
async function ownedEntryIds(userId: string, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids.filter(Boolean))].slice(0, maximumNotebookSources);
  if (!unique.length) return [];
  const owned = await db.entry.findMany({ where: { userId, id: { in: unique } }, select: { id: true } });
  return owned.map((entry) => entry.id);
}

export async function createNotebook(formData: FormData): Promise<void> {
  const user = await requireUser();
  const title = text(formData, "title", 200) || "Untitled notebook";
  const entryIds = await ownedEntryIds(user.id, formData.getAll("entryId").map(String));
  const notebook = await db.notebook.create({
    data: { userId: user.id, title, description: text(formData, "description", 2_000) || null, sources: { create: entryIds.map((entryId) => ({ entryId })) } },
  });
  revalidatePath("/entries/notebooks");
  redirect(`/entries/notebooks/${notebook.id}`);
}

export async function updateNotebook(notebookId: string, formData: FormData): Promise<void> {
  const user = await requireUser();
  const title = text(formData, "title", 200);
  if (!title) return;
  await db.notebook.updateMany({ where: { id: notebookId, userId: user.id }, data: { title, description: text(formData, "description", 2_000) || null } });
  revalidatePath(`/entries/notebooks/${notebookId}`);
}

export async function deleteNotebook(notebookId: string): Promise<void> {
  const user = await requireUser();
  const media = await db.aiArtifact.findMany({ where: { userId: user.id, notebookId, mediaPath: { not: null } }, select: { mediaPath: true } });
  await db.notebook.deleteMany({ where: { id: notebookId, userId: user.id } });
  await Promise.allSettled(media.map(({ mediaPath }) => removeAiMedia(mediaPath)));
  revalidatePath("/entries/notebooks");
  redirect("/entries/notebooks");
}

export async function addNotebookSources(notebookId: string, _state: ActionResult, formData: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const notebook = await db.notebook.findFirst({ where: { id: notebookId, userId: user.id }, select: { id: true, _count: { select: { sources: true } } } });
  if (!notebook) return { message: "That notebook no longer exists", tone: "danger" };
  const room = maximumNotebookSources - notebook._count.sources;
  const entryIds = (await ownedEntryIds(user.id, formData.getAll("entryId").map(String))).slice(0, Math.max(0, room));
  if (!entryIds.length) return { message: room <= 0 ? `A notebook holds up to ${maximumNotebookSources} sources` : "Choose articles to add", tone: "danger" };
  const existing = new Set((await db.notebookSource.findMany({ where: { notebookId, entryId: { in: entryIds } }, select: { entryId: true } })).map((source) => source.entryId));
  const added = entryIds.filter((entryId) => !existing.has(entryId));
  if (added.length) await db.notebookSource.createMany({ data: added.map((entryId) => ({ notebookId, entryId })) });
  await db.notebook.update({ where: { id: notebookId }, data: { updatedAt: new Date() } });
  revalidatePath(`/entries/notebooks/${notebookId}`);
  return { message: added.length ? `Added ${added.length} ${added.length === 1 ? "source" : "sources"}` : "Those articles are already in this notebook" };
}

export async function removeNotebookSource(notebookId: string, entryId: string): Promise<ActionResult> {
  const user = await requireUser();
  await db.notebookSource.deleteMany({ where: { notebookId, entryId, notebook: { userId: user.id } } });
  revalidatePath(`/entries/notebooks/${notebookId}`);
  return { message: "Removed from this notebook" };
}

/** From the reader: put the article in an existing notebook or a new one. */
export async function addEntryToNotebook(entryId: string, _state: ActionResult, formData: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const [owned] = await ownedEntryIds(user.id, [entryId]);
  if (!owned) return { message: "That entry is no longer in your library", tone: "danger" };
  const notebookId = text(formData, "notebookId", 100);
  if (notebookId === "new") {
    const entry = await db.entry.findUniqueOrThrow({ where: { id: entryId }, select: { title: true } });
    const notebook = await db.notebook.create({ data: { userId: user.id, title: entry.title.slice(0, 200), sources: { create: [{ entryId }] } } });
    revalidatePath("/entries/notebooks");
    return { message: "Started a notebook with this article", navigate: `/entries/notebooks/${notebook.id}` };
  }
  return addNotebookSources(notebookId, null, (() => { const data = new FormData(); data.append("entryId", entryId); return data; })());
}

export async function clearConversation(target: { entryId?: string; notebookId?: string; library?: { tag?: string } }): Promise<ActionResult> {
  const user = await requireUser();
  await clearThread(user.id, target.library ? { library: { tag: target.library.tag } } : { entryId: target.entryId, notebookId: target.notebookId });
  revalidatePath(target.library ? "/entries/ask" : target.notebookId ? `/entries/notebooks/${target.notebookId}` : `/entries/${target.entryId}`);
  return { message: "Started a new conversation" };
}

async function publicOrigin(): Promise<string> {
  const configured = process.env.AUTH_URL?.trim();
  if (configured) return new URL(configured).origin;
  const request = await headers();
  const host = request.get("x-forwarded-host") ?? request.get("host") ?? "localhost:3000";
  return `${request.get("x-forwarded-proto") ?? "http"}://${host}`;
}

export async function startCheckout(formData: FormData): Promise<void> {
  const user = await requireUser();
  const plan = String(formData.get("plan") ?? "");
  if (!isPlanId(plan) || plan === "free") redirect("/entries/plans");
  const url = await createCheckoutSession({ id: user.id, email: user.email, name: user.name }, plan, await publicOrigin());
  redirect(url);
}

export async function openBillingPortal(): Promise<void> {
  const user = await requireUser();
  redirect(await createPortalSession(user.id, await publicOrigin()));
}

export async function setUserPlan(userId: string, _state: ActionResult, formData: FormData): Promise<ActionResult> {
  await requireAdmin();
  const plan = String(formData.get("plan") ?? "");
  if (!isPlanId(plan)) return { message: "Choose a plan", tone: "danger" };
  try {
    await grantPlan(userId, plan);
  } catch (error) {
    return { message: error instanceof Error ? error.message : "The plan could not be changed", tone: "danger" };
  }
  revalidatePath("/entries/admin");
  return { message: "Plan updated" };
}
