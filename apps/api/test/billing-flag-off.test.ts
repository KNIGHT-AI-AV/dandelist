import { PGlite } from "@electric-sql/pglite";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { createApp } from "../src/app";
import { migrate, type Db } from "../src/db";
import { signAccess } from "../src/tokens";

/** Compare against the actual accepted source/schema, without checking out or editing that worktree. */
it.each(["567e1e40e4f23c7c3b521e7517ca7c48bfc500ac","77d8c6beaaaea846dffb2dfb591a20986e811259"])("flag off matches archived %s account, manual-list, refusal, route and deletion behavior", async baseline => {
  const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), ".."), repoRoot = resolve(apiRoot, "../..");
  const fixture = mkdtempSync(join(apiRoot, ".mg0178-flag-off-"));
  const oldDb = new PGlite(), newDb = new PGlite();
  const wrap = (lite: PGlite): Db => ({ query: (q, p) => lite.query(q, p) as never, exec: q => lite.exec(q) });
  try {
    const archive = join(fixture, "baseline.tar");
    execFileSync("git", ["archive", "--format=tar", `--output=${archive}`, baseline, "apps/api/src", "apps/api/sql", "apps/api/certs"], { cwd: repoRoot });
    execFileSync("tar", ["-xf", "baseline.tar"], { cwd: fixture });
    const baselineApp = await import(/* @vite-ignore */ pathToFileURL(join(fixture, "apps/api/src/app.ts")).href) as { createApp: typeof createApp };
    const baselineDb = await import(/* @vite-ignore */ pathToFileURL(join(fixture, "apps/api/src/db.ts")).href) as { migrate: typeof migrate };
    const dbs = [wrap(oldDb), wrap(newDb)];
    await baselineDb.migrate(dbs[0]!); await migrate(dbs[1]!);
    const user = "00000000-0000-4000-8000-000000000001", session = "00000000-0000-4000-8000-000000000002";
    const now = () => new Date("2026-11-28T20:00:00Z"), jwtSecret = "fixture-secret-over-32-characters-long";
    const token = await signAccess(jwtSecret, user, session, Math.floor(now().getTime() / 1000));
    for (const db of dbs) {
      await db.query("insert into users(id,email,created_at,ai_consent_version) values($1,'off@fixture.invalid',$2,2)", [user, now().toISOString()]);
      await db.query("insert into sessions(id,user_id,refresh_hash,expires_at)values($1,$2,'synthetic-hash','2026-12-01T00:00:00Z')", [session, user]);
    }
    const deps = (db: Db) => ({ db, now, jwtSecret, codePepper: "fixture-pepper-over-16", mailer: { sendCode: async () => {} }, webOrigins: [], entitlementsEnabled: false });
    const apps = [baselineApp.createApp(deps(dbs[0]!)), createApp(deps(dbs[1]!))];
    const normalize = (value: unknown): unknown => typeof value === "string" ?
      /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value) ? "<uuid>" : /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(value) ? "<timestamp>" : value :
      Array.isArray(value) ? value.map(normalize) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalize(v)])) : value;
    const compare = async (method: string, path: string, body?: unknown) => {
      const results = [];
      for (const app of apps) {
        const response = await app.request(path, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
        const text = await response.text(); let payload: unknown = text; try { payload = JSON.parse(text); } catch { /* Plain default 404/empty bodies also compare. */ }
        results.push({ status: response.status, type: response.headers.get("Content-Type"), cache: response.headers.get("Cache-Control"), body: normalize(payload) });
      }
      expect(results[1], `${method} ${path}`).toEqual(results[0]);
    };
    for (const path of ["/healthz", "/config/features", "/me", "/me/membership", "/me/billing", "/wishes", "/admin/billing-pending"]) await compare("GET", path);
    for (const path of ["/me/membership/events", "/me/billing/checkout", "/me/billing/portal", "/billing/stripe/webhook", "/billing/apple/notifications", "/billing/google/rtdn", "/internal/billing/sweep", "/internal/billing/price-notice"]) await compare("POST", path, {});
    await compare("POST", "/wishes", { name: "A synthetic camera", kind: "buy", upfrontCents: 10000 }); await compare("GET", "/wishes");
    await compare("POST", "/agent/runs", { text: "A synthetic camera" });
    for (const db of dbs) await db.query("update users set ai_consent_version=null where id=$1", [user]);
    await compare("POST", "/me/billing/portal", {}); await compare("DELETE", "/me");
    expect((await dbs[1]!.query("select * from billing_pending_cancellations")).rows).toEqual([]);
  } finally {
    await oldDb.close(); await newDb.close();
    const target = resolve(fixture);
    if (!target.startsWith(apiRoot + sep) || !basename(target).startsWith(".mg0178-flag-off-")) throw Error("fixture_cleanup_boundary");
    rmSync(target, { recursive: true, force: true });
  }
}, 60000);
