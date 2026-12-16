"use server";


import { hash } from "bcryptjs";
import QRCode from "qrcode";
import { AuthError } from "next-auth";
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";

import { deleteEntriesWithMedia, removeUserMediaDirectory } from "@/lib/article-images";
import { signIn, signOut } from "@/auth";
import { requireAdmin, requireUser } from "@/lib/auth-user";
import { applyBulkEntryAction, bulkEntryActions } from "@/lib/bulk";
import { ownedEntryIds, startBulkRefetch } from "@/lib/bulk-refetch";
import { db } from "@/lib/db";
import { safeSignInRedirect } from "@/lib/sign-in-redirect";
import { connectTags, createEntryWithResult, EntryNotFoundError, mergeIntoExistingEntry, PageUnavailableError, parseTags, reloadEntry, SavedCopyKeptError, tagSlug } from "@/lib/entries";
import { afterArchiveChoices, entryHref, findListNeighbours, libraryHref, parseAfterArchive, readListParam } from "@/lib/entry-list";
import { InvalidEntryUrlError } from "@wallaby/shared";
import { validateIgnoreOriginRule } from "@/lib/ignore-origin";
import { enqueueImportFile, expediteImportJob } from "@/lib/import-queue";
import { importSources } from "@/lib/importers";
import { parseLetterSpacing, parseLibraryLayout, parseReaderTint, readerFonts, sanitizeReaderCss } from "@/lib/preferences";
import { normalizeLanguage } from "@/lib/translation-language";
import { applyTaggingRulesToAll, parseTaggingRuleImport, validateTaggingRule } from "@/lib/rules";
import { isCredentialEncryptionConfigured } from "@/lib/secret-box";
import { upsertSiteCredential } from "@/lib/site-credentials";
import { parseTheme, THEME_COOKIE, type Theme, themes } from "@/lib/theme";
import { type ActionResult, parseUndoToken, pluralizeEntries, undoFor } from "@/lib/toast";
import { recordReview, ReviewNotFoundError, type ReviewResult } from "@/lib/review";
import { apiTokenLifetimes, apiTokenScopes, issueApiToken } from "@/lib/api-tokens";
import { issueFeedToken } from "@/lib/feed";
import { signInRevocations, verifyCurrentPassword, verifyPasswordCredentials } from "@/lib/password-auth";
import { isPasswordResetAvailable, requestPasswordReset, resetPassword } from "@/lib/password-reset";
import { administratorIssues, passwordIssue } from "@/lib/administrator";
import { createAnnotation } from "@/lib/annotations";
import { deleteAnnotations } from "@/lib/annotation-sync";
import { recordUsageEvent } from "@/lib/usage";
import { setUsageMetrics } from "@/lib/usage-preferences";
import { defaultAnnotationTemplate, templateProblems } from "@/lib/annotation-markdown";
import { completeSetup } from "@/lib/setup";
import { newShare } from "@/lib/share-links";
import { cancelLoginChallenge, confirmEmailSetup, confirmTotpSetup, createEmailSetup, createLoginChallenge, createTotpSetup, disableTwoFactor as disableTwoFactorForUser, isTrustedDevice, issueSignInGrant, isTwoFactorEmailConfigured, isTwoFactorEncryptionConfigured, registerTrustedDevice, regenerateRecoveryCodes, revokeTrustedDevices, TRUSTED_DEVICE_COOKIE, TWO_FACTOR_CHALLENGE_COOKIE, TwoFactorRateLimitedError, verifyLoginChallenge } from "@/lib/two-factor";
import { log } from "@/lib/log";

export type SignInState = { error?: string; username?: string };
export type AccountActionState = { error?: string; message?: string };
export type PasswordResetState = { error?: string; sent?: boolean };
export type SetupState = { error?: string; username?: string; email?: string };
export type TwoFactorActionState = {
  error?: string;
  message?: string;
  secret?: string;
  provisioningUri?: string;
  qrCodeDataUrl?: string;
  recoveryCodes?: string[];
  awaitingEmailCode?: boolean;
};

export async function authenticate(_state: SignInState, formData: FormData): Promise<SignInState> {
  const parsed = z.object({ username: z.string().trim().min(1).max(320), password: z.string().min(1).max(200), callbackUrl: z.string().optional() }).safeParse(Object.fromEntries(formData));
  // Returned with every error so the form can keep what was typed.
  const typed = formData.get("username");
  if (!parsed.success) return { error: "The username or password is incorrect.", username: typeof typed === "string" ? typed.slice(0, 320) : undefined };
  const username = parsed.data.username;
  const redirectTo = safeSignInRedirect(parsed.data.callbackUrl);
  const verification = await verifyPasswordCredentials(parsed.data.username, parsed.data.password, await headers());
  if (verification.status === "limited") return { error: "Too many sign-in attempts. Wait 15 minutes and try again.", username };
  if (verification.status !== "authenticated") return { error: "The username or password is incorrect.", username };
  const account = verification.user;
  const cookieStore = await cookies();
  if (account.twoFactorMethod === "TOTP" || account.twoFactorMethod === "EMAIL") {
    const trustedToken = cookieStore.get(TRUSTED_DEVICE_COOKIE)?.value;
    if (await isTrustedDevice(account.id, trustedToken)) {
      const grant = await issueSignInGrant(account.id);
      try {
        await signIn("credentials", { grant, redirectTo });
        return {};
      } catch (error) {
        if (error instanceof AuthError) return { error: "The trusted-device sign-in expired. Try again." };
        throw error;
      }
    }
    if (trustedToken) cookieStore.delete(TRUSTED_DEVICE_COOKIE);
    try {
      const challenge = await createLoginChallenge(account.id, account.twoFactorMethod);
      cookieStore.set(TWO_FACTOR_CHALLENGE_COOKIE, challenge, secureCookie({ maxAge: 10 * 60 }));
      cookieStore.set("wallaby.after-sign-in", redirectTo, secureCookie({ maxAge: 10 * 60 }));
    } catch (error) {
      if (error instanceof TwoFactorRateLimitedError) return { error: error.message, username };
      return { error: account.twoFactorMethod === "EMAIL" ? "The sign-in code could not be delivered. Contact the instance administrator." : "Two-factor sign-in could not be started." };
    }
    redirect("/auth/two-factor");
  }
  try {
    const grant = await issueSignInGrant(account.id);
    await signIn("credentials", {
      grant,
      redirectTo,
    });
    return {};
  } catch (error) {
    if (error instanceof AuthError) return { error: "The username or password is incorrect." };
    throw error;
  }
}

