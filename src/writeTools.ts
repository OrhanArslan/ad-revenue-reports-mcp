/**
 * Write tools (AdMob API v1beta). Registered only when the user opted in (see credentials.ts: writesEnabled).
 * Every tool is a two-step: confirm=false (default) returns the exact request without sending it,
 * confirm=true sends it. Creating things is not undone by this server; delete them in the AdMob console.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { resolveAccount } from "./accounts.js";
import { apiRequest } from "./api.js";
import { AccountName, ResponseFormat, result, type Format } from "./shared.js";

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;
const BETA = " Uses AdMob API v1beta (limited access: Google must enable writes for your account).";
const ID = z.string().regex(/^[A-Za-z0-9_-]+$/, "Letters, digits, '_' and '-' only");
const Confirm = z
  .boolean()
  .default(false)
  .describe("false (default) = only show the request that would be sent. true = send it. Show the preview to the user and get their OK first.");
const Region = z.string().regex(/^[A-Z]{2}$/, "ISO 3166-1 alpha-2 code like US");
const AD_FORMATS = ["BANNER", "INTERSTITIAL", "REWARDED", "REWARDED_INTERSTITIAL", "NATIVE", "APP_OPEN"] as const;

interface Built { path: string; query?: Record<string, string>; body: unknown }

const NewLine = z.strictObject({
  ad_source_id: ID,
  display_name: z.string().min(1).max(255),
  cpm_mode: z.enum(["MANUAL", "LIVE"]).default("LIVE").describe("MANUAL = fixed floor cpm_usd; LIVE = real-time/bidding"),
  cpm_usd: z.number().min(0.01).optional().describe("MANUAL only: fixed eCPM in USD (min 0.01)"),
  ad_unit_mappings: z.record(z.string(), z.string()).optional().describe("{ 'accounts/pub-1/adUnits/123': 'accounts/pub-1/adUnits/123/adUnitMappings/456' }"),
  enabled: z.boolean().default(true)
});

function toLine(l: z.infer<typeof NewLine>, id: string, n: number): Record<string, unknown> {
  if (l.cpm_mode === "MANUAL" && l.cpm_usd === undefined) throw new Error(`lines[${n}]: cpm_mode MANUAL needs cpm_usd.`);
  if (l.cpm_mode !== "MANUAL" && l.cpm_usd !== undefined) throw new Error(`lines[${n}]: cpm_usd only applies to cpm_mode MANUAL.`);
  return {
    id, // negative placeholder IDs are replaced by the server
    adSourceId: l.ad_source_id, displayName: l.display_name, cpmMode: l.cpm_mode,
    ...(l.cpm_usd !== undefined ? { cpmMicros: String(Math.round(l.cpm_usd * 1_000_000)) } : {}),
    state: l.enabled ? "ENABLED" : "DISABLED",
    ...(l.ad_unit_mappings ? { adUnitMappings: l.ad_unit_mappings } : {})
  };
}

interface Group { name: string; mediationGroupLines?: Record<string, Record<string, unknown>> }

/** There is no "get" for a mediation group, so page through the list and pick it. */
async function findGroup(account: string, id: string, signal: AbortSignal): Promise<Group> {
  const name = `${account}/mediationGroups/${id}`;
  let pageToken: string | undefined;
  do {
    const page = await apiRequest<{ mediationGroups?: Group[]; nextPageToken?: string }>("GET", `${account}/mediationGroups`, {
      version: "v1beta", query: { pageSize: 10_000, pageToken }, signal
    });
    const found = page.mediationGroups?.find(g => g.name === name);
    if (found) return found;
    pageToken = page.nextPageToken;
  } while (pageToken);
  throw new Error(`Mediation group ${name} not found. Use admob_list_mediation_groups for valid IDs.`);
}

interface WriteSpec {
  tool: string;
  title: string;
  description: string;
  method: "POST" | "PATCH";
  input: Record<string, z.ZodType>;
  /** Builds the request from the input and the resolved account */
  build: (input: Record<string, any>, account: string, signal: AbortSignal) => Built | Promise<Built>;
  annotations?: { destructiveHint?: boolean; idempotentHint?: boolean };
}

