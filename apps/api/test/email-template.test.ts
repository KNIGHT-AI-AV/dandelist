import { expect, it, vi } from "vitest";
import { EMAIL_COPY, noticeEmail, renderEmail, signInEmail } from "../src/email-template";
import { resendMailer } from "../src/mailer";

it("sign-in email shows the code alone on its own line in both parts", () => {
  const { html, text } = signInEmail("919087");
  expect(text.split("\n")).toContain("919087");
  expect(text).toContain(EMAIL_COPY.signInLead); expect(text).toContain(EMAIL_COPY.signInAfter);
  expect(text).toContain("https://dandelist.knightaiav.com");
  expect(html.match(/919087/g)).toHaveLength(1);
  expect(html).toMatch(/letter-spacing:8px;[^>]*>919087<\/p>/);
  expect(html).toContain('alt="Dandelist"');
  expect(html).toContain(EMAIL_COPY.signInPreheader);
});
it("HTML is well-formed for mail clients: no scripts, no external CSS, https assets only", () => {
  const { html } = signInEmail("123456");
  expect(html.startsWith("<!doctype html>")).toBe(true);
  expect(html).not.toMatch(/<script|<link |<style|javascript:/i);
  for (const src of html.matchAll(/(?:src|href)="([^"]+)"/g)) expect(src[1]).toMatch(/^https:\/\/dandelist\.knightaiav\.com(\/|$)/);
  expect((html.match(/<table/g) ?? []).length).toBe((html.match(/<\/table>/g) ?? []).length);
  expect((html.match(/<tr>/g) ?? []).length).toBe((html.match(/<\/tr>/g) ?? []).length);
});
it("escapes every dynamic value", () => {
  const { html, text } = renderEmail({ preheader: "<b>", heading: "A & B", lead: ["<script>alert(1)</script>"], code: "\"1\"" });
  expect(html).not.toContain("<script>alert"); expect(html).toContain("&lt;script&gt;"); expect(html).toContain("A &amp; B"); expect(html).toContain("&quot;1&quot;");
  expect(text).toContain("<script>alert(1)</script>");
});
it("plain text has no markup, no double blank lines and ends with the footer", () => {
  const { text } = noticeEmail("Your Dandelist trial ends soon", "Your Dandelist trial ends on 2026-12-12. Nothing will be charged.");
  expect(text).not.toMatch(/<[a-z]/i); expect(text).not.toMatch(/\n\n\n/);
  expect(text.trimEnd().endsWith(EMAIL_COPY.footerHelp)).toBe(true);
});
it("Resend sign-in send carries HTML, text and the Reply-To", async () => {
  const fetcher = vi.fn(async () => Response.json({ id: "synthetic" }));
  await resendMailer("synthetic-never-sent", "Dandelist <signin@fixture.invalid>", fetcher, "help@fixture.invalid").sendCode("person@fixture.invalid", "246810");
  const body = JSON.parse(String((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body));
  expect(body).toMatchObject({ from: "Dandelist <signin@fixture.invalid>", to: ["person@fixture.invalid"], subject: "Your Dandelist sign-in code", reply_to: "help@fixture.invalid" });
  expect(body.html).toContain("246810"); expect(body.text.split("\n")).toContain("246810");
});
