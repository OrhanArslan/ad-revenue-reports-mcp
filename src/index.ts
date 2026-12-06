#!/usr/bin/env node
/**
 * Read-only MCP server for the Google AdMob API (v1). Serves stdio.
 * Credentials: ADMOB_CLIENT_ID / ADMOB_CLIENT_SECRET / ADMOB_REFRESH_TOKEN, or the file written by `auth --save`.
 */
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import { listAccounts, resolveAccount } from "./accounts.js";
import { apiRequest, type ApiVersion } from "./api.js";
import { PERIODS, PERIOD_HELP, previousRange, resolveRange } from "./dates.js";
import { fetchReport, markdownTable, type FlatRow, type ReportKind } from "./report.js";
import { AccountName, ResponseFormat, result, type Format } from "./shared.js";
import { registerWriteTools } from "./writeTools.js";

const VERSION = "1.3.2";
const CHARACTER_LIMIT = 25_000;
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

// ---- Shared schemas ----

const Period = z.enum(PERIODS).describe(PERIOD_HELP);

const DateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .describe("Date as YYYY-MM-DD in the account's reporting time zone");

const NETWORK_DIMENSIONS = [
  "DATE", "MONTH", "WEEK", "AD_UNIT", "APP", "AD_TYPE", "COUNTRY", "FORMAT", "PLATFORM",
  "MOBILE_OS_VERSION", "GMA_SDK_VERSION", "APP_VERSION_NAME", "SERVING_RESTRICTION"
] as const;
const NETWORK_METRICS = [
  "AD_REQUESTS", "CLICKS", "ESTIMATED_EARNINGS", "IMPRESSIONS", "IMPRESSION_CTR", "IMPRESSION_RPM",
  "MATCHED_REQUESTS", "MATCH_RATE", "SHOW_RATE"
] as const;
const MEDIATION_DIMENSIONS = [
  "DATE", "MONTH", "WEEK", "AD_SOURCE", "AD_SOURCE_INSTANCE", "AD_UNIT", "APP", "MEDIATION_GROUP", "COUNTRY",
  "FORMAT", "PLATFORM", "MOBILE_OS_VERSION", "GMA_SDK_VERSION", "APP_VERSION_NAME", "SERVING_RESTRICTION"
] as const;
const MEDIATION_METRICS = [
  "AD_REQUESTS", "CLICKS", "ESTIMATED_EARNINGS", "IMPRESSIONS", "IMPRESSION_CTR", "MATCHED_REQUESTS",
  "MATCH_RATE", "OBSERVED_ECPM", "AD_LOAD_LATENCY"
] as const;

const DATA_NOTE = "Estimates: recent days can still change and may differ from the AdMob console and final payments.";

// ---- Generic report tools ----

const ReportInput = (dimensions: readonly [string, ...string[]], metrics: readonly [string, ...string[]]) => ({
  account: AccountName,
  period: Period.optional(),
  start_date: DateString.optional().describe("Start date YYYY-MM-DD. Use with end_date instead of 'period'."),
  end_date: DateString.optional().describe("End date YYYY-MM-DD (inclusive). Use with start_date instead of 'period'."),
  dimensions: z.array(z.enum(dimensions)).max(6).default([])
    .describe("Dimensions to group by. At most one of DATE/WEEK/MONTH. Empty = one total row. " +
      "Money metrics are returned in the account currency (e.g. USD), not micros."),
  metrics: z.array(z.enum(metrics)).min(1).describe("Metrics to return, e.g. ['ESTIMATED_EARNINGS','IMPRESSIONS']"),
  filters: z.array(z.strictObject({
    dimension: z.enum(dimensions).describe("Dimension to filter on"),
    values: z.array(z.string()).min(1).describe("Keep rows whose value is any of these, e.g. ['US','DE'] for COUNTRY")
  })).default([]).describe("Optional dimension filters (all must match)"),
  sort_by: z.enum([...dimensions, ...metrics] as [string, ...string[]]).optional()
    .describe("Dimension or metric to sort by"),
  sort_order: z.enum(["ASCENDING", "DESCENDING"]).default("DESCENDING"),
  max_rows: z.number().int().min(1).max(100_000).default(100)
    .describe("Maximum rows requested from AdMob (1-100000). Output is also capped to stay readable."),
  currency_code: z.string().regex(/^[A-Z]{3}$/).optional().describe("ISO 4217 currency, e.g. 'USD'. Defaults to the account currency."),
  response_format: ResponseFormat
});

