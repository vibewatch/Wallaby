"use client";

import { LoaderCircle } from "lucide-react";
import { useActionState } from "react";

import { checkNewsletterInboxNow, removeNewsletterInbox, saveNewsletterInboxSettings } from "@/lib/newsletter-actions";
import type { serializeInbox } from "@/lib/newsletters/inbox";

type Inbox = ReturnType<typeof serializeInbox>;

function when(value: string): string {
  return new Date(value).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Settings for the newsletter mailbox: a dedicated address the reader subscribes newsletters to.
 * The password field is never filled in; leaving it empty keeps the saved one.
 */
export function NewsletterInboxSettings({ inbox, encryptionReady }: { inbox: Inbox | null; encryptionReady: boolean }) {
  const [saved, save, saving] = useActionState(saveNewsletterInboxSettings, null);
  const [checked, check, checking] = useActionState(checkNewsletterInboxNow, null);
  if (!encryptionReady) return <div className="settings-content"><p className="settings-warning">Set a valid 32-byte `SITE_CREDENTIALS_KEY` before connecting a mailbox.</p></div>;
  const status = checked ?? saved;
  return (
    <div className="settings-content">
      {inbox ? (
        <p className={inbox.error ? "settings-warning" : "rule-help"} role="status">
          {inbox.error
            ? `The last check failed: ${inbox.error}. Wallaby tries again ${when(inbox.nextCheckAt)}.`
            : inbox.lastCheckedAt ? `Last checked ${when(inbox.lastCheckedAt)}. Newsletters are moved to “${inbox.importedFolder}” once saved.` : "Waiting for the first check."}
        </p>
      ) : null}
      <form action={save} className="settings-form newsletter-form">
        <label><span>IMAP server</span><input name="host" required placeholder="imap.example.com" defaultValue={inbox?.host} autoComplete="off" /></label>
        <label><span>Port</span><input name="port" type="number" min="1" max="65535" required defaultValue={inbox?.port ?? 993} /></label>
        <label className="settings-toggle"><input type="checkbox" name="tls" value="1" defaultChecked={inbox?.tls ?? true} /><span>Connect with TLS (port 993); without it, Wallaby still upgrades with STARTTLS when the server offers it</span></label>
        <label><span>Username</span><input name="username" required autoComplete="off" defaultValue={inbox?.username} /></label>
        <label><span>Password</span><input name="password" type="password" autoComplete="new-password" required={!inbox} placeholder={inbox ? "Saved; type a new one to change it" : ""} /></label>
        <label><span>Move imported mail to</span><input name="importedFolder" defaultValue={inbox?.importedFolder ?? "Imported"} /></label>
        <label><span>Only from these senders (optional)</span><input name="allowedSenders" placeholder="news@example.com, substack.com" defaultValue={inbox?.allowedSenders.join(", ")} /></label>
        <label><span>Tags for newsletters</span><input name="tags" placeholder="newsletter" defaultValue={inbox?.tags.join(", ")} /></label>
        <button className="primary-button" disabled={saving}>{saving ? "Saving…" : inbox ? "Save mailbox" : "Connect mailbox"}</button>
      </form>
      {inbox ? <div className="inline-actions">
        <form action={check}><button className="secondary-button" disabled={checking}>{checking ? <><LoaderCircle size={13} className="spin" aria-hidden /> Checking…</> : "Check now"}</button></form>
        <form action={removeNewsletterInbox}><button className="text-danger">Disconnect</button></form>
      </div> : null}
      {status?.error ? <p className="form-error" role="alert">{status.error}</p> : null}
      {status?.message ? <p className="saved-notice" role="status">{status.message}</p> : null}
      <p className="rule-help">Use a mailbox only for newsletters: everything in its inbox from an allowed sender is saved. Tracking pixels and unsubscribe footers are removed; attachments are ignored. The sender becomes the entry&apos;s source, so tagging rules can match it, for example <code>domainName = &quot;news@example.com&quot;</code>.</p>
    </div>
  );
}
