import { ADMIN_DIGESTS, cohortRosterComplete } from "./admin";
import { cohortExclusions, readCohorts } from "./admin-cohorts";
import { pgDb } from "./db";

async function main() {
  const { COHORT_READ_DATABASE_URL, CODE_PEPPER, JUDGE_EMAIL, COHORT_EXCLUDED_EMAILS } = process.env;
  if (!COHORT_READ_DATABASE_URL || !CODE_PEPPER || CODE_PEPPER.length < 16) {
    console.error("Use the existing authorized PostgreSQL reader and matching Dandelist runtime bindings.");
    return 1;
  }
  const exclusions = cohortExclusions({ JUDGE_EMAIL, COHORT_EXCLUDED_EMAILS });
  if (!cohortRosterComplete(exclusions, CODE_PEPPER, ADMIN_DIGESTS)) {
    console.error("Dandelist cohort report unavailable. Verify the runtime exclusion roster.");
    return 1;
  }
  const url = new URL(COHORT_READ_DATABASE_URL);
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return 1;
  url.searchParams.set("options", "-c default_transaction_read_only=on -c statement_timeout=10000");
  const db = pgDb(url.toString());
  try {
    const { rows } = await db.query<{ transaction_read_only: string }>("show transaction_read_only");
    if (rows[0]?.transaction_read_only !== "on") throw new Error("The connection must be read-only");
    console.log(JSON.stringify(await readCohorts(db, new Date(), exclusions), null, 2));
    return 0;
  } finally {
    await db.end();
  }
}

try {
  process.exitCode = await main();
} catch {
  // Connection/SQL failures can include login or account details. Keep operator output aggregate-only.
  console.error("Dandelist cohort report unavailable. Verify the reader, runtime bindings and deployed schema.");
  process.exitCode = 1;
}
