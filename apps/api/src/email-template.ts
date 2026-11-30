/**
 * Branded Dandelist email (owner, 2026-11-30: "fully branded and clean with no weird formatting and not appear in spam").
 * Every message gets a matching HTML and plain-text part from the same copy: the Dandelist mark and colours, the
 * code alone on its own line when there is one, and one footer. Table layout with inline styles for mail clients.
 * Visible copy lives in EMAIL_COPY and goes through aitextclean.com (Copy Output) before it ships.
 */

/** Cleaned through aitextclean.com Copy Output, 2026-11-30 (receipt in knight-reports/dandelist/BRANDED-EMAIL-20261130). */
export const EMAIL_COPY = {
  signInHeading: "Your sign-in code",
  signInLead: "Enter this code in Dandelist to sign in.",
  signInAfter: "It expires in 10 minutes. If you didn't ask for this code, you can ignore this email.",
  signInPreheader: "Your Dandelist code expires in 10 minutes.",
  footerFrom: "Dandelist, from Knight AI+AV",
  footerHelp: "Questions? Reply to this email.",
} as const;

export const BRAND = {
  name: "Dandelist",
  site: "https://dandelist.knightaiav.com",
  siteLabel: "dandelist.knightaiav.com",
  logo: "https://dandelist.knightaiav.com/apple-touch-icon.png",
  forest: "#03140D",
  surface: "#0B2418",
  ink: "#1B2A22",
  muted: "#5B6B62",
  gold: "#CBA35C",
  cream: "#F7F3EA",
  card: "#FFFFFF",
} as const;

export interface EmailContent {
  /** Shown as the inbox preview line; hidden in the body. */
  preheader: string;
  heading: string;
  /** Paragraphs before the code (or the whole message when there is no code). */
  lead: string[];
  /** A one-time code, shown alone on its own line. */
  code?: string;
  /** Paragraphs after the code. */
  after?: string[];
}

const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const paragraph = (text: string) =>
  `<p style="margin:0 0 16px 0;font-family:Georgia,'Times New Roman',serif;font-size:16px;line-height:24px;color:${BRAND.ink};">${escapeHtml(text)}</p>`;

/** The HTML and plain-text parts for one message. */
export function renderEmail(content: EmailContent): { html: string; text: string } {
  const after = content.after ?? [];
  const code = content.code
    ? `<p style="margin:8px 0 24px 0;font-family:'Courier New',Courier,monospace;font-size:34px;line-height:40px;font-weight:bold;letter-spacing:8px;color:${BRAND.forest};">${escapeHtml(content.code)}</p>`
    : "";
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(content.heading)}</title>
</head>
<body style="margin:0;padding:0;background-color:${BRAND.cream};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${BRAND.cream};">${escapeHtml(content.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${BRAND.cream};">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
<tr><td style="background-color:${BRAND.forest};border-radius:12px 12px 0 0;padding:20px 28px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="vertical-align:middle;"><img src="${BRAND.logo}" width="40" height="40" alt="Dandelist" style="display:block;border:0;border-radius:9px;"></td>
<td style="vertical-align:middle;padding-left:12px;font-family:Georgia,'Times New Roman',serif;font-size:22px;line-height:28px;color:${BRAND.cream};">${BRAND.name}</td>
</tr></table>
</td></tr>
<tr><td style="background-color:${BRAND.gold};height:3px;line-height:3px;font-size:0;">&nbsp;</td></tr>
<tr><td style="background-color:${BRAND.card};border-radius:0 0 12px 12px;padding:28px 28px 12px 28px;">
<h1 style="margin:0 0 16px 0;font-family:Georgia,'Times New Roman',serif;font-size:24px;line-height:30px;font-weight:normal;color:${BRAND.forest};">${escapeHtml(content.heading)}</h1>
${content.lead.map(paragraph).join("\n")}
${code}
${after.map(paragraph).join("\n")}
</td></tr>
<tr><td style="padding:20px 28px 0 28px;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:20px;color:${BRAND.muted};">
${escapeHtml(EMAIL_COPY.footerFrom)}<br>
<a href="${BRAND.site}" style="color:${BRAND.muted};text-decoration:underline;">${BRAND.siteLabel}</a><br>
${escapeHtml(EMAIL_COPY.footerHelp)}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;
  const text = [
    content.heading,
    "",
    ...content.lead.flatMap((line) => [line, ""]),
    ...(content.code ? [content.code, ""] : []),
    ...after.flatMap((line) => [line, ""]),
    EMAIL_COPY.footerFrom,
    BRAND.site,
    EMAIL_COPY.footerHelp,
    "",
  ].join("\n");
  return { html, text };
}

export function signInEmail(code: string) {
  return renderEmail({
    preheader: EMAIL_COPY.signInPreheader,
    heading: EMAIL_COPY.signInHeading,
    lead: [EMAIL_COPY.signInLead],
    code,
    after: [EMAIL_COPY.signInAfter],
  });
}

/** Membership notices keep their cleaned subject and body; the subject is the heading. */
export function noticeEmail(subject: string, body: string) {
  return renderEmail({ preheader: body, heading: subject, lead: [body] });
}
