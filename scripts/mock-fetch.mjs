// Test-only: preloaded into the server process (NODE_OPTIONS=--import) to fake Google's endpoints.
// Appends every AdMob request as one JSON line to $MOCK_LOG so the test can assert on it.
// MOCK_ACCOUNTS=2 makes /accounts return two accounts.
import { appendFileSync } from "node:fs";

const realFetch = globalThis.fetch;

const MICROS = new Set(["ESTIMATED_EARNINGS", "IMPRESSION_RPM", "OBSERVED_ECPM"]);
const RATES = new Set(["MATCH_RATE", "SHOW_RATE", "IMPRESSION_CTR"]);
function metricValue(metric) {
  if (MICROS.has(metric)) return { microsValue: "6500000" };
  if (RATES.has(metric)) return { doubleValue: 0.93 };
  return { integerValue: "1200" };
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  const json = (status, body) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  if (url.host === "oauth2.googleapis.com") {
    const params = new URLSearchParams(String(init.body));
    if (params.get("refresh_token") === "bad-token") return json(400, { error: "invalid_grant" });
    return json(200, { access_token: "fake-access", expires_in: 3600 });
  }
  if (url.host === "admob.googleapis.com") {
    appendFileSync(
      process.env.MOCK_LOG,
      JSON.stringify({ method: init.method, path: url.pathname + url.search, auth: init.headers?.Authorization, body: init.body ? JSON.parse(init.body) : null }) + "\n"
    );
    if (url.pathname === "/v1/accounts") {
      const account = [{ name: "accounts/pub-1", publisherId: "pub-1", currencyCode: "USD", reportingTimeZone: "America/Los_Angeles" }];
      if (process.env.MOCK_ACCOUNTS === "2") account.push({ name: "accounts/pub-2", publisherId: "pub-2", currencyCode: "EUR", reportingTimeZone: "America/Los_Angeles" });
      return json(200, { account });
    }
    if (url.pathname.includes("pub-403")) return json(403, { error: { message: "AdMob API has not been used" } });
    if (init.method === "POST" || init.method === "PATCH") {
      if (url.pathname.startsWith("/v1beta/") && !url.pathname.endsWith(":generate")) {
        if (process.env.MOCK_WRITE_403 === "1") return json(403, { error: { message: "write not allowed" } });
        return json(200, { name: url.pathname.slice(8) + "/created", echoed: JSON.parse(init.body) });
      }
    }
    const betaLists = new Set(["mediationGroups", "adSources", "adapters", "adUnitMappings"]);
    const last = url.pathname.split("/").pop();
    if (url.pathname === "/v1beta/accounts/pub-1/mediationGroups") {
      return json(200, { mediationGroups: [{ name: "accounts/pub-1/mediationGroups/9", mediationGroupLines: {
        "11": { id: "11", adSourceId: "5", displayName: "A", cpmMode: "MANUAL", cpmMicros: "1000000", state: "ENABLED" },
        "12": { id: "12", adSourceId: "6", displayName: "B", cpmMode: "LIVE", state: "ENABLED" } } }] });
    }
    if (url.pathname.startsWith("/v1beta/") && betaLists.has(last)) return json(200, { [last]: [{ name: url.pathname.slice(8) }] });
    if (url.pathname.endsWith("/apps")) return json(200, { apps: [{ name: "accounts/pub-1/apps/1" }], nextPageToken: "NEXT" });
    if (url.pathname.endsWith("networkReport:generate")) {
      const spec = JSON.parse(init.body).reportSpec;
      const row = spec.dimensions.length === 0
        // Totals request: every requested metric, no dimensions
        ? { metricValues: Object.fromEntries(spec.metrics.map(m => [m, metricValue(m)])) }
        : { dimensionValues: { DATE: { value: "20260101" }, APP: { value: "ca-app-pub-1~2", displayLabel: "Example App" } },
            metricValues: { ESTIMATED_EARNINGS: { microsValue: "6500000" }, IMPRESSIONS: { integerValue: "1200" }, MATCH_RATE: { doubleValue: 0.93 } } };
      return json(200, [
        { header: { localizationSettings: { currencyCode: "USD" } } },
        { row },
        { footer: { matchingRowCount: "1" } }
      ]);
    }
    return json(404, { error: { message: "unexpected path " + url.pathname } });
  }
  return realFetch(input, init);
};
