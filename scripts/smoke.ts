/**
 * Offline self-check: starts the built server over stdio, lists tools and prompts, and checks that
 * invalid input and missing credentials come back as readable tool errors.
 * Run with: npm run build && npm run smoke
 */
import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

// An empty config dir, so a credentials file of the person running this test is never picked up
const emptyConfig = mkdtempSync(join(tmpdir(), "admob-smoke-"));

const client = new Client({ name: "smoke-test", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({ command: "node", args: ["dist/index.js"], env: { ...getDefaultEnvironment(), XDG_CONFIG_HOME: emptyConfig } })
);

const { tools } = await client.listTools();
assert.deepEqual(tools.map(t => t.name).sort(), [
  "admob_create_ad_unit",
  "admob_create_ad_unit_mapping",
  "admob_create_app",
  "admob_create_mediation_group",
  "admob_list_accounts",
  "admob_list_ad_sources",
  "admob_list_ad_unit_mappings",
  "admob_list_ad_units",
  "admob_list_adapters",
  "admob_list_apps",
  "admob_list_mediation_groups",
  "admob_mediation_report",
  "admob_network_report",
  "admob_revenue_summary",
  "admob_update_mediation_group",
  "admob_update_mediation_group_lines"
]);
for (const tool of tools) {
  const writes = /_(create|update)_/.test(tool.name);
  assert.equal(tool.annotations?.readOnlyHint, !writes, `${tool.name}: readOnlyHint must be ${!writes}`);
}

const { prompts } = await client.listPrompts();
assert.deepEqual(prompts.map(p => p.name), ["admob_weekly_report"]);

const badDate = await client.callTool({
  name: "admob_network_report",
  arguments: { account: "accounts/pub-1", start_date: "yesterday", end_date: "2026-01-02", metrics: ["CLICKS"] }
});
assert.equal(badDate.isError, true, "invalid date must be rejected");

const noCreds = await client.callTool({ name: "admob_list_accounts", arguments: {} });
assert.equal(noCreds.isError, true, "missing credentials must be a tool error");
assert.match(JSON.stringify(noCreds.content), /ADMOB_CLIENT_ID/);
assert.match(JSON.stringify(noCreds.content), /auth --save/);

// Live check, only when credentials are present in the environment
if (process.env.ADMOB_REFRESH_TOKEN && process.env.ADMOB_CLIENT_ID && process.env.ADMOB_CLIENT_SECRET) {
  const live = new Client({ name: "smoke-live", version: "1.0.0" });
  await live.connect(
    new StdioClientTransport({
      command: "node",
      args: ["dist/index.js"],
      env: {
        ...getDefaultEnvironment(),
        XDG_CONFIG_HOME: emptyConfig,
        ADMOB_CLIENT_ID: process.env.ADMOB_CLIENT_ID,
        ADMOB_CLIENT_SECRET: process.env.ADMOB_CLIENT_SECRET,
        ADMOB_REFRESH_TOKEN: process.env.ADMOB_REFRESH_TOKEN
      }
    })
  );
  const accounts = await live.callTool({ name: "admob_list_accounts", arguments: { response_format: "json" } });
  assert.ok(!accounts.isError, `live list_accounts failed: ${JSON.stringify(accounts.content)}`);
  const summary = await live.callTool({ name: "admob_revenue_summary", arguments: { response_format: "json" } });
  assert.ok(!summary.isError, `live revenue_summary failed: ${JSON.stringify(summary.content)}`);
  await live.close();
}

await client.close();
console.error("Smoke test passed");