export async function requestPasswordResetLink(_state: PasswordResetState, formData: FormData): Promise<PasswordResetState> {
  if (!isPasswordResetAvailable()) return { error: "Password reset by email is not enabled on this instance." };
  const identifier = z.string().trim().min(1).max(320).safeParse(formData.get("identifier"));
  if (!identifier.success) return { error: "Enter your username or email." };
  const request = await requestPasswordReset(identifier.data, { headers: await headers() });
  if (request.status === "limited") return { error: "Too many reset requests. Wait 15 minutes and try again." };
  const { deliver } = request;
  if (deliver) {
    after(async () => {
      try { await deliver(); }
      catch (error) {
        log("error", "password_reset.delivery_failed", {}, error);
      }
    });
  }
  // The same answer whether or not the account exists.
  return { sent: true };
}

export async function completePasswordReset(token: string, _state: PasswordResetState, formData: FormData): Promise<PasswordResetState> {
  const parsed = z.object({
    newPassword: z.string().max(200),
    confirmPassword: z.string().max(200),
  }).safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Choose a password of at most 72 bytes." };
  const weak = passwordIssue(parsed.data.newPassword);
  if (weak) return { error: weak };
  if (parsed.data.newPassword !== parsed.data.confirmPassword) return { error: "The new passwords do not match." };
  if (await resetPassword(token, parsed.data.newPassword) !== "reset") return { error: "This reset link has expired or was already used. Request a new one." };
  redirect("/auth/signin?reset=1");
}

/** Creates the first administrator from the one-time code the server printed at startup. */
export async function completeFirstRunSetup(_state: SetupState, formData: FormData): Promise<SetupState> {
  const username = String(formData.get("username") ?? "").trim().toLowerCase().slice(0, 50);
  const email = String(formData.get("email") ?? "").trim().slice(0, 320);
  const password = String(formData.get("password") ?? "").slice(0, 200);
  const kept = { username, email };
  if (password !== String(formData.get("confirmPassword") ?? "")) return { ...kept, error: "The passwords do not match." };
  const issue = administratorIssues({ username, password, email });
  if (issue) return { ...kept, error: issue.message };
  const result = await completeSetup(String(formData.get("code") ?? "").slice(0, 100), { username, password, email }, await headers());
  if (result === "limited") return { ...kept, error: "Too many attempts. Wait 15 minutes and try again." };
  if (result === "taken") return { ...kept, error: "That username or email already belongs to an account. Choose another." };
  if (result === "invalid") return { ...kept, error: "That setup code is not valid. Use the latest code from the server log; restarting Wallaby prints a new one." };
  redirect("/auth/signin?setup=1");
}

export async function completeTwoFactorAuthentication(_state: SignInState, formData: FormData): Promise<SignInState> {
  const code = z.string().trim().min(1).max(64).safeParse(formData.get("code"));
  if (!code.success) return { error: "Enter the code from your authenticator, email, or recovery list." };
  const cookieStore = await cookies();
  const token = cookieStore.get(TWO_FACTOR_CHALLENGE_COOKIE)?.value;
  if (!token) return { error: "This sign-in challenge expired. Start again." };
  const verification = await verifyLoginChallenge(token, code.data);
  if (!verification.ok) return { error: verification.error };
  if (formData.get("trusted") === "1") {
    const device = await registerTrustedDevice(verification.userId);
    cookieStore.set(TRUSTED_DEVICE_COOKIE, device.token, secureCookie({ expires: device.expiresAt }));
  }
  cookieStore.delete(TWO_FACTOR_CHALLENGE_COOKIE);
  const redirectTo = safeSignInRedirect(cookieStore.get("wallaby.after-sign-in")?.value);
  cookieStore.delete("wallaby.after-sign-in");
  try {
    await signIn("credentials", { grant: verification.grant, redirectTo });
    return {};
  } catch (error) {
    if (error instanceof AuthError) return { error: "The completed challenge expired. Start sign-in again." };
    throw error;
  }
}

export async function cancelTwoFactorAuthentication() {
  const cookieStore = await cookies();
  await cancelLoginChallenge(cookieStore.get(TWO_FACTOR_CHALLENGE_COOKIE)?.value);
  cookieStore.delete(TWO_FACTOR_CHALLENGE_COOKIE);
  cookieStore.delete("wallaby.after-sign-in");
  redirect("/auth/signin");
}

export async function logout() {
  await signOut({ redirectTo: "/auth/signin" });
}

/**
 * Ends every browser session of the account, this one included, with the signed image links handed
 * out and the devices trusted to skip two-step sign-in. Connected apps keep their tokens (revoked
 * one by one under API access).
 */
export async function signOutEverywhere() {
  const user = await requireUser();
  await db.$transaction([
    db.user.update({ where: { id: user.id }, data: { sessionVersion: { increment: 1 }, mediaLinkVersion: { increment: 1 } } }),
    db.trustedDevice.deleteMany({ where: { userId: user.id } }),
  ]);
  (await cookies()).delete(TRUSTED_DEVICE_COOKIE);
  await signOut({ redirectTo: "/auth/signin" });
}

export type AddEntryState = { error?: string; url?: string; tags?: string } | null;

/**
 * Saves a URL and opens it. Extraction failures still save the entry — the
 * reader offers a refetch — but an address that could never be fetched is
 * reported inline with the typed values kept, instead of an error page.
 * Saving a URL that is already in the library opens the existing entry and
 * files it under any newly supplied tags.
 */
export async function addEntry(_state: AddEntryState, formData: FormData): Promise<AddEntryState> {
  const user = await requireUser();
  const url = String(formData.get("url") ?? "").slice(0, 10_000);
  const tagInput = String(formData.get("tags") ?? "").slice(0, 2_000);
  const tags = parseTags(tagInput);
  const fallbackTitle = String(formData.get("fallbackTitle") ?? "").slice(0, 1_000);
  let result: Awaited<ReturnType<typeof createEntryWithResult>>;
  try {
    result = await createEntryWithResult(user.id, { url, tags, fallbackTitle, keepUnfetched: true });
  } catch (error) {
    if (error instanceof InvalidEntryUrlError || error instanceof PageUnavailableError) return { error: error.message, url, tags: tagInput };
    throw error;
  }
  if (!result.created) await mergeIntoExistingEntry(user.id, result.entry.id, { tags });
  else await recordUsageEvent(user.id, "saved", { entryId: result.entry.id });
  revalidatePath("/entries", "layout");
  redirect(result.created ? `/entries/${result.entry.id}` : `/entries/${result.entry.id}?saved=existing`);
}

