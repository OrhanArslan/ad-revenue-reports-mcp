# Security policy

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's private vulnerability reporting: **Security → Report a vulnerability** on this repository. You will get a first answer within 7 days.

## Scope and design

- OAuth scopes: `admob.readonly` and `admob.monetization` (the latter for the six create/update tools). `auth --read-only` requests only the first.
- Every write tool previews the request first and sends it only with `confirm=true`. There is no delete tool.
- Credentials come from the environment (`ADMOB_CLIENT_ID`, `ADMOB_CLIENT_SECRET`, `ADMOB_REFRESH_TOKEN`) or from a file in your config directory that is created only if you run `auth --save` (mode 0600, directory 0700). They are never logged or sent anywhere except Google.
- Network calls go only to `oauth2.googleapis.com` and `admob.googleapis.com`. There is no telemetry.
- If a refresh token leaks, revoke it at https://myaccount.google.com/permissions and run the `auth --save` step from the README again. To sign out locally, delete `~/.config/ad-revenue-reports-mcp/credentials.json`.