const specs: WriteSpec[] = [
  {
    tool: "admob_create_app", title: "Create an AdMob app", method: "POST",
    description:
      "Create an app in an AdMob account, either listed in a store (app_store_id: linked, cannot be undone) or manual (display_name only)." + BETA,
    input: {
      platform: z.enum(["IOS", "ANDROID"]),
      display_name: z.string().min(1).max(80).optional().describe("Name for a manual (unlisted) app"),
      app_store_id: z.string().min(1).optional().describe("Store ID: Google Play package name or App Store ID. Links the app to its store listing permanently.")
    },
    build: (i, account) => {
      if (!i.display_name === !i.app_store_id) throw new Error("Give exactly one of display_name (manual app) or app_store_id (store-listed app).");
      return {
        path: `${account}/apps`,
        body: { platform: i.platform, ...(i.app_store_id ? { linkedAppInfo: { appStoreId: i.app_store_id } } : { manualAppInfo: { displayName: i.display_name } }) }
      };
    }
  },
  {
    tool: "admob_create_ad_unit", title: "Create an ad unit", method: "POST",
    description: "Create an ad unit under an app. Get the app ID (appId) from admob_list_apps." + BETA,
    input: {
      app_id: z.string().regex(/^ca-app-pub-\d+~\d+$/, "Expected an app ID like ca-app-pub-1234567890123456~1234567890").describe("App ID (appId field from admob_list_apps), e.g. 'ca-app-pub-1234567890123456~1234567890'"),
      display_name: z.string().min(1).max(80),
      ad_format: z.enum(AD_FORMATS),
      ad_types: z.array(z.enum(["RICH_MEDIA", "VIDEO"])).optional().describe("Allowed creative types; omit for the default"),
      reward_amount: z.number().int().positive().optional().describe("REWARDED only: reward amount"),
      reward_type: z.string().min(1).optional().describe("REWARDED only: reward unit, e.g. 'coins'")
    },
    build: (i, account) => {
      const rewarded = i.reward_amount !== undefined || i.reward_type !== undefined;
      if (rewarded && i.ad_format !== "REWARDED") throw new Error("reward_amount / reward_type apply to ad_format REWARDED only.");
      if (rewarded && (i.reward_amount === undefined || !i.reward_type)) throw new Error("Give both reward_amount and reward_type.");
      return {
        path: `${account}/adUnits`,
        body: {
          appId: i.app_id,
          displayName: i.display_name,
          adFormat: i.ad_format,
          ...(i.ad_types ? { adTypes: i.ad_types } : {}),
          ...(rewarded ? { rewardSettings: { unitAmount: String(i.reward_amount), unitType: i.reward_type } } : {})
        }
      };
    }
  },
  {
    tool: "admob_create_ad_unit_mapping", title: "Create an ad unit mapping", method: "POST",
    description:
      "Map an AdMob ad unit to a third-party ad network placement for mediation. Get adapter IDs from admob_list_adapters; its response lists the required configuration keys." + BETA,
    input: {
      ad_unit_id: ID.describe("Ad unit ID: the part after 'adUnits/'"),
      adapter_id: ID.describe("Adapter ID from admob_list_adapters"),
      display_name: z.string().min(1).max(80).optional(),
      configurations: z.record(z.string(), z.string()).describe("Adapter configuration, e.g. {\"appId\": \"...\", \"placementId\": \"...\"}; keys come from the adapter")
    },
    build: (i, account) => ({
      path: `${account}/adUnits/${encodeURIComponent(i.ad_unit_id)}/adUnitMappings`,
      body: { adapterId: i.adapter_id, ...(i.display_name ? { displayName: i.display_name } : {}), adUnitConfigurations: i.configurations }
    })
  },
  {
    tool: "admob_create_mediation_group", title: "Create a mediation group", method: "POST",
    description:
      "Create a mediation group: which ad units and regions it targets and the ad source lines (waterfall/bidding entries) in it. " +
      "Get ad source IDs from admob_list_ad_sources and mapping names from admob_list_ad_unit_mappings." + BETA,
    input: {
      display_name: z.string().min(1).max(120),
      platform: z.enum(["IOS", "ANDROID"]),
      format: z.enum(["BANNER", "INTERSTITIAL", "REWARDED", "REWARDED_INTERSTITIAL", "NATIVE", "APP_OPEN"]),
      ad_unit_ids: z.array(ID).min(1).describe("Ad unit IDs the group applies to (part after 'adUnits/')"),
      targeted_region_codes: z.array(Region).optional().describe("Only these countries; omit for all"),
      excluded_region_codes: z.array(Region).optional(),
      enabled: z.boolean().default(false).describe("Create it enabled? Default false: created disabled so you can review it in the console first"),
      lines: z.array(NewLine).max(100).default([])
    },
    build: (i, account) => {
      const lines: Record<string, unknown> = {};
      (i.lines as z.infer<typeof NewLine>[]).forEach((l, n) => { lines[String(-(n + 1))] = toLine(l, String(-(n + 1)), n); });
      return {
        path: `${account}/mediationGroups`,
        body: {
          displayName: i.display_name,
          state: i.enabled ? "ENABLED" : "DISABLED",
          targeting: {
            platform: i.platform, format: i.format, adUnitIds: i.ad_unit_ids,
            ...(i.targeted_region_codes ? { targetedRegionCodes: i.targeted_region_codes } : {}),
            ...(i.excluded_region_codes ? { excludedRegionCodes: i.excluded_region_codes } : {})
          },
          ...(Object.keys(lines).length ? { mediationGroupLines: lines } : {})
        }
      };
    }
  },
  {
    tool: "admob_update_mediation_group", title: "Update a mediation group", method: "PATCH",
    description:
      "Change a mediation group's name, enabled state, targeted ad units or regions. Only the fields you pass change (sent with an updateMask). " +
      "Disabling a group stops it serving, which affects revenue." + BETA,
    annotations: { destructiveHint: true, idempotentHint: true },
    input: {
      mediation_group_id: ID.describe("Group ID: the part after 'mediationGroups/'"),
      display_name: z.string().min(1).max(120).optional(),
      enabled: z.boolean().optional().describe("true = ENABLED, false = DISABLED"),
      ad_unit_ids: z.array(ID).min(1).optional().describe("Replaces the targeted ad units"),
      targeted_region_codes: z.array(Region).optional().describe("Replaces the targeted countries"),
      excluded_region_codes: z.array(Region).optional().describe("Replaces the excluded countries")
    },
    build: (i, account) => {
      const body: Record<string, unknown> = {};
      const mask: string[] = [];
      const targeting: Record<string, unknown> = {};
      if (i.display_name !== undefined) { body.displayName = i.display_name; mask.push("displayName"); }
      if (i.enabled !== undefined) { body.state = i.enabled ? "ENABLED" : "DISABLED"; mask.push("state"); }
      if (i.ad_unit_ids) { targeting.adUnitIds = i.ad_unit_ids; mask.push("targeting.adUnitIds"); }
      if (i.targeted_region_codes) { targeting.targetedRegionCodes = i.targeted_region_codes; mask.push("targeting.targetedRegionCodes"); }
      if (i.excluded_region_codes) { targeting.excludedRegionCodes = i.excluded_region_codes; mask.push("targeting.excludedRegionCodes"); }
      if (Object.keys(targeting).length) body.targeting = targeting;
      if (!mask.length) throw new Error("Nothing to change: pass at least one of display_name, enabled, ad_unit_ids, targeted_region_codes, excluded_region_codes.");
      return { path: `${account}/mediationGroups/${encodeURIComponent(i.mediation_group_id)}`, query: { updateMask: mask.join(",") }, body };
    }
  },
  {
    tool: "admob_update_mediation_group_lines", title: "Edit mediation group lines", method: "PATCH",
    description:
      "Edit the ad source lines of a mediation group: change a line's eCPM floor (cpm_usd), mode, name, enabled state or ad unit mappings, and/or add new lines. " +
      "The server reads the group's current lines first and sends them all back with your changes, so lines you don't mention stay as they are. Lines cannot be removed here (disable them instead)." + BETA,
    annotations: { destructiveHint: true, idempotentHint: true },
    input: {
      mediation_group_id: ID.describe("Group ID: the part after 'mediationGroups/'"),
      edit_lines: z.array(z.strictObject({
        line_id: ID.describe("Line ID from admob_list_mediation_groups (key in mediationGroupLines)"),
        display_name: z.string().min(1).max(255).optional(),
        cpm_mode: z.enum(["MANUAL", "LIVE"]).optional(),
        cpm_usd: z.number().min(0.01).optional().describe("Sets the fixed eCPM floor in USD; the line must be (or become) MANUAL"),
        enabled: z.boolean().optional(),
        ad_unit_mappings: z.record(z.string(), z.string()).optional().describe("Replaces this line's ad unit mappings")
      })).default([]),
      add_lines: z.array(NewLine).max(100).default([])
    },
    build: async (i, account, signal) => {
      if (!i.edit_lines.length && !i.add_lines.length) throw new Error("Nothing to change: pass edit_lines and/or add_lines.");
      const group = await findGroup(account, i.mediation_group_id, signal);
      const lines: Record<string, Record<string, unknown>> = structuredClone(group.mediationGroupLines ?? {});
      for (const e of i.edit_lines as any[]) {
        const line = lines[e.line_id];
        if (!line) throw new Error(`Line ${e.line_id} not found in ${group.name}. Existing line IDs: ${Object.keys(lines).join(", ") || "none"}.`);
        if (e.display_name !== undefined) line.displayName = e.display_name;
        if (e.enabled !== undefined) line.state = e.enabled ? "ENABLED" : "DISABLED";
        if (e.ad_unit_mappings !== undefined) line.adUnitMappings = e.ad_unit_mappings;
        if (e.cpm_mode !== undefined) line.cpmMode = e.cpm_mode;
        if (e.cpm_usd !== undefined) {
          if (line.cpmMode !== "MANUAL") throw new Error(`Line ${e.line_id}: cpm_usd needs cpm_mode MANUAL (it is ${String(line.cpmMode)}). Pass cpm_mode: "MANUAL" too.`);
          line.cpmMicros = String(Math.round(e.cpm_usd * 1_000_000));
        } else if (line.cpmMode === "MANUAL" && e.cpm_mode === "MANUAL" && line.cpmMicros === undefined) {
          throw new Error(`Line ${e.line_id}: switching to MANUAL needs cpm_usd.`);
        }
        if (line.cpmMode !== "MANUAL") delete line.cpmMicros;
      }
      (i.add_lines as z.infer<typeof NewLine>[]).forEach((l, n) => { lines[String(-(n + 1))] = toLine(l, String(-(n + 1)), n); });
      return {
        path: group.name, query: { updateMask: "mediationGroupLines" },
        body: { mediationGroupLines: lines }
      };
    }
  }
];