export async function toggleArchived(entryId: string): Promise<ActionResult> {
  const user = await requireUser();
  const entry = await db.entry.findFirst({ where: { id: entryId, userId: user.id }, select: { archived: true } });
  if (!entry) return { message: "That entry is no longer in your library", tone: "danger" };
  return flipArchived(entryId, entry.archived);
}

/**
 * The reader's archive button. Archiving can move on, as the reader's
 * preference asks, to the next entry of the list they came from or back to
 * that list. The neighbour is found before the change, while the entry still
 * holds its place in a list such as Unread.
 */
export async function toggleArchivedInReader(entryId: string, _state: ActionResult, formData: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const [entry, preference] = await Promise.all([
    db.entry.findFirst({ where: { id: entryId, userId: user.id }, select: { id: true, archived: true, createdAt: true, title: true, readingTime: true, publishedAt: true } }),
    db.userPreference.findUnique({ where: { userId: user.id }, select: { afterArchive: true, readingSpeed: true } }),
  ]);
  if (!entry) return { message: "That entry is no longer in your library", tone: "danger" };
  const list = readListParam(String(formData.get("list") ?? ""));
  const destination = entry.archived ? "stay" : parseAfterArchive(preference?.afterArchive);
  let navigate: string | undefined;
  if (destination === "next") {
    const { next } = await findListNeighbours(user.id, list, entry, preference?.readingSpeed ?? 200);
    navigate = next ? entryHref(next.id, list) : libraryHref(list);
  } else if (destination === "list") {
    navigate = libraryHref(list);
  }
  const result = await flipArchived(entryId, entry.archived);
  return result && navigate ? { ...result, navigate } : result;
}

async function flipArchived(entryId: string, archived: boolean): Promise<ActionResult> {
  await db.entry.update({
    where: { id: entryId },
    data: { archived: !archived, archivedAt: archived ? null : new Date() },
  });
  revalidatePath("/entries");
  revalidatePath(`/entries/${entryId}`);
  return {
    message: archived ? "Moved back to unread" : "Archived",
    undo: undoFor("archive", [{ id: entryId, value: archived }]),
  };
}

/** "Remembered" or "again" for a highlight in the day's review. */
export async function reviewHighlight(annotationId: string, result: ReviewResult): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await recordReview(user.id, annotationId, result);
  } catch (error) {
    if (error instanceof ReviewNotFoundError) return { message: "That highlight is no longer in your library", tone: "danger" };
    throw error;
  }
  revalidatePath("/entries");
  return { message: result === "remembered" ? "It will come back later." : "It will come back tomorrow.", tone: "success" };
}

export async function toggleStarred(entryId: string): Promise<ActionResult> {
  const user = await requireUser();
  const entry = await db.entry.findFirst({ where: { id: entryId, userId: user.id }, select: { starred: true } });
  if (!entry) return { message: "That entry is no longer in your library", tone: "danger" };
  await db.entry.update({
    where: { id: entryId },
    data: { starred: !entry.starred, starredAt: entry.starred ? null : new Date() },
  });
  revalidatePath("/entries");
  revalidatePath(`/entries/${entryId}`);
  return {
    message: entry.starred ? "Star removed" : "Starred",
    undo: undoFor("star", [{ id: entryId, value: entry.starred }]),
  };
}

export async function updateEntryTitle(entryId: string, formData: FormData) {
  const user = await requireUser();
  const title = z.string().trim().min(1).max(1_000).parse(formData.get("title"));
  const result = await db.entry.updateMany({ where: { id: entryId, userId: user.id }, data: { title } });
  if (!result.count) throw new Error("Entry not found");
  revalidatePath("/entries");
  revalidatePath(`/entries/${entryId}`);
}

/** Bulk actions whose effect is an exact state flip, and so can be reversed. */
const undoableBulkActions: Partial<Record<(typeof bulkEntryActions)[number], "archive" | "star">> = {
  "toggle-read": "archive",
  archive: "archive",
  unarchive: "archive",
  "toggle-star": "star",
  star: "star",
  unstar: "star",
};

export async function bulkUpdateEntries(_state: ActionResult, formData: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const ids = formData.getAll("ids").map(String);
  // Refetching is slow and network-bound, so it is offered here but not in the
  // bulk API, and runs after the response.
  if (formData.get("action") === "refetch") return refetchSelectedEntries(user.id, ids);
  const action = z.enum(bulkEntryActions).parse(formData.get("action"));
  const tags = String(formData.get("tags") ?? "");

  // Read the prior state before mutating, so undo restores each entry to where
  // it actually was rather than to a single shared value.
  const kind = undoableBulkActions[action];
  const before = kind
    ? await db.entry.findMany({ where: { userId: user.id, id: { in: ids } }, select: { id: true, archived: true, starred: true } })
    : [];

  const count = await applyBulkEntryAction(user.id, ids, action, tags);
  revalidatePath("/entries");
  if (!count) return { message: "Nothing to update", tone: "danger" };
  return {
    message: `${bulkActionLabels[action]} ${pluralizeEntries(count)}`,
    undo: kind ? undoFor(kind, before.map((entry) => ({ id: entry.id, value: kind === "archive" ? entry.archived : entry.starred }))) : undefined,
  };
}

async function refetchSelectedEntries(userId: string, ids: string[]): Promise<ActionResult> {
  const owned = await ownedEntryIds(userId, ids);
  if (!owned.length) return { message: "Nothing to update", tone: "danger" };
  const started = startBulkRefetch(userId, owned, {
    schedule: (task) => after(task),
    onDone: (summary) => log("info", "entries.refetch.completed", summary),
  });
  if (!started) return { message: "Entries are already being fetched again. Try once that finishes.", tone: "danger" };
  return { message: `Fetching ${pluralizeEntries(owned.length)} again. Refresh in a minute to see the new copies.` };
}

const bulkActionLabels: Record<(typeof bulkEntryActions)[number], string> = {
  "toggle-read": "Switched read state on",
  "toggle-star": "Switched stars on",
  archive: "Archived",
  unarchive: "Moved back to unread",
  star: "Starred",
  unstar: "Removed stars from",
  tag: "Updated tags on",
  "add-tags": "Added tags to",
  "remove-tags": "Removed tags from",
  delete: "Deleted",
};

/**
 * Applies an undo token. Ownership is re-checked here because the token makes a
 * round trip through the browser, and the write is scoped to the signed-in user.
 */
