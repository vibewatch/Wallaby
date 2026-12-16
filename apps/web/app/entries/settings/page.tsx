import { Braces, ChartNoAxesColumn, Download, Headphones, Highlighter, KeyRound, LockKeyhole, LogOut, Mail, Newspaper, Play, Route, Rss, Save, SlidersHorizontal, Sparkles, Tags, Trash2, Upload } from "lucide-react";
import type { Metadata } from "next";

import Link from "@/components/link";

import { AccountSettings } from "@/components/account-settings";
import { ActionForm } from "@/components/action-form";
import { CreateTokenForm } from "@/components/create-token-form";
import { FeedTokenControls } from "@/components/feed-token-controls";
import { FeedSubscriptions } from "@/components/feed-subscriptions";
import { NewsletterInboxSettings } from "@/components/newsletter-inbox-settings";
import { ListeningSettings } from "@/components/listening/listening-settings";
import { TwoFactorSettings } from "@/components/two-factor-settings";
import { defaultAnnotationTemplate, templatePlaceholders } from "@/lib/annotation-markdown";
import { deleteIgnoreOriginRule, deleteSiteCredential, deleteTag, deleteTaggingRule, importTaggingRules, renameTag, resetTaggingRules, revokeApiToken, runTaggingRules, saveAnnotationTemplate, saveUsageMetrics, saveIgnoreOriginRule, saveSiteCredential, saveTaggingRule, signOutEverywhere, updateFeedLimit, updateIgnoreOriginRule, updatePreferences, updateTaggingRule } from "@/lib/actions";
import { requireUser } from "@/lib/auth-user";
import { planState } from "@/lib/billing/entitlements";
import { db } from "@/lib/db";
import { serializeFeed } from "@/lib/feeds/subscriptions";
import { serializeInbox } from "@/lib/newsletters/inbox";
import { isCredentialEncryptionConfigured } from "@/lib/secret-box";
import { readPreferences } from "@/lib/user-preferences";
import { isTwoFactorEmailConfigured, isTwoFactorEncryptionConfigured, isTwoFactorMethod } from "@/lib/two-factor";
import { languageName, translationLanguage, translationLanguageChoices } from "@/lib/translation-language";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const user = await requireUser();
  const [preference, tokens, profile, siteCredentials, taggingRules, libraryTags, ignoreOriginRules, trustedDeviceCount, recoveryCodeCount, plan] = await Promise.all([
    db.userPreference.upsert({ where: { userId: user.id }, create: { userId: user.id }, update: {} }),
    db.apiToken.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" } }),
    db.user.findUniqueOrThrow({ where: { id: user.id }, select: { name: true, username: true, email: true, twoFactorMethod: true } }),
    db.siteCredential.findMany({ where: { userId: user.id }, orderBy: { host: "asc" } }),
    db.taggingRule.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } }),
    db.tag.findMany({ where: { userId: user.id }, include: { _count: { select: { entries: true } } }, orderBy: { label: "asc" } }),
    db.ignoreOriginRule.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } }),
    db.trustedDevice.count({ where: { userId: user.id, expiresAt: { gt: new Date() } } }),
    db.recoveryCode.count({ where: { userId: user.id } }),
    planState(user.id),
  ]);
  const [feedSubscriptions, newsletterInbox] = await Promise.all([
    db.feedSubscription.findMany({ where: { userId: user.id }, orderBy: [{ title: "asc" }, { createdAt: "asc" }] }),
    db.newsletterInbox.findUnique({ where: { userId: user.id } }),
  ]);
  const credentialEncryptionReady = isCredentialEncryptionConfigured();
  const twoFactorMethod = isTwoFactorMethod(profile.twoFactorMethod) ? profile.twoFactorMethod : "NONE";

  return (
    <div className="settings-page">
      <header className="settings-header"><p className="eyebrow">Personalize Wallaby</p><h1>Settings</h1><p>Make your library feel like your own reading room.</p></header>
      <AccountSettings profile={profile} />
      <TwoFactorSettings method={twoFactorMethod} email={profile.email} encryptionReady={isTwoFactorEncryptionConfigured()} emailReady={isTwoFactorEmailConfigured()} recoveryCodeCount={recoveryCodeCount} trustedDeviceCount={trustedDeviceCount} />
      <section className="settings-section" id="sessions">
        <div className="settings-label"><LogOut size={18} /><div><h2>Signed-in browsers</h2><p>Each browser stays signed in for a week after it was last used.</p></div></div>
        <div className="settings-content">
          <p className="rule-help">Signing out everywhere ends every browser session, this one included, and cancels image links already handed out. Connected apps such as the phone apps and the browser companion stay connected; revoke them under API access.</p>
          <form action={signOutEverywhere}><button className="secondary-button">Sign out of all browsers</button></form>
        </div>
      </section>
      <section className="settings-section" id="plan">
        <div className="settings-label"><Sparkles size={18} /><div><h2>Plan</h2><p>Wallaby Studio: summaries, questions, notebooks, and listening.</p></div></div>
        <div className="settings-content">
          <p><strong>{plan.plan.name}</strong>{plan.plan.monthlyCredits ? ` · ${plan.creditsLeft.toLocaleString("en")} of ${plan.plan.monthlyCredits.toLocaleString("en")} credits left until ${plan.periodEnd.toLocaleDateString("en", { dateStyle: "medium" })}` : " · Studio features are not included"}</p>
          <Link href="/entries/plans" className="secondary-button">{plan.plan.id === "free" ? "See plans" : "Plan and billing"}</Link>
        </div>
      </section>
      <section className="settings-section" id="reading">
        <div className="settings-label"><SlidersHorizontal size={18} /><div><h2>Reading & library</h2><p>Pagination, language, and reader typography.</p></div></div>
        <form action={updatePreferences} className="settings-form">
          <label><span>Entries per page</span><input type="number" name="itemsPerPage" min="5" max="100" defaultValue={preference.itemsPerPage} /></label>
          <label><span>Reading speed (words/min)</span><input type="number" name="readingSpeed" min="50" max="1000" defaultValue={preference.readingSpeed} /></label>
          <label><span>Language</span><input name="language" defaultValue={preference.language} /></label>
          <label><span>Translate articles into</span><select name="translationLanguage" defaultValue={preference.translationLanguage ?? ""}>
            <option value="">Follow my language ({languageName(translationLanguage({ language: preference.language }))})</option>
            {[...new Set([...translationLanguageChoices, ...(preference.translationLanguage ? [preference.translationLanguage] : [])])].map((tag) => <option key={tag} value={tag}>{languageName(tag)}</option>)}
          </select></label>
          <label><span>Colour theme</span><select name="theme" defaultValue={preference.theme}><option value="auto">Match system</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
          <label><span>Reader typeface</span><select name="font" defaultValue={preference.font}><option value="serif">Serif</option><option value="sans">Sans serif</option><option value="hyperlegible">Atkinson Hyperlegible</option><option value="dyslexic">OpenDyslexic</option></select></label>
          <label><span>Text size</span><input type="number" name="fontSize" min="0.75" max="2" step="0.05" defaultValue={preference.fontSize} /></label>
          <label><span>Line height</span><input type="number" name="lineHeight" min="1.2" max="2.5" step="0.05" defaultValue={preference.lineHeight} /></label>
          <label><span>Letter spacing (em)</span><input type="number" name="letterSpacing" min="0" max="0.3" step="0.01" defaultValue={preference.letterSpacing} /></label>
          <label><span>Background tint</span><select name="readerTint" defaultValue={preference.readerTint}><option value="none">None</option><option value="cream">Cream</option><option value="blue">Blue</option><option value="green">Green</option><option value="grey">Grey</option></select></label>
          <label><span>Reader width (px)</span><input type="number" name="maxWidth" min="480" max="1400" defaultValue={preference.maxWidth} /></label>
          <label><span>After archiving an entry</span><select name="afterArchive" defaultValue={preference.afterArchive}><option value="stay">Stay on it</option><option value="next">Open the next entry in the list</option><option value="list">Return to the list</option></select></label>
          <label><span>Library layout</span><select name="libraryLayout" defaultValue={preference.libraryLayout}><option value="list">List</option><option value="grid">Grid</option></select></label>
          <label className="settings-toggle"><input type="checkbox" name="actionMarkAsRead" value="1" defaultChecked={preference.actionMarkAsRead} /><span>Archive entries when I finish reading them</span></label>
          <label className="settings-toggle"><input type="checkbox" name="listMode" value="1" defaultChecked={preference.listMode} /><span>Use compact cards</span></label>
          <label className="settings-toggle"><input type="checkbox" name="displayThumbnails" value="1" defaultChecked={preference.displayThumbnails} /><span>Display article thumbnails</span></label>
          <label className="settings-toggle"><input type="checkbox" name="keyboardShortcuts" value="1" defaultChecked={preference.keyboardShortcuts} /><span>Use single-key keyboard shortcuts (j, k, s, e, …)</span></label>
          <label className="custom-css-field"><span>Custom article CSS declarations</span><textarea name="customCss" rows={4} defaultValue={preference.customCss ?? ""} placeholder="letter-spacing: .01em; text-align: justify;" /></label>
          <button className="primary-button">Save preferences</button>
        </form>
      </section>
      <section className="settings-section" id="privacy">
        <div className="settings-label"><ChartNoAxesColumn size={18} /><div><h2>Usage metrics</h2><p>Help whoever runs this Wallaby see which features get used.</p></div></div>
        <div className="settings-content">
          <ActionForm action={saveUsageMetrics} className="settings-form usage-metrics-form">
            <label className="settings-toggle"><input type="checkbox" name="usageMetrics" value="1" defaultChecked={preference.usageMetrics} /><span>Record my usage for this instance&apos;s administrator</span></label>
            <p className="rule-help">Wallaby records what you do, never what you read: that you saved, opened, or listened to an article (by its id, with seconds listened), and which Studio features you used. No titles, addresses, text, or highlights; nothing leaves this server. The administrator sees weekly totals across all readers. Details are kept 90 days. Turning this off deletes your recorded events.</p>
            <button className="secondary-button">Save</button>
          </ActionForm>
        </div>
      </section>
      <section className="settings-section" id="highlights">
        <div className="settings-label"><Highlighter size={18} /><div><h2>Highlights export</h2><p>Markdown files for Obsidian and other note-taking apps.</p></div></div>
        <div className="settings-content">
          <p><a className="secondary-button" href="/api/annotations/export.zip" download><Download size={13} /> Export all highlights (ZIP)</a></p>
          <ActionForm action={saveAnnotationTemplate} className="template-form">
            <label htmlFor="annotation-template"><span>Markdown template</span></label>
            <textarea key={preference.annotationTemplate ?? "default"} id="annotation-template" name="template" rows={14} spellCheck={false} defaultValue={preference.annotationTemplate ?? defaultAnnotationTemplate} aria-describedby="annotation-template-help" />
            <p className="rule-help" id="annotation-template-help">
              Placeholders are replaced with text, never run. Article: {templatePlaceholders.entry.map((name) => `{{${name}}}`).join(", ")}. Repeat a part for each highlight between {"{{#highlights}}"} and {"{{/highlights}}"}, where you can also use {templatePlaceholders.highlight.map((name) => `{{${name}}}`).join(", ")}. Values are escaped for YAML in the front matter and for Markdown elsewhere; a line whose placeholders are all empty is left out. Scripts can fetch new and changed highlights from <code>/api/annotations?since=</code>.
            </p>
            <div className="inline-actions"><button className="primary-button" name="intent" value="save">Save template</button><button className="secondary-button" name="intent" value="reset">Reset to default</button></div>
          </ActionForm>
        </div>
      </section>
      <section className="settings-section" id="listening">
        <div className="settings-label"><Headphones size={18} /><div><h2>Listening</h2><p>The listen queue, your daily briefing, and highlight review.</p></div></div>
        <ListeningSettings initial={readPreferences(preference)} briefingIncluded={plan.plan.features.includes("briefing")} />
      </section>
      <section className="settings-section">
        <div className="settings-label"><Route size={18} /><div><h2>Redirect origins</h2><p>Choose redirect sources that should not be retained as article origins.</p></div></div>
        <div className="settings-content">
          <form action={saveIgnoreOriginRule} className="rule-form origin-rule-form">
            <input name="rule" required maxLength={255} placeholder={'host = "rss.example.com"'} aria-label="Ignore-origin rule" />
            <button className="primary-button">Add rule</button>
          </form>
          <p className="rule-help">Variables: host and _all (the complete original URL). Operators: = for equality and ~ for a safe case-insensitive regular expression.</p>
          <div className="rule-list origin-rule-list">
            {ignoreOriginRules.map((rule) => <article key={rule.id}>
              <div className="rule-summary"><code>{rule.rule}</code></div>
              <details><summary>Edit</summary><form action={updateIgnoreOriginRule.bind(null, rule.id)} className="rule-edit-form">
                <input name="rule" required maxLength={255} defaultValue={rule.rule} aria-label={`Ignore-origin expression ${rule.rule}`} />
                <button className="secondary-button"><Save size={13} /> Update</button>
              </form></details>
              <form action={deleteIgnoreOriginRule.bind(null, rule.id)}><button aria-label={`Delete ignore-origin rule ${rule.rule}`}><Trash2 size={14} /></button></form>
            </article>)}
            {!ignoreOriginRules.length ? <p className="muted">No personal redirect-origin rules.</p> : null}
          </div>
        </div>
      </section>
      <section className="settings-section" id="tags">
        <div className="settings-label"><Tags size={18} /><div><h2>Tags</h2><p>Rename, merge, or remove library-wide labels.</p></div></div>
        <div className="settings-content tag-manager">
          <p className="rule-help">Renaming a tag to an existing label merges their entries without duplicates.</p>
          {libraryTags.map((tag) => <article key={tag.id}>
            <form action={renameTag.bind(null, tag.id)}><input name="label" defaultValue={tag.label} required aria-label={`Rename tag ${tag.label}`} /><span>{tag._count.entries} {tag._count.entries === 1 ? "entry" : "entries"}</span><button className="secondary-button"><Save size={13} /> Save</button></form>
            <form action={deleteTag.bind(null, tag.id)}><button className="text-danger" aria-label={`Delete tag ${tag.label}`}><Trash2 size={14} /></button></form>
          </article>)}
          {!libraryTags.length ? <p className="muted">No tags yet.</p> : null}
        </div>
      </section>
      <section className="settings-section">
        <div className="settings-label"><Sparkles size={18} /><div><h2>Automatic tags</h2><p>Rules tag entries automatically whenever they are saved or imported.</p></div></div>
        <div className="settings-content">
          <form action={saveTaggingRule} className="rule-form">
            <input name="rule" required placeholder={'readingTime <= 5 AND language = "en"'} aria-label="Tagging rule" />
            <input name="tags" required placeholder="short read, english" aria-label="Tags to apply" />
            <button className="primary-button">Add rule</button>
          </form>
          <p className="rule-help">Variables: title, url, isArchived, isStarred, content, language, mimetype, readingTime, domainName. Operators: =, is, !=, &lt;, &lt;=, &gt;, &gt;=, matches, notmatches, NOT, AND, OR.</p>
          <div className="rule-list">
            {taggingRules.map((rule) => {
              const tags = Array.isArray(rule.tags) ? rule.tags.filter((value): value is string => typeof value === "string") : [];
              return <article key={rule.id}>
                <div className="rule-summary"><code>{rule.rule}</code><span>→ {tags.map((tag) => `#${tag}`).join(" ")}</span></div>
                <details><summary>Edit</summary><form action={updateTaggingRule.bind(null, rule.id)} className="rule-edit-form">
                  <input name="rule" required defaultValue={rule.rule} aria-label={`Rule expression ${rule.rule}`} />
                  <input name="tags" required defaultValue={tags.join(", ")} aria-label={`Rule tags ${rule.rule}`} />
                  <button className="secondary-button"><Save size={13} /> Update</button>
                </form></details>
                <form action={deleteTaggingRule.bind(null, rule.id)}><button aria-label={`Delete rule ${rule.rule}`}><Trash2 size={14} /></button></form>
              </article>;
            })}
          </div>
          <div className="rule-actions">
            <form action={runTaggingRules}><button className="secondary-button"><Play size={13} /> Apply all rules to existing entries</button></form>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a file download, not a page */}
            <a className="secondary-button" href="/api/tagging-rules?download=1"><Download size={13} /> Export rules</a>
            <form action={importTaggingRules} className="rule-import"><label><Upload size={13} /><span>Import JSON</span><input name="file" type="file" accept="application/json,.json" required /></label><button className="secondary-button">Import</button></form>
            <form action={resetTaggingRules}><button className="text-danger" disabled={!taggingRules.length}><Trash2 size={13} /> Delete all rules</button></form>
          </div>
        </div>
      </section>
      <section className="settings-section" id="subscriptions">
        <div className="settings-label"><Newspaper size={18} /><div><h2>Subscriptions</h2><p>RSS and Atom feeds whose new articles are saved automatically.</p></div></div>
        <FeedSubscriptions initial={feedSubscriptions.map(serializeFeed)} />
      </section>
      <section className="settings-section" id="newsletters">
        <div className="settings-label"><Mail size={18} /><div><h2>Newsletters</h2><p>Read the newsletters sent to a dedicated mailbox, checked every 15 minutes over IMAP.</p></div></div>
        <NewsletterInboxSettings inbox={newsletterInbox ? serializeInbox(newsletterInbox) : null} encryptionReady={credentialEncryptionReady} />
      </section>
      <section className="settings-section">
        <div className="settings-label"><Rss size={18} /><div><h2>Private feed</h2><p>A revocable token for feed-reader access.</p></div></div>
        <div className="settings-content">
          <form action={updateFeedLimit} className="feed-limit"><label><span>Entries per feed page</span><input type="number" name="feedLimit" min="1" max="1000" defaultValue={preference.feedLimit} /></label><button className="secondary-button">Save feed limit</button></form>
          <FeedTokenControls username={profile.username} active={Boolean(preference.feedTokenHash)} />
        </div>
      </section>
      <section className="settings-section">
        <div className="settings-label"><Braces size={18} /><div><h2>API access</h2><p>Personal tokens for the browser companion and your own scripts.</p></div></div>
        <div className="settings-content">
          <p className="rule-help">A read-only token can list and read but not change anything. Changing your password keeps tokens and the apps connected with them working: revoke any you no longer trust here. A password reset by email or by an administrator, and turning two-step sign-in on or off, revoke them all. The phone apps sign in for a token that lasts a year.</p>
          <p className="rule-help">Using Chrome or Firefox? <a href="https://github.com/vibewatch/Wallaby/tree/main/extensions" target="_blank" rel="noreferrer">Install the Wallaby browser companion</a> and create a dedicated token below to connect it.</p>
          <CreateTokenForm />
          <div className="token-list">
            {tokens.map((token) => <div key={token.id}><KeyRound size={15} /><span><strong>{token.name}</strong><small>{token.scope === "read" ? "Read only" : "Read and write"} · Created {token.createdAt.toLocaleDateString()} · {token.lastUsedAt ? `last used ${token.lastUsedAt.toLocaleDateString()}` : "never used"} · {!token.expiresAt ? "never expires" : token.expiresAt <= new Date() ? `expired ${token.expiresAt.toLocaleDateString()}` : `expires ${token.expiresAt.toLocaleDateString()}`}</small></span><form action={revokeApiToken.bind(null, token.id)}><button aria-label={`Revoke ${token.name}`}><Trash2 size={15} /></button></form></div>)}
            {!tokens.length ? <p className="muted">No API tokens yet.</p> : null}
          </div>
        </div>
      </section>
      <section className="settings-section">
        <div className="settings-label"><LockKeyhole size={18} /><div><h2>Site credentials</h2><p>Encrypted logins for publications supported by the extraction site configs.</p></div></div>
        <div className="settings-content">
          {!credentialEncryptionReady ? <p className="settings-warning">Set a valid 32-byte `SITE_CREDENTIALS_KEY` before storing site logins.</p> : (
            <form action={saveSiteCredential} className="credential-form">
              <input name="host" required placeholder="publication.example" aria-label="Site hostname" />
              <input name="username" required autoComplete="off" placeholder="Username" aria-label="Site username" />
              <input name="password" required type="password" autoComplete="new-password" placeholder="Password" aria-label="Site password" />
              <button className="primary-button">Save encrypted login</button>
            </form>
          )}
          <div className="token-list credential-list">
            {siteCredentials.map((credential) => <div key={credential.id}><LockKeyhole size={15} /><span><strong>{credential.host}</strong><small>Encrypted with AES-256-GCM · updated {credential.updatedAt.toLocaleDateString()}</small></span><form action={deleteSiteCredential.bind(null, credential.id)}><button aria-label={`Delete login for ${credential.host}`}><Trash2 size={15} /></button></form></div>)}
            {!siteCredentials.length ? <p className="muted">No site credentials stored.</p> : null}
          </div>
        </div>
      </section>
    </div>
  );
}
