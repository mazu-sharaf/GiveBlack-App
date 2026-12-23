import { getSesConfigError, isSesConfigured, sendSesEmail } from "./ses.js";
import { env } from "../config/env.js";

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  tags?: string[];
  /** BCC recipients (e.g. admin copy) */
  bcc?: Array<{ email: string; name?: string }>;
  replyTo?: string;
}

export function emailProvider(): "ses" {
  return "ses";
}

export function isEmailConfigured(): boolean {
  return isSesConfigured();
}

export function getEmailConfigError(): string | null {
  return getSesConfigError();
}

function devCopyRecipients(to: string): Array<{ email: string }> {
  const raw = String(env.EMAIL_DEV_COPY || "").trim();
  if (!raw) return [];
  const toNorm = to.trim().toLowerCase();
  return raw
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean)
    .filter((e) => e.toLowerCase() !== toNorm)
    .map((email) => ({ email }));
}

function mergeBcc(
  to: string,
  bcc?: Array<{ email: string; name?: string }>
): Array<{ email: string; name?: string }> | undefined {
  const dev = devCopyRecipients(to);
  if (!dev.length && !bcc?.length) return undefined;
  const seen = new Set<string>();
  const merged: Array<{ email: string; name?: string }> = [];
  for (const entry of [...(bcc || []), ...dev]) {
    const key = entry.email.trim().toLowerCase();
    if (!key || key === to.trim().toLowerCase() || seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
  }
  return merged.length ? merged : undefined;
}

export async function sendEmail(input: SendEmailInput): Promise<void> {
  await sendSesEmail({
    ...input,
    bcc: mergeBcc(input.to, input.bcc),
  });
}