export async function undoAction(token: unknown): Promise<ActionResult> {
  const user = await requireUser();
  const undo = parseUndoToken(token);
  if (!undo) return { message: "There is nothing left to undo", tone: "danger" };

  const now = new Date();
  const writes = undo.kind === "archive"
    ? [
        db.entry.updateMany({ where: { userId: user.id, id: { in: undo.on } }, data: { archived: true, archivedAt: now } }),
        db.entry.updateMany({ where: { userId: user.id, id: { in: undo.off } }, data: { archived: false, archivedAt: null } }),
      ]
    : [
        db.entry.updateMany({ where: { userId: user.id, id: { in: undo.on } }, data: { starred: true, starredAt: now } }),
        db.entry.updateMany({ where: { userId: user.id, id: { in: undo.off } }, data: { starred: false, starredAt: null } }),
      ];
  const results = await db.$transaction(writes);
  const restored = results.reduce((total, result) => total + result.count, 0);

  revalidatePath("/entries", "layout");
  return restored
    ? { message: `Restored ${pluralizeEntries(restored)}`, tone: "success" }
    : { message: "There is nothing left to undo", tone: "danger" };
}

export async function deleteEntry(entryId: string, formData?: FormData) {
  const user = await requireUser();
  await deleteEntriesWithMedia(user.id, { id: entryId });
  revalidatePath("/entries");
  redirect(libraryHref(readListParam(String(formData?.get("list") ?? ""))));
}

/**
 * A refetch replaces the saved copy only when the new fetch succeeds, so an
 * unreachable publisher leaves the reader intact with a toast, not an error page.
 */
export async function refetchEntry(entryId: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    const entry = await reloadEntry(user.id, entryId);
    revalidatePath("/entries");
    revalidatePath(`/entries/${entryId}`);
    return entry.isNotParsed
      ? { message: "Fetched again, but the full article could not be isolated", tone: "danger" }
      : { message: "Fetched a fresh copy", tone: "success" };
  } catch (error) {
    if (error instanceof EntryNotFoundError) return { message: "That entry is no longer in your library", tone: "danger" };
    if (error instanceof SavedCopyKeptError) return { message: `Kept your saved copy: ${error.message}`, tone: "danger" };
    if (error instanceof PageUnavailableError) return { message: `The article could not be fetched: the site answered HTTP ${error.status}`, tone: "danger" };
    return { message: `The article could not be fetched: ${fetchFailureReason(error)}`, tone: "danger" };
  }
}

function fetchFailureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  return message ? message.slice(0, 160) : "the publisher did not respond";
}

export async function addTag(entryId: string, formData: FormData) {
  const user = await requireUser();
  const labels = parseTags(String(formData.get("tags") ?? ""));
  const entry = await db.entry.findFirst({ where: { id: entryId, userId: user.id }, select: { id: true } });
  if (!entry || !labels.length) return;
  await db.entry.update({ where: { id: entryId }, data: { tags: { connectOrCreate: connectTags(user.id, labels) } } });
  revalidatePath(`/entries/${entryId}`);
}

export async function removeTag(entryId: string, tagId: string) {
  const user = await requireUser();
  const entry = await db.entry.findFirst({ where: { id: entryId, userId: user.id }, select: { id: true } });
  if (!entry) return;
  await db.entry.update({ where: { id: entryId }, data: { tags: { disconnect: { id: tagId } } } });
  revalidatePath(`/entries/${entryId}`);
}

export async function renameTag(tagId: string, formData: FormData) {
  const user = await requireUser();
  const label = z.string().trim().min(1).max(120).parse(formData.get("label"));
  const slug = tagSlug(label);
  const current = await db.tag.findFirst({ where: { id: tagId, userId: user.id }, include: { entries: { select: { id: true } } } });
  if (!current) throw new Error("Tag not found");
  if (current.slug === slug && current.label === label) return;
  const target = await db.tag.findUnique({ where: { userId_slug: { userId: user.id, slug } } });
  if (target && target.id !== current.id) {
    await db.$transaction([
      ...current.entries.map((entry) => db.entry.update({ where: { id: entry.id }, data: { tags: { connect: { id: target.id }, disconnect: { id: current.id } } } })),
      db.tag.delete({ where: { id: current.id } }),
    ]);
  } else {
    await db.tag.update({ where: { id: current.id }, data: { label, slug } });
  }
  revalidatePath("/entries");
  revalidatePath("/entries/settings");
}

export async function deleteTag(tagId: string) {
  const user = await requireUser();
  await db.tag.deleteMany({ where: { id: tagId, userId: user.id } });
  revalidatePath("/entries");
  revalidatePath("/entries/settings");
}

export async function addAnnotation(entryId: string, formData: FormData) {
  const user = await requireUser();
  const input = z.object({ text: z.string().trim().min(1).max(10_000), quote: z.string().trim().max(10_000) }).parse({
    text: formData.get("text"),
    quote: formData.get("quote") ?? "",
  });
  const entry = await db.entry.findFirst({ where: { id: entryId, userId: user.id }, select: { id: true, content: true } });
  if (!entry) return;
  // A typed quote is highlighted when it is in the article; otherwise the note keeps it as written.
  await createAnnotation(user.id, entry, { ...input, color: "yellow" }, { strict: false });
  revalidatePath(`/entries/${entryId}`);
}

export async function updateAnnotation(entryId: string, annotationId: string, formData: FormData) {
  const user = await requireUser();
  const text = z.string().trim().min(1).max(10_000).safeParse(formData.get("text"));
  if (!text.success) return;
  await db.annotation.updateMany({ where: { id: annotationId, entryId, userId: user.id }, data: { text: text.data } });
  revalidatePath(`/entries/${entryId}`);
}

export async function deleteAnnotation(entryId: string, annotationId: string) {
  const user = await requireUser();
  await deleteAnnotations(user.id, { id: annotationId, entryId });
  revalidatePath(`/entries/${entryId}`);
}

export async function toggleShare(entryId: string) {
  const user = await requireUser();
  const entry = await db.entry.findFirst({ where: { id: entryId, userId: user.id }, select: { shareNonce: true } });
  if (!entry) return;
  await db.entry.update({
    where: { id: entryId },
    data: entry.shareNonce
      ? { shareNonce: null, shareTokenHash: null, sharedAt: null }
      : { ...newShare(entryId), sharedAt: new Date() },
  });
  revalidatePath(`/entries/${entryId}`);
}

