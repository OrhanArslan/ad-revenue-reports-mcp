/**
 * OAuth2 access-token provider. Exchanges a long-lived refresh token (from `auth`)
 * for short-lived access tokens and caches them in memory until shortly before expiry.
 */
import { loadCredentials } from "./credentials.js";

export const ADMOB_SCOPE = "https://www.googleapis.com/auth/admob.readonly";
/** Needed for creating/changing apps, ad units and mediation groups (Google grants API access per account). */
export const ADMOB_WRITE_SCOPE = "https://www.googleapis.com/auth/admob.monetization";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";

let cached: { token: string; expiresAt: number } | undefined;

export async function getAccessToken(signal: AbortSignal): Promise<string> {
  if (cached && cached.expiresAt - Date.now() > 60_000) return cached.token;

  const credentials = loadCredentials();
  const body = new URLSearchParams({
    client_id: credentials.clientId,
    client_secret: credentials.clientSecret,
    refresh_token: credentials.refreshToken,
    grant_type: "refresh_token"
  });
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    body,
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  });
  if (!response.ok) {
    throw new Error(
      `Google rejected the refresh token (HTTP ${response.status}). Re-run the "auth --save" step from the README ` +
        `to get a new one. Tokens of OAuth apps in "Testing" status expire after 7 days; publish the app to avoid this.`
    );
  }
  const data = (await response.json()) as { access_token: string; expires_in: number };
  cached = { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
  return cached.token;
}
