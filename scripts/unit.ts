/**
 * Unit tests for date handling and credential storage (run against the built output).
 * Run with: npm run build && npm run unit
 */
import { strict as assert } from "node:assert";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { credentialsPath, loadCredentials, saveCredentials } from "../dist/credentials.js";
import { addDays, previousRange, resolvePeriod, resolveRange, todayIn } from "../dist/dates.js";

const LA = "America/Los_Angeles";
const at = (iso: string) => new Date(iso);

// "today" follows the account's time zone, not UTC
assert.equal(todayIn(LA, at("2026-12-06T12:00:00Z")), "2026-12-06");
assert.equal(todayIn(LA, at("2026-12-06T03:00:00Z")), "2026-12-05");

const now = at("2026-12-06T12:00:00Z");
assert.deepEqual(resolvePeriod("today", LA, now), { start: "2026-12-06", end: "2026-12-06" });
assert.deepEqual(resolvePeriod("yesterday", LA, now), { start: "2026-12-05", end: "2026-12-05" });
assert.deepEqual(resolvePeriod("last_7_days", LA, now), { start: "2026-11-29", end: "2026-12-05" });
assert.deepEqual(resolvePeriod("last_30_days", LA, now), { start: "2026-11-06", end: "2026-12-05" });
assert.deepEqual(resolvePeriod("this_month", LA, now), { start: "2026-12-01", end: "2026-12-06" });
assert.deepEqual(resolvePeriod("last_month", LA, now), { start: "2026-11-01", end: "2026-11-30" });

// year boundary and leap-year February
assert.deepEqual(resolvePeriod("last_month", LA, at("2026-01-03T12:00:00Z")), { start: "2025-12-01", end: "2025-12-31" });
assert.deepEqual(resolvePeriod("last_month", LA, at("2028-03-10T12:00:00Z")), { start: "2028-02-01", end: "2028-02-29" });
assert.equal(addDays("2026-03-01", -1), "2026-02-28");

// previous period: same length, directly before
assert.deepEqual(previousRange({ start: "2026-11-29", end: "2026-12-05" }), { start: "2026-11-22", end: "2026-11-28" });
assert.deepEqual(previousRange({ start: "2026-12-01", end: "2026-12-06" }), { start: "2026-11-25", end: "2026-11-30" });
assert.deepEqual(previousRange({ start: "2026-12-05", end: "2026-12-05" }), { start: "2026-12-04", end: "2026-12-04" });

// range input validation
assert.throws(() => resolveRange({}, LA), /period/);
assert.throws(() => resolveRange({ start_date: "2026-01-02", end_date: "2026-01-01" }, LA), /must not be after/);
assert.throws(() => resolveRange({ period: "yesterday", start_date: "2026-01-01", end_date: "2026-01-02" }, LA), /not both/);

// credentials: saved with owner-only permissions, env wins over file
const dir = mkdtempSync(join(tmpdir(), "admob-unit-"));
process.env.XDG_CONFIG_HOME = dir;
for (const name of ["ADMOB_CLIENT_ID", "ADMOB_CLIENT_SECRET", "ADMOB_REFRESH_TOKEN"]) delete process.env[name];
assert.throws(() => loadCredentials(), /missing: ADMOB_CLIENT_ID, ADMOB_CLIENT_SECRET, ADMOB_REFRESH_TOKEN[\s\S]*auth --save/);
const path = saveCredentials({ clientId: "file-id", clientSecret: "file-secret", refreshToken: "file-token" });
assert.equal(path, credentialsPath());
assert.equal(statSync(path).mode & 0o777, 0o600);
assert.equal(statSync(join(dir, "ad-revenue-reports-mcp")).mode & 0o777, 0o700);
assert.deepEqual(loadCredentials(), { clientId: "file-id", clientSecret: "file-secret", refreshToken: "file-token" });
process.env.ADMOB_REFRESH_TOKEN = "env-token";
assert.equal(loadCredentials().refreshToken, "env-token");
assert.equal(loadCredentials().clientId, "file-id");
// re-saving over an existing, more permissive file tightens it again
saveCredentials({ clientId: "a", clientSecret: "b", refreshToken: "c" });
assert.equal(statSync(path).mode & 0o777, 0o600);

console.error("Unit tests passed");