export async function updatePreferences(formData: FormData) {
  const user = await requireUser();
  const values = Object.fromEntries(formData);
  const parsed = z.object({
    itemsPerPage: z.coerce.number().int().min(5).max(100),
    readingSpeed: z.coerce.number().min(50).max(1_000),
    language: z.string().trim().min(2).max(20),
    theme: z.enum(themes),
    font: z.enum(readerFonts),
    fontSize: z.coerce.number().min(0.75).max(2),
    lineHeight: z.coerce.number().min(1.2).max(2.5),
    maxWidth: z.coerce.number().int().min(480).max(1_400),
    afterArchive: z.enum(afterArchiveChoices).catch("stay"),
  }).parse(values);
  const presentation = {
    actionMarkAsRead: formData.get("actionMarkAsRead") === "1",
    listMode: formData.get("listMode") === "1",
    libraryLayout: parseLibraryLayout(formData.get("libraryLayout")),
    displayThumbnails: formData.get("displayThumbnails") === "1",
    keyboardShortcuts: formData.get("keyboardShortcuts") === "1",
    customCss: sanitizeReaderCss(String(formData.get("customCss") ?? "")),
    letterSpacing: parseLetterSpacing(formData.get("letterSpacing")),
    readerTint: parseReaderTint(formData.get("readerTint")),
    translationLanguage: normalizeLanguage(formData.get("translationLanguage")),
  };
  await db.userPreference.upsert({ where: { userId: user.id }, create: { userId: user.id, ...parsed, ...presentation }, update: { ...parsed, ...presentation } });
  await writeThemeCookie(parsed.theme);
  revalidatePath("/entries/settings");
}

/** The reader's usage-metrics switch; turning it off also deletes their recorded events. */
export async function saveUsageMetrics(_state: ActionResult, formData: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const enabled = formData.get("usageMetrics") === "1";
  await setUsageMetrics(user.id, enabled);
  revalidatePath("/entries/settings");
  return { message: enabled ? "Usage metrics are on" : "Usage metrics are off and your recorded events were deleted", tone: "success" };
}

/** The Markdown template for highlight exports; an empty or default template stores nothing. */
export async function saveAnnotationTemplate(_state: ActionResult, formData: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const reset = formData.get("intent") === "reset";
  const template = reset ? "" : String(formData.get("template") ?? "").replace(/\r\n?/g, "\n");
  const problems = template.trim() ? templateProblems(template) : [];
  if (problems.length) return { message: problems.join(". "), tone: "danger" };
  const annotationTemplate = template.trim() && template !== defaultAnnotationTemplate ? template : null;
  await db.userPreference.upsert({ where: { userId: user.id }, create: { userId: user.id, annotationTemplate }, update: { annotationTemplate } });
  revalidatePath("/entries/settings");
  return { message: annotationTemplate ? "Export template saved" : "Export template reset to the default", tone: "success" };
}

/** The library's list/grid switch, which re-renders the list it was used on. */
export async function saveLibraryLayout(formData: FormData) {
  const user = await requireUser();
  const libraryLayout = parseLibraryLayout(formData.get("layout"));
  await db.userPreference.upsert({ where: { userId: user.id }, create: { userId: user.id, libraryLayout }, update: { libraryLayout } });
  revalidatePath("/entries");
}

/**
 * The quick switcher in the app shell. Separate from `updatePreferences` so a
 * theme change never has to round-trip the whole preferences form.
 */
export async function saveTheme(value: unknown) {
  const user = await requireUser();
  const theme = parseTheme(value);
  await db.userPreference.upsert({ where: { userId: user.id }, create: { userId: user.id, theme }, update: { theme } });
  await writeThemeCookie(theme);
  revalidatePath("/", "layout");
}

/**
 * Readable by the root layout so the palette is committed server-side. It
 * carries no identity, so it is deliberately not httpOnly: the client toggle
 * and the pre-paint bootstrap script both need to see it.
 */