export function registerWriteTools(server: McpServer): void {
  for (const spec of specs) {
    server.registerTool(
      spec.tool,
      {
        title: spec.title,
        description:
          `${spec.description}\n\nTWO STEPS: the first call (confirm=false) only previews the request. Show it to the user, and call again with confirm=true only after they agree. ` +
          "This server cannot undo or delete; changes are reverted in the AdMob console.",
        inputSchema: z.strictObject({ account: AccountName, ...spec.input, confirm: Confirm, response_format: ResponseFormat }),
        annotations: { ...WRITE, ...spec.annotations }
      },
      async (input: Record<string, unknown>, ctx) => {
        const resolved = await resolveAccount(input.account as string | undefined, ctx.mcpReq.signal);
        const request = await spec.build(input, resolved.name, ctx.mcpReq.signal);
        const format = input.response_format as Format;
        const shown = { method: spec.method, url: `v1beta/${request.path}`, ...(request.query ? { query: request.query } : {}), body: request.body };
        if (input.confirm !== true) {
          return result(
            format, { account: resolved.name, executed: false, request: shown },
            "PREVIEW, nothing was changed. This request would be sent to AdMob:\n\n```json\n" + JSON.stringify(shown, null, 2) +
              "\n```\n\nCall again with confirm=true to apply it."
          );
        }
        const response = await apiRequest<Record<string, unknown>>(spec.method, request.path, {
          version: "v1beta", query: request.query, body: request.body, signal: ctx.mcpReq.signal, write: true
        });
        return result(format, { account: resolved.name, executed: true, response }, "Done. AdMob returned:\n\n```json\n" + JSON.stringify(response, null, 2) + "\n```");
      }
    );
  }
}
