/**
 * Credential lookup. Environment variables win; otherwise a file written by
 * `ad-revenue-reports-mcp auth --save` is used (mode 0600, in the user's config directory).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface Credentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export function credentialsPath(): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "ad-revenue-reports-mcp", "credentials.json");
}

const CLIENT_URL = "https://console.cloud.google.com/auth/clients";

/** Shown when the server has no credentials yet: the exact steps, so an assistant can relay them. */
const SETUP_HINT =
  "Sign-in is a one-time setup done in a terminal (not through this chat):\n" +
  `1. In Google Cloud (${CLIENT_URL}) enable the AdMob API, then create an OAuth client of type "Desktop app"; add your Google account as a test user. Download its JSON.\n` +
  '2. Run: ADMOB_CLIENT_ID=<client id> ADMOB_CLIENT_SECRET=<client secret> npx -y ad-revenue-reports-mcp auth --save\n' +
  "3. Open the printed URL, sign in and approve, then restart this MCP client.\n" +
  "Never paste the client secret into a chat. Details: README, Setup. " +
  "Alternative without a saved file: pass ADMOB_CLIENT_ID, ADMOB_CLIENT_SECRET and ADMOB_REFRESH_TOKEN in the MCP server's env.";

/** Shown by the auth command itself when the OAuth client is missing. */
const AUTH_HINT =
  `Create an OAuth client of type "Desktop app" in Google Cloud (${CLIENT_URL}) and run: ` +
  "ADMOB_CLIENT_ID=<client id> ADMOB_CLIENT_SECRET=<client secret> npx -y ad-revenue-reports-mcp auth --save (see README, Setup).";

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. ${AUTH_HINT}`);
  return value;
}

function readCredentialsFile(): Partial<Credentials> {
  const path = credentialsPath();
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Partial<Credentials>;
  } catch (error) {
    throw new Error(`${path} is not valid JSON (${error instanceof Error ? error.message : String(error)}). Delete it and run "auth --save" again.`);
  }
}

export function loadCredentials(): Credentials {
  const file = readCredentialsFile();
  const clientId = process.env.ADMOB_CLIENT_ID || file.clientId;
  const clientSecret = process.env.ADMOB_CLIENT_SECRET || file.clientSecret;
  const refreshToken = process.env.ADMOB_REFRESH_TOKEN || file.refreshToken;
  const missing = [
    !clientId && "ADMOB_CLIENT_ID",
    !clientSecret && "ADMOB_CLIENT_SECRET",
    !refreshToken && "ADMOB_REFRESH_TOKEN"
  ].filter(Boolean);
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(`No AdMob credentials yet (missing: ${missing.join(", ")}).\n${SETUP_HINT}`);
  }
  return { clientId, clientSecret, refreshToken };
}

export function saveCredentials(credentials: Credentials): string {
  const path = credentialsPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(credentials, null, 2) + "\n", { mode: 0o600 });
  chmodSync(path, 0o600); // writeFileSync keeps the old mode when the file already exists
  return path;
}
