import { apiRequest } from "./api.js";

export interface Account {
  name: string;
  publisherId?: string;
  reportingTimeZone?: string;
  currencyCode?: string;
}

export interface ResolvedAccount {
  name: string;
  currencyCode?: string;
  timeZone: string;
}

// AdMob currently supports only this report time zone, so it is the safe fallback.
const FALLBACK_TIME_ZONE = "America/Los_Angeles";

let accountsPromise: Promise<Account[]> | undefined;

export function listAccounts(signal: AbortSignal): Promise<Account[]> {
  accountsPromise ??= apiRequest<{ account?: Account[] }>("GET", "accounts", { signal })
    .then(data => data.account ?? [])
    .catch(error => {
      accountsPromise = undefined; // do not cache a failure
      throw error;
    });
  return accountsPromise;
}

/** Uses the given account name, or the only account when there is exactly one. */
export async function resolveAccount(account: string | undefined, signal: AbortSignal): Promise<ResolvedAccount> {
  const accounts = await listAccounts(signal);
  if (account) {
    const found = accounts.find(a => a.name === account);
    return { name: account, currencyCode: found?.currencyCode, timeZone: found?.reportingTimeZone ?? FALLBACK_TIME_ZONE };
  }
  if (accounts.length === 1) {
    const [only] = accounts;
    return { name: only.name, currencyCode: only.currencyCode, timeZone: only.reportingTimeZone ?? FALLBACK_TIME_ZONE };
  }
  if (accounts.length === 0) {
    throw new Error("No AdMob account is accessible with these credentials. Sign in with the Google user that owns the AdMob account.");
  }
  throw new Error(
    `This Google user has ${accounts.length} AdMob accounts. Pass 'account' as one of: ${accounts.map(a => a.name).join(", ")}.`
  );
}
