import type {
  OverviewEnv,
  OverviewResponse,
  PracticesResponse,
  ServiceResponse,
} from "@satlink/shared";
import { isOverview } from "./overview-shape";
import { isPractices } from "./practices-shape";
import { isService } from "./service-shape";
import { clearToken, getToken } from "./token";

/**
 * Why a read produced no data. A caller renders the class, never a raw error or a half-parsed
 * body: `unauthorized` (401), `server` (5xx), `network` (no answer, or too slow) and `invalid`
 * (an answer that is not the contract: another status, bad JSON, or the wrong shape), `not_found`
 * (404: the server's fixed answer for a name it does not know, never read for its body) and `config` (the API base is one the bearer token must not be sent to).
 */
export type ApiError = "unauthorized" | "server" | "network" | "invalid" | "not_found" | "config";
export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

const TIMEOUT_MS = 10_000;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The API base, or null when it is one the bearer must not go to: an absolute http:// address
 * that is not loopback would send the token in the clear. A relative base is same-origin, and
 * always allowed; so is https anywhere.
 */
export function resolveBase(): string | null {
  const raw: unknown = import.meta.env.VITE_API_BASE;
  const base = typeof raw === "string" && raw !== "" ? raw.replace(/\/+$/, "") : "/api";
  let url: URL;
  try {
    url = new URL(base, window.location.origin);
  } catch {
    return null;
  }
  if (url.protocol === "https:" || LOOPBACK.has(url.hostname)) return base;
  return base.startsWith("/") && url.origin === window.location.origin ? base : null;
}

/**
 * One authenticated GET under the API base. `parse` is the boundary check: it returns the typed
 * value or null, and null is `invalid`, so a body that is not the contract is never presented as
 * data. The Service board (SATL-47) reuses this with its own `parse`.
 */
export async function apiGet<T>(
  path: string,
  parse: (body: unknown) => T | null,
  query: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<ApiResult<T>> {
  const base = resolveBase();
  if (base === null) return { ok: false, error: "config" };
  const qs = new URLSearchParams(query).toString();
  const headers: Record<string, string> = { Accept: "application/json" };
  const token = getToken();
  if (token !== null) headers.Authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(`${base}${path}${qs === "" ? "" : `?${qs}`}`, {
      headers,
      cache: "no-store",
      signal:
        signal === undefined
          ? AbortSignal.timeout(TIMEOUT_MS)
          : AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
  } catch {
    return { ok: false, error: "network" };
  }

  if (response.status === 401) {
    // A rejected token is worse than none: drop it so the form asks again.
    clearToken();
    return { ok: false, error: "unauthorized" };
  }
  if (response.status === 404) return { ok: false, error: "not_found" };
  if (response.status >= 500) return { ok: false, error: "server" };
  if (!response.ok) return { ok: false, error: "invalid" };

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { ok: false, error: "invalid" };
  }
  const data = parse(body);
  return data === null ? { ok: false, error: "invalid" } : { ok: true, data };
}

export function getOverview(
  env: OverviewEnv,
  signal?: AbortSignal,
): Promise<ApiResult<OverviewResponse>> {
  return apiGet("/overview", (body) => (isOverview(body, env) ? body : null), { env }, signal);
}

export function getPractices(signal?: AbortSignal): Promise<ApiResult<PracticesResponse>> {
  return apiGet("/practices", (body) => (isPractices(body) ? body : null), {}, signal);
}

/** The name is a path segment: encoded here, so no name can add a segment or a query. */
export function getService(
  name: string,
  env: OverviewEnv,
  signal?: AbortSignal,
): Promise<ApiResult<ServiceResponse>> {
  return apiGet(
    `/services/${encodeURIComponent(name)}`,
    (body) => (isService(body, name, env) ? body : null),
    { env },
    signal,
  );
}
