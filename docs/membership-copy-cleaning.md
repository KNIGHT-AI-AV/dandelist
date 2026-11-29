# Membership copy handoff (MG-0182)

All five copy sources are **UNCLEANED** until Part B uses aitextclean.com and its **Copy Output** button. Membership remains off. The offline transformation used by tests is a simulation, never cleaning evidence.

Contact data must not be sent to any outside website without the owner's specific approval. Legal copy uses `{supportEmail}`; the shared legal renderer substitutes the single `SUPPORT_EMAIL` constant for display. That constant is excluded from extraction. Extraction rejects any item containing `@` before creating or replacing output, covering email addresses and bare email domains. Keep `{supportEmail}` unchanged through cleaning; apply protects it like every other placeholder.

From the repository root, using existing dependencies only:

```powershell
node scripts/copy-clean/extract.mjs
```

The default output directory is `C:/Users/Copper Mile/knight-reports/dandelist/mg0182-clean/`. The manifest contains each production membership key, API membership error sentence, email subject and body, both email price templates, every legal paragraph and heading, legal update dates, the optional continuity paragraph in legal.ts, and the five store drafts. Status fields, section identifiers and development preview fixtures are excluded. This is the membership/legal Job 5 inventory; unrelated application copy is outside this job.

Each batch is at most 8,000 UTF-8 bytes (and therefore at most 8,000 characters). Each item starts with `[DANDELIST_COPY DL0001]`, using its own sequential ID. ASCII square brackets, uppercase letters, underscore, space and digits survive the eight requested settings. The delimiter has no Markdown heading marker, asterisk, quote, dash, ellipsis, non-breaking space or hidden character. Do not edit it. `{placeholders}`, `·` and `›` must remain intact. Lookalike conversion and Unicode-form normalization must stay off.

Part B cleans the complete contents of each `chunk-NN.txt`, uses **Copy Output**, and saves that exact output as UTF-8 `cleaned-NN.txt` in the same directory. It must use every batch in order. Do not add a preamble, code fence or closing commentary. Keep the original manifest and input chunks for provenance. The apply tool checks placeholders in their exact sequence, including repeats, plus the middle dot and chevron. It rejects missing/extra chunks, missing/duplicate/reordered IDs, stale inputs and altered placeholders before any source write.

After Part B has saved all results:

```powershell
node scripts/copy-clean/apply.mjs
node scripts/copy-clean/verify.mjs
```

The scripts also accept a batch directory as their first argument and an optional repository root as their second argument (`verify` accepts only a root). Tests use isolated regular-file fixtures inside `.mg0180/`; they never apply simulated output to production sources.

Apply trims only whitespace at each item's ends and writes the remaining text verbatim. It changes all five status markers to `CLEANED` only after validating complete coverage and writes `docs/membership-copy-receipt.json` with input and cleaned hashes. It verifies the proposed source parses and preserves every decoded string exactly before committing files; an I/O failure attempts rollback to the original bytes. Receipts prove source equality with the supplied Part B output; the browser session remains the evidence that Copy Output was actually used.

Both API and mobile suites enforce the receipts. Before any receipt, every marker must say `UNCLEANED`. Once receipts exist, incomplete coverage or any string edit fails even if a marker is reset. For a later edit, re-extract into a fresh batch directory, repeat real Part B cleaning and reapply. Extraction refuses to overwrite a directory containing cleaned output.

Already-published text is not part of this workflow. `apps/mobile/lib/legal-published.ts` holds the Terms and Privacy exactly as the live web bundle (331c2f5) published them; the legal pages show it until the API's public `GET /config/features` reports `membership: true` (ENTITLEMENTS_ENABLED on). It is listed in `PUBLISHED` in `core.mjs`, never in `SOURCES`, and declares `PUBLISHED_LEGAL_COPY_STATUS = "PUBLISHED"`; `verify.mjs` checks both and reports it. `apps/mobile/lib/legal-published.test.ts` pins it byte-for-byte to that commit, so any edit fails: changed wording is new text and belongs in `legal.ts`, through a cleaning round.

The API errors `conflict`, `duplicate` and `invalid` are outward-facing. `MembershipError` returns their text in the JSON `error` field; `lib/dream.ts` turns it into an Error, and the chat's `friendly()` returns messages that do not match its network-error filter. They are included. HTTP machine codes and request identifiers remain internal identifiers and are excluded.

Store purchase drafts describe a future launch. The design specifies the group name and monthly/yearly products but gives no verified character limits for group names, display names or short descriptions. Those limits, merchant-of-record status and store/operator setup remain open questions in the readiness report.