interface ReportToolInput {
  account?: string; period?: (typeof PERIODS)[number]; start_date?: string; end_date?: string;
  dimensions: string[]; metrics: string[]; filters: { dimension: string; values: string[] }[];
  sort_by?: string; sort_order: string; max_rows: number; currency_code?: string; response_format: Format;
}

async function runReportTool(kind: ReportKind, input: ReportToolInput, dimensionNames: readonly string[], signal: AbortSignal) {
  const account = await resolveAccount(input.account, signal);
  const range = resolveRange(input, account.timeZone);
  const report = await fetchReport(kind, {
    account: account.name, start: range.start, end: range.end, dimensions: input.dimensions, metrics: input.metrics,
    filters: input.filters, sortBy: input.sort_by, sortOrder: input.sort_order, maxRows: input.max_rows,
    currencyCode: input.currency_code, dimensionNames
  }, signal);

  const render = (rows: FlatRow[]) => {
    const page = {
      account: account.name, start_date: range.start, end_date: range.end, currency: report.currency,
      matching_row_count: report.total, returned_rows: rows.length, truncated: rows.length < report.rows.length, rows
    };
    const markdown = [
      `# ${kind === "networkReport" ? "AdMob Network" : "AdMob Mediation"} report ${range.start} → ${range.end}`,
      `Account ${account.name}. Currency: ${report.currency}. Showing ${rows.length} of ${report.total} matching rows.`,
      "",
      markdownTable(rows),
      ...(page.truncated ? ["", "Output was shortened. Narrow the date range, add filters, or lower max_rows."] : []),
      "",
      `_${DATA_NOTE}_`
    ].join("\n");
    return { page, markdown };
  };

  // Stay under CHARACTER_LIMIT by returning fewer rows
  let rows = report.rows;
  let rendered = render(rows);
  while (rows.length > 1 && (input.response_format === "json" ? JSON.stringify(rendered.page, null, 2) : rendered.markdown).length > CHARACTER_LIMIT) {
    rows = rows.slice(0, Math.ceil(rows.length / 2));
    rendered = render(rows);
  }
  return result(input.response_format, rendered.page, rendered.markdown);
}

// ---- Summary tool ----

const SUMMARY_METRICS = ["ESTIMATED_EARNINGS", "IMPRESSIONS", "CLICKS", "IMPRESSION_RPM", "AD_REQUESTS", "MATCH_RATE", "SHOW_RATE"] as const;
const RATE_METRICS = new Set<string>(["MATCH_RATE", "SHOW_RATE"]);
const BREAKDOWNS = ["APP", "COUNTRY", "FORMAT", "PLATFORM", "AD_UNIT", "DATE"] as const;

const METRIC_LABEL: Record<string, string> = {
  ESTIMATED_EARNINGS: "Earnings", IMPRESSIONS: "Impressions", CLICKS: "Clicks", IMPRESSION_RPM: "eCPM (RPM)",
  AD_REQUESTS: "Ad requests", MATCH_RATE: "Match rate", SHOW_RATE: "Show rate"
};

function formatMetric(metric: string, value: number): string {
  if (RATE_METRICS.has(metric)) return `${(value * 100).toFixed(1)}%`;
  if (metric === "ESTIMATED_EARNINGS" || metric === "IMPRESSION_RPM") return value.toFixed(2);
  return Math.round(value).toLocaleString("en-US");
}

