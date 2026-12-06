import { getAccessToken } from "./auth.js";

export const API_ROOT = "https://admob.googleapis.com";
export type ApiVersion = "v1" | "v1beta";

function httpErrorMessage(status: number, detail: string, write: boolean, beta: boolean): string {
  const suffix = detail ? ` Details: ${detail}` : "";
  switch (status) {
    case 400:
      return `AdMob rejected the request as invalid.${suffix}`;
    case 401:
      return `AdMob rejected the access token. Re-run the "auth --save" step from the README.${suffix}`;
    case 403:
      if (write) {
        return `Permission denied for a write call. Creating or changing AdMob resources through the API is limited access: Google must enable it for your account (ask your AdMob account manager), and your sign-in must include write access: re-run "auth --save" (without --read-only) so the admob.monetization scope is granted.${suffix}`;
      }
      if (beta) {
        return `Permission denied. This v1beta endpoint is limited access: Google must enable it for your account (ask your AdMob account manager). Reports and the app / ad unit lists (v1) are not affected.${suffix}`;
      }
      return `Permission denied. Enable the "AdMob API" in the Google Cloud project of your OAuth client and make sure the signed-in Google user has access to this AdMob account.${suffix}`;
    case 404:
      return `Not found. Use admob_list_accounts to get valid account names (accounts/pub-...).${suffix}`;
    case 429:
      return `AdMob API quota exceeded. Wait a minute, then retry with a smaller date range or fewer rows.${suffix}`;
    default:
      return `The AdMob API returned HTTP ${status}.${suffix}`;
  }
}

export class ApiError extends Error {
  constructor(readonly status: number, detail = "", write = false, beta = false) {
    super(httpErrorMessage(status, detail, write, beta));
  }
}

async function extractDetail(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { message?: string } };
    return body.error?.message ?? "";
  } catch {
    return "";
  }
}

export async function apiRequest<T>(
  method: "GET" | "POST" | "PATCH",
  path: string,
  options: { query?: Record<string, string | number | undefined>; body?: unknown; signal: AbortSignal; version?: ApiVersion; write?: boolean }
): Promise<T> {
  const url = new URL(`${API_ROOT}/${options.version ?? "v1"}/${path}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  const token = await getAccessToken(options.signal);

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {})
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(60_000)])
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error("The AdMob API did not respond within 60 seconds. Narrow the date range or reduce dimensions.");
    }
    throw error;
  }
  if (!response.ok) throw new ApiError(response.status, await extractDetail(response), options.write ?? false, options.version === "v1beta");
  return (await response.json()) as T;
}
