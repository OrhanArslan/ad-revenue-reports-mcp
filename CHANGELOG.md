# Changelog

## 1.3.2

- The "no credentials" error now lists the exact setup steps (Google Cloud OAuth client of type Desktop app, the `auth --save` command, restart) so an assistant can relay them. The `auth` command's own missing-client error points at the same steps.

## 1.3.1

- A 403 from a v1beta endpoint now says the endpoint is limited access (ask your AdMob account manager) instead of telling you to enable the AdMob API.
- Verified against a live AdMob account: accounts, apps, reports. v1beta mediation lists returned 403 on that account.

## 1.3.0

- Write tools are now always available (no opt-in). `auth` requests read and write scopes by default; `auth --read-only` requests read only. Removed `ADMOB_ENABLE_WRITES` and `auth --write`. Writes still preview first and need `confirm=true`.

## 1.2.0

- Write tools: `admob_create_app`, `admob_create_ad_unit`, `admob_create_ad_unit_mapping`, `admob_create_mediation_group`, `admob_update_mediation_group`, `admob_update_mediation_group_lines` (edit eCPM floors, mode, enabled state, mappings; add lines). Opt-in in this release (`auth --save --write` or `ADMOB_ENABLE_WRITES=1`); each previews the request and sends it only with `confirm=true`. Needs Google's limited-access write permission (otherwise HTTP 403, explained in the error).
- `auth --write` requests the extra `admob.monetization` scope.
- Not tested against a real account (mocked tests only).
- First npm release (`npx -y ad-revenue-reports-mcp`); also available from GitHub (clone, build, register). No plugin marketplace entry. 1.0.0 and 1.1.0 were GitHub-only.

## 1.1.0

- New `admob_revenue_summary`: period vs previous period with change, plus optional top-N breakdown.
- `account` is now optional everywhere (the only account is used; with several, the error lists them).
- Preset periods (`today`, `yesterday`, `last_7_days`, `last_30_days`, `this_month`, `last_month`) in the account's time zone, as an alternative to explicit dates.
- `auth --save` stores credentials in a 0600 file so the server needs no environment variables. Environment variables still take precedence.
- Prompt `admob_weekly_report`.
- Read-only v1beta tools: `admob_list_mediation_groups`, `admob_list_ad_sources`, `admob_list_adapters`, `admob_list_ad_unit_mappings`.
- `prepare` script builds the package on `npm install`.
- Unit tests for dates and credential storage.

## 1.0.0

- Initial release: `admob_list_accounts`, `admob_list_apps`, `admob_list_ad_units`, `admob_network_report`, `admob_mediation_report`.
- `auth` helper to obtain a read-only refresh token (OAuth loopback + PKCE).