/** Relative change in %, or percentage points for rates. null when there is no baseline. */
function change(metric: string, current: number, previous: number): number | null {
  if (RATE_METRICS.has(metric)) return Math.round((current - previous) * 1000) / 10;
  if (previous === 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

function formatChange(metric: string, value: number | null): string {
  if (value === null) return "n/a";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value}${RATE_METRICS.has(metric) ? " pp" : "%"}`;
}

// ---- Server factory ----

function createServer(): McpServer {
  const server = new McpServer({ name: "ad-revenue-reports-mcp", version: VERSION });

  server.registerTool(
    "admob_list_accounts",
    {
      title: "List AdMob accounts",
      description:
        "List the AdMob publisher accounts the signed-in Google user can access (account name accounts/pub-..., publisher ID, " +
        "reporting time zone, currency). Other tools pick your account automatically when you have only one, so you rarely need this.",
      inputSchema: z.strictObject({ response_format: ResponseFormat }),
      annotations: READ_ONLY
    },
    async ({ response_format }, ctx) => {
      const accounts = await listAccounts(ctx.mcpReq.signal);
      return result(
        response_format, { accounts },
        accounts.length ? "```json\n" + JSON.stringify(accounts, null, 2) + "\n```" : "No AdMob accounts found for this Google user."
      );
    }
  );

  interface ListSpec {
    tool: string;
    noun: string;
    description: string;
    version: ApiVersion;
    path: string;
    key: string;
    /** Extra input fields besides account, page_size, page_token and response_format */
    extra?: Record<string, z.ZodType>;
    /** Resource under the account to list from (default: the account itself) */
    parent?: (account: string, input: Record<string, unknown>) => string;
    query?: (input: Record<string, unknown>) => Record<string, string | undefined>;
  }
  const BETA = " Uses AdMob API v1beta, which Google may change.";
  const ID = z.string().regex(/^[A-Za-z0-9_-]+$/, "Letters, digits, '_' and '-' only");
  const lists: ListSpec[] = [
    { tool: "admob_list_apps", noun: "apps", version: "v1", path: "apps", key: "apps",
      description: "List the apps of an AdMob account (IDs, names, platform, store link). Use the IDs to filter reports." },
    { tool: "admob_list_ad_units", noun: "ad units", version: "v1", path: "adUnits", key: "adUnits",
      description: "List the ad units of an AdMob account (IDs, names, ad format, app ID). Use the IDs to filter reports." },
    { tool: "admob_list_mediation_groups", noun: "mediation groups", version: "v1beta", path: "mediationGroups", key: "mediationGroups",
      description: "List the mediation groups of an AdMob account: targeting, ad units and the ad sources with their eCPM floors or ordering." + BETA,
      extra: { filter: z.string().optional().describe("Optional filter in Google's EBNF filter syntax. Leave empty to list all groups.") },
      query: input => ({ filter: input.filter as string | undefined }) },
    { tool: "admob_list_ad_sources", noun: "ad sources", version: "v1beta", path: "adSources", key: "adSources",
      description: "List the ad sources (ad networks) AdMob mediation supports, with their IDs. Use an ID with admob_list_adapters." + BETA },
    { tool: "admob_list_adapters", noun: "adapters", version: "v1beta", path: "adapters", key: "adapters",
      description: "List the mediation adapters of one ad source (supported formats, platforms, required keys). Get the ad source ID from admob_list_ad_sources." + BETA,
      extra: { ad_source_id: ID.describe("Ad source ID: the part after 'adSources/' in an ad source's name") },
      parent: (account, input) => `${account}/adSources/${encodeURIComponent(String(input.ad_source_id))}` },
    { tool: "admob_list_ad_unit_mappings", noun: "ad unit mappings", version: "v1beta", path: "adUnitMappings", key: "adUnitMappings",
      description: "List the mediation ad unit mappings of one ad unit (which third-party ad network placement it is mapped to). Get the ad unit ID from admob_list_ad_units." + BETA,
      extra: {
        ad_unit_id: ID.describe("Ad unit ID: the part after 'adUnits/' in an ad unit's name"),
        filter: z.string().optional().describe("Optional filter in Google's EBNF filter syntax. Leave empty to list all mappings.")
      },
      parent: (account, input) => `${account}/adUnits/${encodeURIComponent(String(input.ad_unit_id))}`,
      query: input => ({ filter: input.filter as string | undefined }) }
  ];
  for (const spec of lists) {
    server.registerTool(
      spec.tool,
      {
        title: `List ${spec.noun}`,
        description: spec.description,
        inputSchema: z.strictObject({
          account: AccountName,
          ...(spec.extra ?? {}),
          page_size: z.number().int().min(1).max(10_000).default(100).describe("Items per page"),
          page_token: z.string().optional().describe("nextPageToken from the previous call"),
          response_format: ResponseFormat
        }),
        annotations: READ_ONLY
      },
      async (input: Record<string, unknown>, ctx) => {
        const resolved = await resolveAccount(input.account as string | undefined, ctx.mcpReq.signal);
        const parent = spec.parent ? spec.parent(resolved.name, input) : resolved.name;
        const data = await apiRequest<Record<string, unknown>>("GET", `${parent}/${spec.path}`, {
          version: spec.version,
          query: { pageSize: input.page_size as number, pageToken: input.page_token as string | undefined, ...(spec.query?.(input) ?? {}) },
          signal: ctx.mcpReq.signal
        });
        const items = (data[spec.key] as unknown[] | undefined) ?? [];
        const next = data.nextPageToken as string | undefined;
        let text = items.length ? "```json\n" + JSON.stringify(items, null, 2) + "\n```" : `No ${spec.noun} found.`;
        if (next) text += `\n\nMore results: call again with page_token="${next}".`;
        return result(input.response_format as Format, { account: resolved.name, items, ...(next ? { next_page_token: next } : {}) }, text);
      }
    );
  }

  server.registerTool(
    "admob_revenue_summary",
    {
      title: "AdMob revenue summary",
      description:
        "Start here for 'how are my ads doing?'. Totals for a period (earnings, impressions, clicks, eCPM, ad requests, match/show rate) " +
        "compared with the previous period of the same length, optionally with a top-N breakdown by app, country, format, platform, ad unit or day.\n\n" +
        "Examples:\n" +
        "  - 'How much did I earn last week vs the week before?' -> period='last_7_days'\n" +
        "  - 'Which countries earn the most this month?' -> period='this_month', breakdown='COUNTRY'\n" +
        "Use admob_network_report for custom metric/dimension combinations and admob_mediation_report to compare ad sources.",
      inputSchema: z.strictObject({
        account: AccountName,
        period: Period.default("last_7_days"),
        compare_previous: z.boolean().default(true).describe("Also fetch the previous period of equal length and show the change"),
        breakdown: z.enum(BREAKDOWNS).optional().describe("Add a top-N table grouped by this dimension, sorted by earnings (DATE: chronological)"),
        top_n: z.number().int().min(1).max(50).default(10).describe("Rows in the breakdown"),
        response_format: ResponseFormat
      }),
      annotations: READ_ONLY
    },
    async ({ account, period, compare_previous, breakdown, top_n, response_format }, ctx) => {
      const signal = ctx.mcpReq.signal;
      const resolved = await resolveAccount(account, signal);
      const current = resolveRange({ period }, resolved.timeZone);
      const previous = compare_previous ? previousRange(current) : undefined;
      const base = { account: resolved.name, metrics: [...SUMMARY_METRICS], maxRows: 1, dimensionNames: NETWORK_DIMENSIONS };
      const query = (range: { start: string; end: string }) => ({ ...base, start: range.start, end: range.end, dimensions: [] as string[] });

      const [currentTotals, previousTotals, breakdownReport] = await Promise.all([
        fetchReport("networkReport", query(current), signal),
        previous ? fetchReport("networkReport", query(previous), signal) : undefined,
        breakdown
          ? fetchReport("networkReport", {
              ...base, metrics: ["ESTIMATED_EARNINGS", "IMPRESSIONS", "CLICKS", "IMPRESSION_RPM"],
              start: current.start, end: current.end, dimensions: [breakdown], maxRows: breakdown === "DATE" ? 366 : top_n,
              sortBy: breakdown === "DATE" ? "DATE" : "ESTIMATED_EARNINGS", sortOrder: breakdown === "DATE" ? "ASCENDING" : "DESCENDING"
            }, signal)
          : undefined
      ]);

      const value = (report: { rows: FlatRow[] } | undefined, metric: string) => Number(report?.rows[0]?.[metric] ?? 0);
      const totals = Object.fromEntries(SUMMARY_METRICS.map(metric => {
        const cur = value(currentTotals, metric);
        const prev = previousTotals ? value(previousTotals, metric) : undefined;
        return [metric, { current: cur, ...(prev !== undefined ? { previous: prev, change: change(metric, cur, prev) } : {}) }];
      }));
      const payload = {
        account: resolved.name, currency: currentTotals.currency, period,
        date_range: current, ...(previous ? { previous_date_range: previous } : {}),
        totals, ...(breakdownReport ? { breakdown: { dimension: breakdown, rows: breakdownReport.rows } } : {})
      };

      const lines = [
        `# AdMob summary: ${period.replace(/_/g, " ")} (${current.start} → ${current.end})`,
        `Account ${resolved.name}. Currency: ${currentTotals.currency}.${previous ? ` Compared with ${previous.start} → ${previous.end}.` : ""}`,
        "",
        previous ? "| Metric | Current | Previous | Change |\n| --- | --- | --- | --- |" : "| Metric | Value |\n| --- | --- |"
      ];
      for (const metric of SUMMARY_METRICS) {
        const t = totals[metric] as { current: number; previous?: number; change?: number | null };
        lines.push(previous
          ? `| ${METRIC_LABEL[metric]} | ${formatMetric(metric, t.current)} | ${formatMetric(metric, t.previous ?? 0)} | ${formatChange(metric, t.change ?? null)} |`
          : `| ${METRIC_LABEL[metric]} | ${formatMetric(metric, t.current)} |`);
      }
      if (currentTotals.rows.length === 0) lines.push("", "_No data for this period yet._");
      if (breakdownReport) lines.push("", `## By ${breakdown}`, "", markdownTable(breakdownReport.rows));
      lines.push("", `_${DATA_NOTE}_`);
      return result(response_format, payload, lines.join("\n"));
    }
  );

  server.registerTool(
    "admob_network_report",
    {
      title: "AdMob Network report",
      description:
        "Custom AdMob Network report: pick metrics (earnings, impressions, clicks, eCPM = IMPRESSION_RPM, match/show rate) and dimensions " +
        "(date, app, ad unit, country, format, platform...). Money values are in the account currency. Use 'period' (e.g. 'last_30_days') or start_date + end_date.\n\n" +
        "Examples:\n" +
        "  - 'Earnings per day last week' -> period='last_7_days', dimensions=['DATE'], metrics=['ESTIMATED_EARNINGS']\n" +
        "  - 'eCPM by country for banners' -> period='last_30_days', dimensions=['COUNTRY'], metrics=['IMPRESSION_RPM','IMPRESSIONS'], filters=[{dimension:'FORMAT',values:['banner']}]\n" +
        "Note: AD_TYPE dimension cannot be combined with AD_REQUESTS, MATCH_RATE or IMPRESSION_RPM. For a quick overview use admob_revenue_summary; for per-ad-source data use admob_mediation_report.",
      inputSchema: z.strictObject(ReportInput(NETWORK_DIMENSIONS, NETWORK_METRICS)),
      annotations: READ_ONLY
    },
    (input, ctx) => runReportTool("networkReport", input as ReportToolInput, NETWORK_DIMENSIONS, ctx.mcpReq.signal)
  );

  server.registerTool(
    "admob_mediation_report",
    {
      title: "AdMob Mediation report",
      description:
        "AdMob Mediation report: earnings and observed eCPM per ad source / ad source instance / mediation group, plus ad load latency. " +
        "Use it to compare ad networks. Money values are in the account currency. Use 'period' or start_date + end_date.\n\n" +
        "Example: 'Which ad source earns the most this month?' -> period='this_month', dimensions=['AD_SOURCE'], metrics=['ESTIMATED_EARNINGS','OBSERVED_ECPM'], sort_by='ESTIMATED_EARNINGS'.",
      inputSchema: z.strictObject(ReportInput(MEDIATION_DIMENSIONS, MEDIATION_METRICS)),
      annotations: READ_ONLY
    },
    (input, ctx) => runReportTool("mediationReport", input as ReportToolInput, MEDIATION_DIMENSIONS, ctx.mcpReq.signal)
  );

  server.registerPrompt(
    "admob_weekly_report",
    {
      title: "Weekly AdMob report",
      description: "Summarize the last 7 days of AdMob revenue against the week before, with the top apps and countries."
    },
    async () => ({
      messages: [{
        role: "user" as const,
        content: {
          type: "text" as const,
          text:
            "Call admob_revenue_summary with period='last_7_days' and breakdown='APP', then again with breakdown='COUNTRY'. " +
            "Write a short weekly report: total earnings and the change versus the previous week, eCPM and match-rate movement, " +
            "the top apps and countries, and any figure that moved sharply. Say that recent figures are estimates."
        }
      }]
    })
  );

  registerWriteTools(server);

  return server;
}

if (process.argv[2] === "auth") {
  // One-time helper: prints a refresh token, or stores credentials with --save. Importing runs the flow (see authFlow.ts).
  try {
    await import("./authFlow.js");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
} else {
  serveStdio(createServer);
  console.error("ad-revenue-reports-mcp running on stdio"); // stderr: stdout carries the protocol
}
