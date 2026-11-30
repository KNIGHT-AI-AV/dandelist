export interface Mailer {
  sendCode(to: string, code: string): Promise<void>;
  sendMembership?(to: string, mail: { subject: string; text: string; key: string }): Promise<void>;
}

import { noticeEmail, signInEmail } from "./email-template";

// Email copy is outward-facing: it goes through aitextclean.com before it ships (email-template.ts).
const subject = "Your Dandelist sign-in code";

/** Branded HTML plus a matching plain-text part, with replies going to a monitored inbox. */
export function resendMailer(apiKey: string, from: string, fetchImpl: typeof fetch = fetch, replyTo?: string): Mailer {
  const reply = replyTo ? { reply_to: replyTo } : {};
  return {
    async sendMembership(to, mail) {
      const res = await fetchImpl("https://api.resend.com/emails", {
        method: "POST", signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": mail.key },
        body: JSON.stringify({ from, to: [to], subject: mail.subject, ...noticeEmail(mail.subject, mail.text), ...reply }),
      });
      if (!res.ok) throw new Error(`membership_email_http_${res.status}`);
    },
    async sendCode(to, code) {
      const res = await fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [to], subject, ...signInEmail(code), ...reply }),
      });
      if (!res.ok) throw new Error(`Resend refused the email: ${res.status} ${await res.text()}`);
    },
  };
}

/** Development only: prints the code instead of emailing it. */
export function consoleMailer(log: (line: string) => void = console.log): Mailer {
  return {
    async sendCode(to, code) {
      log(`[dev mail] sign-in code for ${to}: ${code}`);
    },
  };
}
