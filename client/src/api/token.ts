// INTERIM (SATL-16): the real access design (Cloudflare Access) is still undecided, so the
// board asks a person for the API's shared bearer token and keeps it for this tab only.
// sessionStorage, never localStorage: it dies with the tab, and a token left on disk would
// outlive the decision this is a stand-in for. It is never put in a URL or logged.
// Delete this module and the Connect form when SATL-16 lands.
const KEY = "satlink-api-token";

// Storage can be blocked and then throws; the session then runs unauthenticated and the
// server's 401 asks again, which is the honest outcome.
export function getToken(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function saveToken(token: string): void {
  try {
    sessionStorage.setItem(KEY, token);
  } catch {
    // Not stored: the next 401 asks again.
  }
}

export function clearToken(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing stored to clear.
  }
}
