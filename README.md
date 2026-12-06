# ad-revenue-reports-mcp

MCP server for the [Google AdMob API](https://developers.google.com/admob/api). Ask Claude how your ads are doing: earnings, eCPM, impressions, match rate, by app, country, format or ad source, compared with the previous period. It can also make changes: create apps, ad units and ad unit mappings, and create and edit mediation groups (OAuth scopes `admob.readonly` and `admob.monetization`). Every change is previewed first and only sent after confirmation; see [Making changes](#making-changes).

> Unofficial community project. Not affiliated with, sponsored or endorsed by Google. "Google" and "AdMob" are trademarks of Google LLC and are used here only to describe what this software works with.

## What you can ask

- "How much did I earn last week compared with the week before?"
- "Which countries earn the most this month, and what is the eCPM there?"
- "Which ad source in my mediation performs best?"
- "Earnings per day for the last 30 days."
- Slash prompt `admob_weekly_report`: a ready-made weekly summary.

You never have to type an account ID (your only account is used automatically) or calculate dates (`last_7_days`, `this_month`, ... are built in).

## Tools

| Tool | Purpose |
|---|---|
| `admob_revenue_summary` | **Start here.** Totals for a period vs the previous period of equal length (earnings, impressions, clicks, eCPM, ad requests, match/show rate), optional top-N breakdown by app/country/format/platform/ad unit/day |
| `admob_network_report` | Custom Network report: choose metrics and dimensions, filters, sorting |
| `admob_mediation_report` | Earnings, observed eCPM and latency per ad source / mediation group |
| `admob_list_accounts` | Accounts you can access |
| `admob_list_apps`, `admob_list_ad_units` | Apps and ad units (IDs for filtering) |
| `admob_list_mediation_groups` | Mediation groups: targeting, ad units, ad sources with eCPM floors/ordering (v1beta) |
| `admob_list_ad_sources`, `admob_list_adapters` | Ad networks AdMob mediation supports, and the adapters of one ad source (v1beta) |
| `admob_list_ad_unit_mappings` | Which third-party ad network placements an ad unit is mapped to (v1beta) |

Periods: `today`, `yesterday`, `last_7_days` (the 7 complete days before today), `last_30_days`, `this_month`, `last_month`, in your account's reporting time zone. Or pass `start_date` + `end_date` (`YYYY-MM-DD`). Money is returned in your account currency, not micros.

## What it cannot do

This server only reads what Google's AdMob API exposes. Many console settings are **not available through any API**, so it cannot show or change them: payments and payment profile, blocking controls, privacy & messaging (consent), app-ads.txt status, policy center, account and user settings. It cannot delete anything, and its changes cover only apps, ad units, ad unit mappings and mediation groups (see Making changes). The v1beta tools (mediation lists and all write tools) use an API version Google may change, and Google may restrict them: on a real account the mediation list returned HTTP 403 (limited access) while accounts, apps, ad units and reports worked.

## Making changes

Six tools, all using AdMob API v1beta: `admob_create_app`, `admob_create_ad_unit`, `admob_create_ad_unit_mapping`, `admob_create_mediation_group`, `admob_update_mediation_group`, `admob_update_mediation_group_lines` (eCPM floor, mode, name, enabled state, mappings of the ad source lines; add lines; lines are never removed, only disabled). Ad units and apps cannot be edited after creation: Google's API only creates them.

**Google restriction:** the API's write methods are *limited access*. They return HTTP 403 unless Google has enabled them for your account (ask your AdMob account manager). Reading and reports work without this.

The sign-in in Setup asks for `admob.monetization` in addition to read access. If you want a read-only token, add `--read-only` to the `auth` command; the write tools then fail with an explanatory error.

Safety: every write tool first returns a **preview** of the exact request (`confirm=false`, the default) and changes nothing; it sends the request only when called again with `confirm=true`. Mediation groups are created **disabled** unless you ask otherwise. `admob_update_mediation_group_lines` first reads the group's current lines and sends all of them back with your changes, so untouched lines stay as they are. This server cannot undo or delete: revert changes in the AdMob console.

## Status

Early release, available from **npm** and from this **GitHub** repository (no plugin marketplace entry). The unit and mocked end-to-end tests pass; please report any rough edges.

Requirements: Node.js 20.3+ and an AdMob account (git only for the GitHub route).

## Setup (once, about 10 minutes)

1. **Google Cloud**: create or choose a project, enable the **AdMob API**, configure the OAuth consent screen, and create an OAuth client of type **Desktop app**. Note the client ID and secret.
   - While the consent screen is in "Testing" status, refresh tokens expire after 7 days. Publish the app for a durable token.
2. **Sign in once** and store the credentials on your machine (type the secret in your own terminal, never into a chat):
   ```bash
   ADMOB_CLIENT_ID=... ADMOB_CLIENT_SECRET=... npx -y ad-revenue-reports-mcp auth --save
   ```
   Open the printed URL and approve read and write access (add `--read-only` to the command for read access only). The credentials are saved to `~/.config/ad-revenue-reports-mcp/credentials.json` (or `$XDG_CONFIG_HOME/...`), readable only by you (mode 600). Nothing else is written.
3. **Register it with your client.** No environment variables are needed after step 2.

**Claude Code:**
```bash
claude mcp add admob --scope user -- npx -y ad-revenue-reports-mcp
```
Start a new Claude Code session afterwards; the `admob_*` tools appear there.

**Claude Desktop and other MCP clients:**
```json
{
  "mcpServers": {
    "admob": { "command": "npx", "args": ["-y", "ad-revenue-reports-mcp"] }
  }
}
```

**Update:** `npx -y` fetches the latest published version when it is not cached; restart your client.

### From GitHub instead of npm

```bash
git clone https://github.com/OrhanArslan/ad-revenue-reports-mcp.git ~/mcp/ad-revenue-reports-mcp
cd ~/mcp/ad-revenue-reports-mcp && npm install && npm run build
ADMOB_CLIENT_ID=... ADMOB_CLIENT_SECRET=... node dist/index.js auth --save
claude mcp add admob --scope user -- node ~/mcp/ad-revenue-reports-mcp/dist/index.js
```
Use the absolute path in other clients' config. Update with `git pull && npm install && npm run build`. (`npx github:...` does not work: current npm versions disable git installs by default.)

**Prefer no file on disk?** Run `auth` without `--save` (it prints the refresh token) and pass `ADMOB_CLIENT_ID`, `ADMOB_CLIENT_SECRET`, `ADMOB_REFRESH_TOKEN` in the client's `env` instead. Environment variables take precedence over the file.

## Privacy

The server runs on your machine. The only network calls go to `oauth2.googleapis.com` and `admob.googleapis.com`, and no telemetry is sent anywhere. Credentials live in your environment or, if you used `auth --save`, in a file only you can read; delete it any time to sign out, and revoke access at https://myaccount.google.com/permissions.

**Report data reaches your AI assistant.** Whatever a tool returns (earnings, impressions, app and ad unit IDs) becomes part of your conversation and is processed by the AI service you use with this server, under that service's own terms and privacy policy. You are responsible for making sure that sharing your AdMob data this way is compatible with your agreements with Google and anyone else involved. Use an assistant and plan you are comfortable sharing that data with.

## Disclaimer

Provided "as is" under the MIT license, without warranty. Report figures come straight from the AdMob API and are estimates; recent days can still change and may differ from the AdMob console and from final payments. Do not use this server's output as the sole basis for financial, tax or accounting decisions. This project is not endorsed by Google; use of the AdMob API is subject to Google's own terms and policies, which you accept when you create your OAuth client.

## Development

```bash
npm install && npm run build
npm run check   # build + unit + smoke + e2e, all offline; smoke adds a live call if the three ADMOB_* vars are set
npx @modelcontextprotocol/inspector node dist/index.js
```

## Notes

- Report `timeZone` is not sent: the API currently supports only `America/Los_Angeles`, and the account default applies.
- `AD_TYPE` dimension cannot be combined with `AD_REQUESTS`, `MATCH_RATE`, `IMPRESSION_RPM`.
- Quotas: https://developers.google.com/admob/api/quotas

## License

MIT
