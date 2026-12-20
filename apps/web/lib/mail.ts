import { SMTPClient } from "emailjs";

/**
 * Outgoing instance email: two-factor codes and password-reset links.
 *
 * On the webstack VM, mail goes through the vibewatch/sendmail send API
 * (`SENDMAIL_URL` + `SENDMAIL_TOKEN`): it queues the message and delivers it
 * as "Wallaby <noreply@genisisiq.com>" from the VM's SPF-authorized address.
 * Otherwise an SMTP relay is used; those settings keep their original
 * `TWO_FACTOR_` names so existing deployments need no changes.
 */

function sendmailSettings(): { url: string; token: string } | null {
  const url = process.env.SENDMAIL_URL?.trim();
  const token = process.env.SENDMAIL_TOKEN?.trim();
  return url && token ? { url, token } : null;
}

export function isInstanceEmailConfigured(): boolean {
  return Boolean(sendmailSettings()) ||
    Boolean(process.env.TWO_FACTOR_SMTP_HOST?.trim() && process.env.TWO_FACTOR_EMAIL_FROM?.trim());
}

export async function sendInstanceEmail({ to, subject, text }: { to: string; subject: string; text: string }): Promise<void> {
  const sendmail = sendmailSettings();
  if (sendmail) {
    const response = await fetch(new URL("/v1/messages", sendmail.url), {
      method: "POST",
      headers: { Authorization: `Bearer ${sendmail.token}`, "Content-Type": "application/json" },
      // Sign-in codes are useless after a few minutes; drop them rather than deliver late.
      body: JSON.stringify({ to, subject, text, ttlSeconds: 900 }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 200 && response.status !== 202) {
      throw new Error(`Instance email was not accepted (status ${response.status})`);
    }
    return;
  }
  const host = process.env.TWO_FACTOR_SMTP_HOST?.trim();
  const from = process.env.TWO_FACTOR_EMAIL_FROM?.trim();
  if (!host || !from) throw new Error("Instance email delivery is not configured");
  const security = process.env.TWO_FACTOR_SMTP_SECURITY?.trim().toLowerCase() || "starttls";
  if (!["tls", "starttls", "none"].includes(security)) throw new Error("TWO_FACTOR_SMTP_SECURITY must be tls, starttls, or none");
  const port = Number.parseInt(process.env.TWO_FACTOR_SMTP_PORT || (security === "tls" ? "465" : "587"), 10);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("TWO_FACTOR_SMTP_PORT is invalid");
  const client = new SMTPClient({
    host,
    port,
    user: process.env.TWO_FACTOR_SMTP_USER || "",
    password: process.env.TWO_FACTOR_SMTP_PASSWORD || "",
    ssl: security === "tls",
    tls: security === "starttls",
    timeout: 10_000,
  });
  try {
    await client.sendAsync({ from, to, subject, text });
  } finally {
    client.smtp.close(true);
  }
}