async function writeThemeCookie(theme: Theme) {
  (await cookies()).set(THEME_COOKIE, theme, {
    httpOnly: false,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
}

export type FeedTokenState = { token?: string };

/** Creates or replaces the private feed token. It is returned this once; only its hash is kept. */
export async function rotateFeedToken(): Promise<FeedTokenState> {
  const user = await requireUser();
  const token = await issueFeedToken(user.id);
  revalidatePath("/entries/settings");
  return { token };
}

export async function revokeFeedToken() {
  const user = await requireUser();
  await db.$transaction([
    db.userPreference.updateMany({ where: { userId: user.id }, data: { feedTokenHash: null } }),
    // The images in what feed readers already fetched stop opening too.
    db.user.update({ where: { id: user.id }, data: { mediaLinkVersion: { increment: 1 } } }),
  ]);
  revalidatePath("/entries/settings");
}

export async function updateFeedLimit(formData: FormData) {
  const user = await requireUser();
  const feedLimit = z.coerce.number().int().min(1).max(1_000).parse(formData.get("feedLimit"));
  await db.userPreference.upsert({ where: { userId: user.id }, create: { userId: user.id, feedLimit }, update: { feedLimit } });
  revalidatePath("/entries/settings");
}

export type TokenState = { token?: string; connectQr?: string; error?: string };

export async function createApiToken(_state: TokenState, formData: FormData): Promise<TokenState> {
  const user = await requireUser();
  const name = z.string().trim().min(1).max(100).safeParse(formData.get("name"));
  if (!name.success) return { error: "Give this token a short name." };
  const scope = z.enum(apiTokenScopes).catch("write").parse(formData.get("scope") ?? "write");
  const lifetime = Number(formData.get("expiresInDays"));
  const expiresInDays = apiTokenLifetimes.find((days) => days === lifetime) ?? null;
  const token = await issueApiToken(user.id, name.data, { scope, expiresInDays });
  revalidatePath("/entries/settings");
  return { token, connectQr: await appConnectionQr(token) };
}

/**
 * A QR code the Android and iOS apps understand: wallaby://connect?url=…&token=…. The
 * address is the configured public origin, never one taken from the request.
 * It is shown once, beside the token it encodes.
 */
async function appConnectionQr(token: string): Promise<string | undefined> {
  const origin = process.env.AUTH_URL?.trim();
  if (!origin) return undefined;
  const link = `wallaby://connect?url=${encodeURIComponent(new URL(origin).origin)}&token=${encodeURIComponent(token)}`;
  return QRCode.toDataURL(link, { errorCorrectionLevel: "M", margin: 1, width: 200 });
}

export async function revokeApiToken(tokenId: string) {
  const user = await requireUser();
  await db.apiToken.deleteMany({ where: { id: tokenId, userId: user.id } });
  revalidatePath("/entries/settings");
}

export async function saveSiteCredential(formData: FormData) {
  const user = await requireUser();
  if (!isCredentialEncryptionConfigured()) throw new Error("Site credential encryption is not configured");
  const parsed = z.object({
    host: z.string().trim().min(3).max(255),
    username: z.string().min(1).max(1_000),
    password: z.string().min(1).max(10_000),
  }).parse(Object.fromEntries(formData));
  await upsertSiteCredential(user.id, parsed.host, parsed.username, parsed.password);
  revalidatePath("/entries/settings");
}

export async function deleteSiteCredential(credentialId: string) {
  const user = await requireUser();
  await db.siteCredential.deleteMany({ where: { id: credentialId, userId: user.id } });
  revalidatePath("/entries/settings");
}

export async function runImport(formData: FormData) {
  const user = await requireUser();
  const source = z.enum(importSources).parse(formData.get("source"));
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) throw new Error("Choose a non-empty import file");
  if (file.size > 20 * 1024 * 1024) throw new Error("Import files are limited to 20 MB");
  await enqueueImportFile(user.id, source, file.name, await file.text());
  revalidatePath("/entries");
  revalidatePath("/entries/import");
}

/** "Run now": the worker takes this import next, rather than the web request running all of it. */
export async function processQueuedImport(jobId: string) {
  const user = await requireUser();
  const job = await db.importJob.findFirst({ where: { id: jobId, userId: user.id }, select: { id: true } });
  if (!job) throw new Error("Import job not found");
  await expediteImportJob(user.id, job.id);
  revalidatePath("/entries/import");
}

export async function saveTaggingRule(formData: FormData) {
  const user = await requireUser();
  const parsed = z.object({ rule: z.string().trim().min(1).max(2_000), tags: z.string().trim().min(1).max(2_000) }).parse(Object.fromEntries(formData));
  validateTaggingRule(parsed.rule);
  const tags = parseTags(parsed.tags).map((tag) => tag.toLowerCase());
  if (!tags.length) throw new Error("Add at least one tag");
  await db.taggingRule.create({ data: { userId: user.id, rule: parsed.rule, tags } });
  revalidatePath("/entries/settings");
}

export async function updateTaggingRule(ruleId: string, formData: FormData) {
  const user = await requireUser();
  const parsed = z.object({ rule: z.string().trim().min(1).max(2_000), tags: z.string().trim().min(1).max(2_000) }).parse(Object.fromEntries(formData));
  validateTaggingRule(parsed.rule);
  const tags = parseTags(parsed.tags).map((tag) => tag.toLowerCase());
  if (!tags.length) throw new Error("Add at least one tag");
  const result = await db.taggingRule.updateMany({ where: { id: ruleId, userId: user.id }, data: { rule: parsed.rule, tags } });
  if (!result.count) throw new Error("Tagging rule not found");
  revalidatePath("/entries/settings");
}

export async function deleteTaggingRule(ruleId: string) {
  const user = await requireUser();
  await db.taggingRule.deleteMany({ where: { id: ruleId, userId: user.id } });
  revalidatePath("/entries/settings");
}

export async function resetTaggingRules() {
  const user = await requireUser();
  await db.taggingRule.deleteMany({ where: { userId: user.id } });
  revalidatePath("/entries/settings");
}

export async function importTaggingRules(formData: FormData) {
  const user = await requireUser();
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) throw new Error("Choose a non-empty tagging-rule JSON file");
  if (file.size > 1_000_000) throw new Error("Tagging-rule imports are limited to 1 MB");
  let decoded: unknown;
  try { decoded = JSON.parse(await file.text()); }
  catch { throw new Error("The tagging-rule file is not valid JSON"); }
  const rules = parseTaggingRuleImport(decoded);
  await db.$transaction(rules.map((rule) => db.taggingRule.create({ data: { userId: user.id, ...rule } })));
  revalidatePath("/entries/settings");
}

export async function runTaggingRules() {
  const user = await requireUser();
  await applyTaggingRulesToAll(user.id);
  revalidatePath("/entries");
  revalidatePath("/entries/settings");
}

export async function saveIgnoreOriginRule(formData: FormData) {
  const user = await requireUser();
  const rule = z.string().trim().min(1).max(255).parse(formData.get("rule"));
  validateIgnoreOriginRule(rule);
  await db.ignoreOriginRule.create({ data: { userId: user.id, rule } });
  revalidatePath("/entries/settings");
}

export async function updateIgnoreOriginRule(ruleId: string, formData: FormData) {
  const user = await requireUser();
  const rule = z.string().trim().min(1).max(255).parse(formData.get("rule"));
  validateIgnoreOriginRule(rule);
  const result = await db.ignoreOriginRule.updateMany({ where: { id: ruleId, userId: user.id }, data: { rule } });
  if (!result.count) throw new Error("Ignore-origin rule not found");
  revalidatePath("/entries/settings");
}

export async function deleteIgnoreOriginRule(ruleId: string) {
  const user = await requireUser();
  await db.ignoreOriginRule.deleteMany({ where: { id: ruleId, userId: user.id } });
  revalidatePath("/entries/settings");
}

export async function updateProfile(_state: AccountActionState, formData: FormData): Promise<AccountActionState> {
  const user = await requireUser();
  const parsed = z.object({
    name: z.string().trim().min(1).max(100),
    username: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._-]{2,49}$/),
    email: z.string().trim().toLowerCase().email().max(320),
    currentPassword: z.string().min(1).max(200),
  }).safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Use a valid name, email, and 3–50 character username." };
  const passwordError = await currentPasswordError(user.id, parsed.data.currentPassword);
  if (passwordError) return { error: passwordError };
  const conflict = await db.user.findFirst({
    where: { id: { not: user.id }, OR: [{ username: parsed.data.username }, { email: parsed.data.email }] },
    select: { username: true, email: true },
  });
  if (conflict) return { error: conflict.username === parsed.data.username ? "That username is already in use." : "That email is already in use." };
  await db.user.update({ where: { id: user.id }, data: { name: parsed.data.name, username: parsed.data.username, email: parsed.data.email } });
  revalidatePath("/entries", "layout");
  revalidatePath("/entries/settings");
  return { message: "Profile updated." };
}

export async function changePassword(_state: AccountActionState, formData: FormData): Promise<AccountActionState> {
  const user = await requireUser();
  const parsed = z.object({
    currentPassword: z.string().min(1).max(200),
    newPassword: z.string().max(200),
    confirmPassword: z.string().max(200),
  }).safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Enter your current password and a new password of at most 72 bytes." };
  const weak = passwordIssue(parsed.data.newPassword);
  if (weak) return { error: weak };
  if (parsed.data.newPassword !== parsed.data.confirmPassword) return { error: "The new passwords do not match." };
  const passwordError = await currentPasswordError(user.id, parsed.data.currentPassword);
  if (passwordError) return { error: passwordError };
  if (parsed.data.newPassword === parsed.data.currentPassword) return { error: "Choose a password different from the current one." };
  await db.$transaction([
    db.user.update({ where: { id: user.id }, data: { passwordHash: await hash(parsed.data.newPassword, 12), sessionVersion: { increment: 1 } } }),
    ...signInRevocations(db, user.id, { recovery: false }),
  ]);
  await signOut({ redirectTo: "/auth/signin" });
  return {};
}

