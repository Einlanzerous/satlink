import type { OverviewEnv, OverviewResponse } from "@satlink/shared";
import { clearToken, getToken } from "./token";

/**
 * Why a read produced no data. A caller renders the class, never a raw error or a half-parsed
 * body: `unauthorized` (401), `server` (5xx), `network` (no answer, or too slow) and `invalid`
 * (an answer that is not the contract: another status, bad JSON, or the wrong shape).
 */
export type ApiError = "unauthorized" | "server" | "network" | "invalid";
export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

const TIMEOUT_MS = 10_000;

function baseUrl(): string {
  const base: unknown = import.meta.env.VITE_API_BASE;
  return typeof base === "string" && base !== "" ? base.replace(/\/+$/, "") : "/api";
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
): Promise<ApiResult<T>> {
  const qs = new URLSearchParams(query).toString();
  const headers: Record<string, string> = { Accept: "application/json" };
  const token = getToken();
  if (token !== null) headers.Authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(`${baseUrl()}${path}${qs === "" ? "" : `?${qs}`}`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { ok: false, error: "network" };
  }

  if (response.status === 401) {
    // A rejected token is worse than none: drop it so the form asks again.
    clearToken();
    return { ok: false, error: "unauthorized" };
  }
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Checks the envelope only: the per-reading unions are the server's contract and the views
// switch on `kind` exhaustively. A body missing a whole section is refused, not drawn.
function parseOverview(body: unknown, env: OverviewEnv): OverviewResponse | null {
  if (!isRecord(body)) return null;
  if (typeof body.generatedAt !== "string" || body.env !== env) return null;
  if (!isRecord(body.banner) || !isRecord(body.kpis) || !isRecord(body.box)) return null;
  if (!Array.isArray(body.services)) return null;
  return body as unknown as OverviewResponse;
}

export function getOverview(env: OverviewEnv): Promise<ApiResult<OverviewResponse>> {
  return apiGet("/overview", (body) => parseOverview(body, env), { env });
}
