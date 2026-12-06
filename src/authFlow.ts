/**
 * One-time helper: obtains a refresh token for the AdMob API via the OAuth2 loopback flow (with PKCE).
 *   ADMOB_CLIENT_ID=... ADMOB_CLIENT_SECRET=... npx -y ad-revenue-reports-mcp auth [--save]
 *   (from a clone: node dist/index.js auth [--save])
 * Without --save: prints the refresh token to stdout (copy it into your MCP client config as ADMOB_REFRESH_TOKEN).
 *                 Nothing is written to disk.
 * With --save:    stores client ID, secret and refresh token in a 0600 file in the user's config directory
 *                 (see credentials.ts), so the MCP server needs no env at all.
 * Asks for read AND write access (admob.readonly + admob.monetization) so the create/update tools work.
 * With --read-only: asks for admob.readonly only; the write tools then fail with a clear error.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { ADMOB_SCOPE, ADMOB_WRITE_SCOPE, TOKEN_URL } from "./auth.js";
import { requireEnv, saveCredentials } from "./credentials.js";

const save = process.argv.includes("--save");
const readOnly = process.argv.includes("--read-only");

const clientId = requireEnv("ADMOB_CLIENT_ID");
const clientSecret = requireEnv("ADMOB_CLIENT_SECRET");

const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const state = randomBytes(16).toString("hex");

const code = await new Promise<{ code: string; redirectUri: string }>((resolve, reject) => {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") {
      res.writeHead(404).end();
      return;
    }
    const returned = url.searchParams.get("code");
    if (url.searchParams.get("state") !== state || !returned) {
      res.writeHead(400).end("Invalid state or missing code.");
      server.close();
      reject(new Error(url.searchParams.get("error") ?? "Invalid state or missing code"));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain" }).end("AdMob authorization complete. You can close this tab.");
    const { port } = server.address() as { port: number };
    server.close();
    resolve({ code: returned, redirectUri: `http://127.0.0.1:${port}/callback` });
  });
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address() as { port: number };
    const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    auth.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: `http://127.0.0.1:${port}/callback`,
      response_type: "code",
      scope: readOnly ? ADMOB_SCOPE : `${ADMOB_SCOPE} ${ADMOB_WRITE_SCOPE}`,
      access_type: "offline",
      prompt: "consent",
      state,
      code_challenge: challenge,
      code_challenge_method: "S256"
    }).toString();
    console.error(
      `Open this URL in your browser and approve ${readOnly ? "read-only" : "read AND WRITE (create/change apps, ad units, mediation groups)"} AdMob access:\n\n${auth.toString()}\n`
    );
  });
});

const response = await fetch(TOKEN_URL, {
  method: "POST",
  body: new URLSearchParams({
    code: code.code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: code.redirectUri,
    grant_type: "authorization_code",
    code_verifier: verifier
  })
});
if (!response.ok) {
  console.error(`Token exchange failed (HTTP ${response.status}): ${await response.text()}`);
  process.exit(1);
}
const tokens = (await response.json()) as { refresh_token?: string };
if (!tokens.refresh_token) {
  console.error("Google returned no refresh token. Revoke the app at myaccount.google.com/permissions and retry.");
  process.exit(1);
}
if (save) {
  const path = saveCredentials({ clientId, clientSecret, refreshToken: tokens.refresh_token });
  console.error(`Success. Credentials saved to ${path} (readable only by you). The MCP server needs no env variables now.`);
} else {
  console.error("Success. Refresh token (keep it secret):");
  console.log(tokens.refresh_token);
}
process.exit(0);