export async function resetAccountData(_state: AccountActionState, formData: FormData): Promise<AccountActionState> {
  const user = await requireUser();
  const parsed = z.object({
    scope: z.enum(["annotations", "tags", "archived", "entries", "tagging-rules"]),
    currentPassword: z.string().min(1).max(200),
  }).safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Choose a reset scope and enter the current password." };
  const passwordError = await currentPasswordError(user.id, parsed.data.currentPassword);
  if (passwordError) return { error: passwordError };
  if (parsed.data.scope === "annotations") await deleteAnnotations(user.id, {});
  if (parsed.data.scope === "tags") await db.tag.deleteMany({ where: { userId: user.id } });
  if (parsed.data.scope === "tagging-rules") await db.taggingRule.deleteMany({ where: { userId: user.id } });
  if (parsed.data.scope === "archived") {
    await deleteEntriesWithMedia(user.id, { archived: true });
    await db.tag.deleteMany({ where: { userId: user.id, entries: { none: {} } } });
  }
  if (parsed.data.scope === "entries") {
    await deleteEntriesWithMedia(user.id, {});
    await db.tag.deleteMany({ where: { userId: user.id } });
  }
  revalidatePath("/entries", "layout");
  revalidatePath("/entries/settings");
  return { message: `${parsed.data.scope} reset completed.` };
}

export async function deleteAccount(_state: AccountActionState, formData: FormData): Promise<AccountActionState> {
  const user = await requireUser();
  const parsed = z.object({ username: z.string().trim(), currentPassword: z.string().min(1).max(200) }).safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Enter the username and current password." };
  const account = await db.user.findUnique({ where: { id: user.id }, select: { username: true, role: true } });
  if (!account || parsed.data.username !== account.username) return { error: "The username or current password is incorrect." };
  const passwordCheck = await verifyCurrentPassword(user.id, parsed.data.currentPassword);
  if (passwordCheck === "limited") return { error: tooManyPasswordAttempts };
  if (passwordCheck !== "valid") return { error: "The username or current password is incorrect." };
  if (account.role === "ADMIN" && await db.user.count({ where: { role: "ADMIN" } }) <= 1) {
    return { error: "You are the only administrator. Make another account an administrator before deleting this one." };
  }
  await db.user.delete({ where: { id: user.id } });
  await removeUserMediaDirectory(user.id).catch(() => undefined);
  await signOut({ redirectTo: "/auth/signin" });
  return {};
}

const tooManyPasswordAttempts = "Too many incorrect passwords. Wait 15 minutes and try again.";

/** Null when [password] is the account's current one; otherwise what to tell the user. Throttled with sign-in. */
async function currentPasswordError(userId: string, password: string): Promise<string | null> {
  const result = await verifyCurrentPassword(userId, password);
  return result === "valid" ? null : result === "limited" ? tooManyPasswordAttempts : "The current password is incorrect.";
}

export async function beginTotpTwoFactorSetup(_state: TwoFactorActionState, formData: FormData): Promise<TwoFactorActionState> {
  const user = await requireUser();
  const password = z.string().min(1).max(200).safeParse(formData.get("currentPassword"));
  if (!password.success) return { error: "The current password is incorrect." };
  const passwordError = await currentPasswordError(user.id, password.data);
  if (passwordError) return { error: passwordError };
  if (!isTwoFactorEncryptionConfigured()) return { error: "Two-factor secret encryption is not configured on this instance." };
  try {
    const setup = await createTotpSetup(user.id);
    return { ...setup, message: "Scan the QR code, save every recovery code, then confirm a current six-digit code." };
  } catch {
    return { error: "Authenticator setup could not be started." };
  }
}

export async function confirmTotpTwoFactorSetup(_state: TwoFactorActionState, formData: FormData): Promise<TwoFactorActionState> {
  const user = await requireUser();
  const code = z.string().trim().min(1).max(16).safeParse(formData.get("code"));
  if (!code.success) return { error: "Enter the six-digit code from your authenticator app." };
  const result = await confirmTotpSetup(user.id, code.data);
  if (!result.ok) return { error: result.error };
  const cookieStore = await cookies();
  cookieStore.delete(TRUSTED_DEVICE_COOKIE);
  cookieStore.delete(TWO_FACTOR_CHALLENGE_COOKIE);
  await signOut({ redirectTo: "/auth/signin" });
  return {};
}

export async function beginEmailTwoFactorSetup(_state: TwoFactorActionState, formData: FormData): Promise<TwoFactorActionState> {
  const user = await requireUser();
  const password = z.string().min(1).max(200).safeParse(formData.get("currentPassword"));
  if (!password.success) return { error: "The current password is incorrect." };
  const passwordError = await currentPasswordError(user.id, password.data);
  if (passwordError) return { error: passwordError };
  if (!isTwoFactorEmailConfigured()) return { error: "Email code delivery is not configured on this instance." };
  try {
    await createEmailSetup(user.id);
    return { awaitingEmailCode: true, message: "A six-digit verification code was sent to your email address." };
  } catch (error) {
    if (error instanceof TwoFactorRateLimitedError) return { error: error.message };
    return { error: "The verification email could not be delivered." };
  }
}

export async function confirmEmailTwoFactorSetup(_state: TwoFactorActionState, formData: FormData): Promise<TwoFactorActionState> {
  const user = await requireUser();
  const code = z.string().trim().regex(/^\d{6}$/).safeParse(formData.get("code"));
  if (!code.success) return { error: "Enter the six-digit code from the verification email." };
  const result = await confirmEmailSetup(user.id, code.data);
  if (!result.ok) return { error: result.error };
  const cookieStore = await cookies();
  cookieStore.delete(TRUSTED_DEVICE_COOKIE);
  cookieStore.delete(TWO_FACTOR_CHALLENGE_COOKIE);
  await signOut({ redirectTo: "/auth/signin" });
  return {};
}

export async function disableTwoFactorAuthentication(_state: TwoFactorActionState, formData: FormData): Promise<TwoFactorActionState> {
  const user = await requireUser();
  const password = z.string().min(1).max(200).safeParse(formData.get("currentPassword"));
  if (!password.success) return { error: "The current password is incorrect." };
  const passwordError = await currentPasswordError(user.id, password.data);
  if (passwordError) return { error: passwordError };
  await disableTwoFactorForUser(user.id);
  const cookieStore = await cookies();
  cookieStore.delete(TRUSTED_DEVICE_COOKIE);
  cookieStore.delete(TWO_FACTOR_CHALLENGE_COOKIE);
  await signOut({ redirectTo: "/auth/signin" });
  return {};
}

