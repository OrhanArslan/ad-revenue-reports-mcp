/**
 * End-to-end test against faked Google endpoints (no credentials, no network).
 * Checks the real request bodies the server sends and how it parses responses.
 * Run with: npm run build && npm run e2e
 */
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const tmp = mkdtempSync(join(tmpdir(), "admob-e2e-"));
const log = join(tmp, "requests.jsonl");
const emptyConfig = join(tmp, "empty-config");

interface Options { refreshToken?: string | null; env?: Record<string, string> }
const connect = async ({ refreshToken = "good-token", env = {} }: Options = {}) => {
  const client = new Client({ name: "e2e", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: "node",
      args: ["dist/index.js"],
      env: {
        ...getDefaultEnvironment(),
        NODE_OPTIONS: `--import=${resolve("scripts/mock-fetch.mjs")}`,
        MOCK_LOG: log,
        XDG_CONFIG_HOME: emptyConfig,
        ...(refreshToken === null ? {} : { ADMOB_CLIENT_ID: "id", ADMOB_CLIENT_SECRET: "secret", ADMOB_REFRESH_TOKEN: refreshToken }),
        ...env
      }
    })
  );
  return client;
};
const text = (r: { content?: unknown }) => JSON.stringify(r.content);
const requests = () => readFileSync(log, "utf8").trim().split("\n").map(l => JSON.parse(l));
const reports = () => requests().filter(r => r.path.endsWith("networkReport:generate"));
const iso = (d: { year: number; month: number; day: number }) =>
  `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;

const client = await connect();

// 1. accounts
const accounts = await client.callTool({ name: "admob_list_accounts", arguments: { response_format: "json" } });
assert.ok(!accounts.isError, text(accounts));
assert.equal((accounts.structuredContent as { accounts: unknown[] }).accounts.length, 1);

// 2. pagination token is surfaced; account is optional (the only account is used)
const apps = await client.callTool({ name: "admob_list_apps", arguments: { response_format: "json" } });
assert.equal((apps.structuredContent as { next_page_token?: string; account: string }).next_page_token, "NEXT");
assert.equal((apps.structuredContent as { account: string }).account, "accounts/pub-1");

// 2b. v1beta read-only lists: right version, parent and query
const beta = async (name: string, args: Record<string, unknown>) => {
  const r = await client.callTool({ name, arguments: { ...args, response_format: "json" } });
  assert.ok(!r.isError, text(r));
  return (r.structuredContent as { items: { name: string }[] }).items[0].name;
};
assert.equal(await beta("admob_list_mediation_groups", { filter: 'DISPLAY_NAME = "x"' }), "accounts/pub-1/mediationGroups/9");
assert.equal(await beta("admob_list_ad_sources", {}), "accounts/pub-1/adSources");
assert.equal(await beta("admob_list_adapters", { ad_source_id: "5450213213286189855" }), "accounts/pub-1/adSources/5450213213286189855/adapters");
assert.equal(await beta("admob_list_ad_unit_mappings", { ad_unit_id: "1234567890" }), "accounts/pub-1/adUnits/1234567890/adUnitMappings");
const mediationCall = requests().find(r => r.path.startsWith("/v1beta/accounts/pub-1/mediationGroups"));
assert.equal(new URL("https://x" + mediationCall.path).searchParams.get("filter"), 'DISPLAY_NAME = "x"');
assert.equal(mediationCall.method, "GET");
const badId = await client.callTool({ name: "admob_list_adapters", arguments: { ad_source_id: "../accounts" } });
assert.equal(badId.isError, true, "path-like IDs must be rejected");

// 3. network report: request body + parsing (micros -> currency, labels, ints, doubles)
const report = await client.callTool({
  name: "admob_network_report",
  arguments: {
    account: "accounts/pub-1", start_date: "2026-01-01", end_date: "2026-01-31",
    dimensions: ["DATE", "APP"], metrics: ["ESTIMATED_EARNINGS", "IMPRESSIONS", "MATCH_RATE"],
    filters: [{ dimension: "COUNTRY", values: ["US", "DE"] }], sort_by: "ESTIMATED_EARNINGS", max_rows: 50,
    response_format: "json"
  }
});
assert.ok(!report.isError, text(report));
const page = report.structuredContent as { currency: string; rows: Record<string, string | number>[]; matching_row_count: number };
assert.equal(page.currency, "USD");
assert.equal(page.matching_row_count, 1);
assert.deepEqual(page.rows[0], { DATE: "20260101", APP: "ca-app-pub-1~2 (Example App)", ESTIMATED_EARNINGS: 6.5, IMPRESSIONS: 1200, MATCH_RATE: 0.93 });

const sent = reports()[0];
assert.equal(sent.method, "POST");
assert.equal(sent.auth, "Bearer fake-access");
assert.deepEqual(sent.body.reportSpec.dateRange, { startDate: { year: 2026, month: 1, day: 1 }, endDate: { year: 2026, month: 1, day: 31 } });
assert.deepEqual(sent.body.reportSpec.dimensionFilters, [{ dimension: "COUNTRY", matchesAny: { values: ["US", "DE"] } }]);
assert.deepEqual(sent.body.reportSpec.sortConditions, [{ order: "DESCENDING", metric: "ESTIMATED_EARNINGS" }]);
assert.equal(sent.body.reportSpec.maxReportRows, 50);
assert.ok(!("timeZone" in sent.body.reportSpec), "timeZone must not be sent");

// 4. markdown output
const md = await client.callTool({
  name: "admob_network_report",
  arguments: { start_date: "2026-01-01", end_date: "2026-01-02", metrics: ["IMPRESSIONS"], dimensions: ["DATE", "APP"] }
});
assert.match(text(md), /\| DATE \| APP \|/);

// 5. preset period: 7 complete days ending yesterday (Los Angeles time)
const yesterday = new Date(Date.now() - 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
const before = reports().length;
const week = await client.callTool({ name: "admob_network_report", arguments: { period: "last_7_days", metrics: ["CLICKS"], response_format: "json" } });
assert.ok(!week.isError, text(week));
const weekSpec = reports()[before].body.reportSpec.dateRange;
assert.equal(iso(weekSpec.endDate), yesterday);
assert.equal((Date.parse(iso(weekSpec.endDate)) - Date.parse(iso(weekSpec.startDate))) / 86_400_000, 6);

// 6. neither period nor dates, and both at once, are readable errors
const noDates = await client.callTool({ name: "admob_network_report", arguments: { metrics: ["CLICKS"] } });
assert.equal(noDates.isError, true);
assert.match(text(noDates), /period.*start_date/);
const both = await client.callTool({ name: "admob_network_report", arguments: { period: "yesterday", start_date: "2026-01-01", end_date: "2026-01-02", metrics: ["CLICKS"] } });
assert.equal(both.isError, true);

// 7. revenue summary: totals, previous period of equal length directly before, no change when data is equal
const beforeSummary = reports().length;
const summary = await client.callTool({ name: "admob_revenue_summary", arguments: { period: "last_30_days", breakdown: "COUNTRY", top_n: 5, response_format: "json" } });
assert.ok(!summary.isError, text(summary));
const s = summary.structuredContent as {
  currency: string; date_range: { start: string; end: string }; previous_date_range: { start: string; end: string };
  totals: Record<string, { current: number; previous: number; change: number | null }>; breakdown: { dimension: string; rows: unknown[] };
};
assert.equal(s.currency, "USD");
assert.equal(s.totals.ESTIMATED_EARNINGS.current, 6.5);
assert.equal(s.totals.ESTIMATED_EARNINGS.change, 0);
assert.equal(s.totals.MATCH_RATE.change, 0);
assert.equal(s.breakdown.dimension, "COUNTRY");
const prevEnd = new Date(Date.parse(s.date_range.start) - 86_400_000).toISOString().slice(0, 10);
assert.equal(s.previous_date_range.end, prevEnd);
const len = (r: { start: string; end: string }) => (Date.parse(r.end) - Date.parse(r.start)) / 86_400_000;
assert.equal(len(s.previous_date_range), len(s.date_range));
const summaryReports = reports().slice(beforeSummary);
assert.equal(summaryReports.length, 3, "current totals, previous totals, breakdown");
const breakdownSpec = summaryReports.find(r => r.body.reportSpec.dimensions.length === 1).body.reportSpec;
assert.deepEqual(breakdownSpec.dimensions, ["COUNTRY"]);
assert.equal(breakdownSpec.maxReportRows, 5);
assert.deepEqual(breakdownSpec.sortConditions, [{ order: "DESCENDING", metric: "ESTIMATED_EARNINGS" }]);

const summaryMd = await client.callTool({ name: "admob_revenue_summary", arguments: { compare_previous: false } });
assert.match(text(summaryMd), /\| Metric \| Value \|/);
assert.match(text(summaryMd), /Earnings/);

// 8. API error is a readable tool error with recovery advice
const forbidden = await client.callTool({ name: "admob_list_apps", arguments: { account: "accounts/pub-403" } });
assert.equal(forbidden.isError, true);
assert.match(text(forbidden), /Permission denied.*AdMob API/);

// 8b. v1beta 403 is explained as limited access, not as a missing API
const betaForbidden = await client.callTool({ name: "admob_list_mediation_groups", arguments: { account: "accounts/pub-403" } });
assert.equal(betaForbidden.isError, true);
assert.match(text(betaForbidden), /v1beta.*limited access/);
assert.doesNotMatch(text(betaForbidden), /Enable the/);

// 9. prompt
const prompt = await client.getPrompt({ name: "admob_weekly_report" });
assert.match(JSON.stringify(prompt.messages), /admob_revenue_summary/);
await client.close();

// 10. rejected refresh token gives actionable error
const bad = await connect({ refreshToken: "bad-token" });
const badResult = await bad.callTool({ name: "admob_list_accounts", arguments: {} });
assert.equal(badResult.isError, true);
assert.match(text(badResult), /refresh token/);
await bad.close();

// 11. several accounts: omitting 'account' lists the options instead of guessing
const multi = await connect({ env: { MOCK_ACCOUNTS: "2" } });
const ambiguous = await multi.callTool({ name: "admob_revenue_summary", arguments: {} });
assert.equal(ambiguous.isError, true);
assert.match(text(ambiguous), /accounts\/pub-1.*accounts\/pub-2/);
const chosen = await multi.callTool({ name: "admob_revenue_summary", arguments: { account: "accounts/pub-2", response_format: "json" } });
assert.ok(!chosen.isError, text(chosen));
assert.equal((chosen.structuredContent as { account: string }).account, "accounts/pub-2");
await multi.close();

// 12. credentials from the file written by `auth --save`, with no ADMOB_* env at all
const fileConfig = join(tmp, "file-config");
mkdirSync(join(fileConfig, "ad-revenue-reports-mcp"), { recursive: true });
writeFileSync(
  join(fileConfig, "ad-revenue-reports-mcp", "credentials.json"),
  JSON.stringify({ clientId: "id", clientSecret: "secret", refreshToken: "good-token" })
);
const fromFile = await connect({ refreshToken: null, env: { XDG_CONFIG_HOME: fileConfig } });
const fileAccounts = await fromFile.callTool({ name: "admob_list_accounts", arguments: { response_format: "json" } });
assert.ok(!fileAccounts.isError, text(fileAccounts));
await fromFile.close();

// 13. write tools are on by default; preview sends nothing, confirm sends
const writer = await connect();
const writeTools = (await writer.listTools()).tools.filter(t => !t.annotations?.readOnlyHint).map(t => t.name).sort();
assert.deepEqual(writeTools, [
  "admob_create_ad_unit", "admob_create_ad_unit_mapping", "admob_create_app", "admob_create_mediation_group", "admob_update_mediation_group", "admob_update_mediation_group_lines"
]);
const posts = () => requests().filter(r => r.method === "POST" || r.method === "PATCH").filter(r => !r.path.includes(":generate"));
const postsBefore = posts().length;

const preview = await writer.callTool({ name: "admob_create_app", arguments: { platform: "ANDROID", display_name: "My App", response_format: "json" } });
assert.ok(!preview.isError, text(preview));
assert.equal((preview.structuredContent as { executed: boolean }).executed, false);
assert.equal(posts().length, postsBefore, "preview must not call the API");

const created = await writer.callTool({ name: "admob_create_app", arguments: { platform: "ANDROID", display_name: "My App", confirm: true, response_format: "json" } });
assert.ok(!created.isError, text(created));
const appCall = posts().at(-1)!;
assert.equal(appCall.path, "/v1beta/accounts/pub-1/apps");
assert.deepEqual(appCall.body, { platform: "ANDROID", manualAppInfo: { displayName: "My App" } });

const bothGiven = await writer.callTool({ name: "admob_create_app", arguments: { platform: "IOS", display_name: "x", app_store_id: "1" } });
assert.equal(bothGiven.isError, true, "display_name and app_store_id together must be rejected");

await writer.callTool({
  name: "admob_create_ad_unit",
  arguments: { app_id: "ca-app-pub-1~2", display_name: "Rewarded", ad_format: "REWARDED", reward_amount: 5, reward_type: "coins", confirm: true }
});
assert.deepEqual(posts().at(-1)!.body, { appId: "ca-app-pub-1~2", displayName: "Rewarded", adFormat: "REWARDED", rewardSettings: { unitAmount: "5", unitType: "coins" } });

await writer.callTool({
  name: "admob_create_mediation_group",
  arguments: {
    display_name: "G", platform: "ANDROID", format: "BANNER", ad_unit_ids: ["1"],
    lines: [{ ad_source_id: "5", display_name: "L", cpm_mode: "MANUAL", cpm_usd: 1.5 }], confirm: true
  }
});
const group = posts().at(-1)!;
assert.equal(group.path, "/v1beta/accounts/pub-1/mediationGroups");
assert.equal(group.body.state, "DISABLED", "groups are created disabled by default");
assert.deepEqual(group.body.mediationGroupLines["-1"], { id: "-1", adSourceId: "5", displayName: "L", cpmMode: "MANUAL", cpmMicros: "1500000", state: "ENABLED" });
const badLine = await writer.callTool({ name: "admob_create_mediation_group", arguments: { display_name: "G", platform: "IOS", format: "BANNER", ad_unit_ids: ["1"], lines: [{ ad_source_id: "5", display_name: "L", cpm_mode: "MANUAL" }] } });
assert.equal(badLine.isError, true, "MANUAL line without cpm_usd must be rejected");

await writer.callTool({ name: "admob_update_mediation_group", arguments: { mediation_group_id: "9", enabled: false, targeted_region_codes: ["US"], confirm: true } });
const patch = requests().at(-1)!;
assert.equal(patch.method, "PATCH");
assert.equal(new URL("https://x" + patch.path).searchParams.get("updateMask"), "state,targeting.targetedRegionCodes");
assert.deepEqual(patch.body, { state: "DISABLED", targeting: { targetedRegionCodes: ["US"] } });
const empty = await writer.callTool({ name: "admob_update_mediation_group", arguments: { mediation_group_id: "9", confirm: true } });
assert.equal(empty.isError, true, "update without changes must be rejected");

// line edit: reads the group, keeps untouched lines, changes only what was asked
const lineBefore = posts().length;
const linePreview = await writer.callTool({ name: "admob_update_mediation_group_lines", arguments: { mediation_group_id: "9", edit_lines: [{ line_id: "11", cpm_usd: 2.5 }], response_format: "json" } });
assert.ok(!linePreview.isError, text(linePreview));
assert.equal(posts().length, lineBefore, "preview must not write");
await writer.callTool({ name: "admob_update_mediation_group_lines", arguments: {
  mediation_group_id: "9", edit_lines: [{ line_id: "11", cpm_usd: 2.5 }, { line_id: "12", enabled: false }],
  add_lines: [{ ad_source_id: "7", display_name: "C" }], confirm: true } });
const lineCall = requests().at(-1)!;
assert.equal(lineCall.method, "PATCH");
assert.equal(lineCall.path.split("?")[0], "/v1beta/accounts/pub-1/mediationGroups/9");
assert.equal(new URL("https://x" + lineCall.path).searchParams.get("updateMask"), "mediationGroupLines");
const sentLines = lineCall.body.mediationGroupLines;
assert.equal(sentLines["11"].cpmMicros, "2500000");
assert.equal(sentLines["12"].state, "DISABLED");
assert.equal(sentLines["12"].cpmMode, "LIVE");
assert.equal(sentLines["-1"].displayName, "C");
assert.equal(Object.keys(sentLines).length, 3, "untouched and new lines are all sent");
const liveFloor = await writer.callTool({ name: "admob_update_mediation_group_lines", arguments: { mediation_group_id: "9", edit_lines: [{ line_id: "12", cpm_usd: 1 }] } });
assert.equal(liveFloor.isError, true, "cpm_usd on a LIVE line must be rejected");
const noLine = await writer.callTool({ name: "admob_update_mediation_group_lines", arguments: { mediation_group_id: "9", edit_lines: [{ line_id: "99", enabled: true }] } });
assert.equal(noLine.isError, true);
assert.match(text(noLine), /11, 12/);

await writer.callTool({ name: "admob_create_ad_unit_mapping", arguments: { ad_unit_id: "7", adapter_id: "a1", configurations: { placementId: "p" }, confirm: true } });
assert.equal(posts().at(-1)!.path, "/v1beta/accounts/pub-1/adUnits/7/adUnitMappings");
await writer.close();

// 14. a write that Google refuses explains limited access
const refused = await connect({ env: { MOCK_WRITE_403: "1" } });
const denied = await refused.callTool({ name: "admob_create_app", arguments: { platform: "IOS", display_name: "x", confirm: true } });
assert.equal(denied.isError, true);
assert.match(text(denied), /limited access.*auth --save/s);
await refused.close();

console.error("E2E (mocked) passed");