export async function regenerateTwoFactorRecoveryCodes(_state: TwoFactorActionState, formData: FormData): Promise<TwoFactorActionState> {
  const user = await requireUser();
  const password = z.string().min(1).max(200).safeParse(formData.get("currentPassword"));
  if (!password.success) return { error: "The current password is incorrect." };
  const passwordError = await currentPasswordError(user.id, password.data);
  if (passwordError) return { error: passwordError };
  try {
    const recoveryCodes = await regenerateRecoveryCodes(user.id);
    return { recoveryCodes, message: "Previous recovery codes were revoked. Store this replacement list now." };
  } catch {
    return { error: "Recovery codes could not be regenerated." };
  }
}

export async function revokeTwoFactorTrustedDevices(): Promise<void> {
  const user = await requireUser();
  await revokeTrustedDevices(user.id);
  (await cookies()).delete(TRUSTED_DEVICE_COOKIE);
  revalidatePath("/entries/settings");
}

/** A password an administrator sets, under the same rule as everyone else's. */
const strongPassword = z.string().superRefine((value, context) => {
  const issue = passwordIssue(value);
  if (issue) context.addIssue({ code: "custom", message: issue });
});

export async function createManagedUser(formData: FormData) {
  await requireAdmin();
  const parsed = managedUserSchema.extend({ password: strongPassword }).parse(Object.fromEntries(formData));
  await assertAvailableIdentity(parsed.username, parsed.email);
  await db.user.create({ data: {
    name: parsed.name,
    username: parsed.username,
    email: parsed.email,
    role: parsed.role,
    passwordHash: await hash(parsed.password, 12),
    preference: { create: {} },
  } });
  revalidatePath("/entries/admin");
}

export async function updateManagedUser(userId: string, formData: FormData) {
  await requireAdmin();
  const parsed = managedUserSchema.parse(Object.fromEntries(formData));
  const target = await db.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (!target) throw new Error("User not found");
  if (target.role === "ADMIN" && parsed.role !== "ADMIN" && await db.user.count({ where: { role: "ADMIN" } }) <= 1) throw new Error("The final administrator cannot be demoted");
  await assertAvailableIdentity(parsed.username, parsed.email, userId);
  await db.user.update({ where: { id: userId }, data: { name: parsed.name, username: parsed.username, email: parsed.email, role: parsed.role } });
  revalidatePath("/entries", "layout");
  revalidatePath("/entries/admin");
}

export async function resetManagedUserPassword(userId: string, formData: FormData) {
  await requireAdmin();
  const password = strongPassword.parse(formData.get("password"));
  await db.$transaction([
    db.user.update({ where: { id: userId }, data: { passwordHash: await hash(password, 12), sessionVersion: { increment: 1 } } }),
    ...signInRevocations(db, userId, { recovery: true }),
  ]);
  revalidatePath("/entries/admin");
}

export async function updateImageDownloadSettings(formData: FormData) {
  await requireAdmin();
  const parsed = z.object({
    imageMaxCount: z.coerce.number().int().min(1).max(100),
    imageMaxMb: z.coerce.number().min(0.1).max(20),
    imageEntryMaxMb: z.coerce.number().min(1).max(200),
    imageUserMaxMb: z.coerce.number().min(10).max(2_000),
  }).parse(Object.fromEntries(formData));
  await db.instanceConfiguration.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      downloadImagesEnabled: formData.get("downloadImagesEnabled") === "1",
      imageMaxCount: parsed.imageMaxCount,
      imageMaxBytes: Math.round(parsed.imageMaxMb * 1_000_000),
      imageEntryMaxBytes: Math.round(parsed.imageEntryMaxMb * 1_000_000),
      imageUserMaxBytes: Math.round(parsed.imageUserMaxMb * 1_000_000),
    },
    update: {
      downloadImagesEnabled: formData.get("downloadImagesEnabled") === "1",
      imageMaxCount: parsed.imageMaxCount,
      imageMaxBytes: Math.round(parsed.imageMaxMb * 1_000_000),
      imageEntryMaxBytes: Math.round(parsed.imageEntryMaxMb * 1_000_000),
      imageUserMaxBytes: Math.round(parsed.imageUserMaxMb * 1_000_000),
    },
  });
  revalidatePath("/entries/admin");
}

export async function deleteManagedUser(userId: string) {
  const admin = await requireAdmin();
  if (admin.id === userId) throw new Error("Delete your own account from personal settings");
  const target = await db.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (!target) return;
  if (target.role === "ADMIN" && await db.user.count({ where: { role: "ADMIN" } }) <= 1) throw new Error("The final administrator cannot be deleted");
  await db.user.delete({ where: { id: userId } });
  await removeUserMediaDirectory(userId).catch(() => undefined);
  revalidatePath("/entries/admin");
}

export async function createInstanceOriginRule(formData: FormData) {
  await requireAdmin();
  const rule = z.string().trim().min(1).max(255).parse(formData.get("rule"));
  validateIgnoreOriginRule(rule);
  await db.ignoreOriginInstanceRule.create({ data: { rule } });
  revalidatePath("/entries/admin");
}

export async function updateInstanceOriginRule(ruleId: string, formData: FormData) {
  await requireAdmin();
  const rule = z.string().trim().min(1).max(255).parse(formData.get("rule"));
  validateIgnoreOriginRule(rule);
  await db.ignoreOriginInstanceRule.update({ where: { id: ruleId }, data: { rule } });
  revalidatePath("/entries/admin");
}

export async function deleteInstanceOriginRule(ruleId: string) {
  await requireAdmin();
  await db.ignoreOriginInstanceRule.deleteMany({ where: { id: ruleId } });
  revalidatePath("/entries/admin");
}

const managedUserSchema = z.object({
  name: z.string().trim().min(1).max(100),
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._-]{2,49}$/),
  email: z.string().trim().toLowerCase().email().max(320),
  role: z.enum(["USER", "ADMIN"]),
});

async function assertAvailableIdentity(username: string, email: string, excludedId?: string) {
  const conflict = await db.user.findFirst({
    where: { id: excludedId ? { not: excludedId } : undefined, OR: [{ username }, { email }] },
    select: { username: true },
  });
  if (conflict) throw new Error(conflict.username === username ? "That username is already in use" : "That email is already in use");
}

function secureCookie(lifetime: { maxAge?: number; expires?: Date }) {
  return {
    ...lifetime,
    httpOnly: true,
    sameSite: "strict" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    priority: "high" as const,
  };
}

