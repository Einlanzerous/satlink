import type {
  AlertsResponse,
  BoxRange,
  BoxResponse,
  DeliveryResponse,
  EvalsResponse,
  OverviewEnv,
  OverviewResponse,
  PracticesResponse,
  ServiceRange,
  ServiceResponse,
} from "@satlink/shared";
import { signInRecovered } from "../lib/signin-reload";
import { isAlerts } from "./alerts-shape";
import { isBox } from "./box-shape";
import { isDelivery } from "./delivery-shape";
import { isEvals } from "./evals-shape";
import { isOverview } from "./overview-shape";
import { isPractices } from "./practices-shape";
import { isService } from "./service-shape";

/**
 * Why a read produced no data. A caller renders the class, never a raw error or a half-parsed
 * body: `unauthorized` (403, or 401), `server` (5xx), `network` (no answer, or too slow) and `invalid`
 * (an answer that is not the contract: another status, bad JSON, or the wrong shape), `not_found`
 * (404: the server's fixed answer for a name it does not know, never read for its body), `config`
 * (the API base is not one this page may call) and `signin` (the answer was a redirect, which the
 * API never sends: the Access session appears to have ended).
 */
export type ApiError =
  "unauthorized" | "server" | "network" | "invalid" | "not_found" | "config" | "signin";

/** What a failed request looked like, for the console. Never a body, a header or a cookie. */
export interface FailureDetail {
  /** The API path, without the query. */
  path: string;
  /** Absent when no answer arrived. */
  status?: number;
  responseType?: string;
}

export type ApiResult<T> =
  { ok: true; data: T } | { ok: false; error: ApiError; detail?: FailureDetail };

const TIMEOUT_MS = 10_000;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The API base, or null when it is one this page must not call: an absolute http:// address
 * that is not loopback would send the Access session in the clear. A relative base is same-origin, and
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
 * data. A redirect is not followed: the edge answers a lapsed Access session with a 302 to its
 * cross-origin login, which `fetch` would fail to follow and report as a network failure, so it
 * is answered as `signin` instead. The Service board (SATL-47) reuses this with its own `parse`.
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

  let response: Response;
  try {
    response = await fetch(`${base}${path}${qs === "" ? "" : `?${qs}`}`, {
      headers,
      cache: "no-store",
      redirect: "manual",
      signal:
        signal === undefined
          ? AbortSignal.timeout(TIMEOUT_MS)
          : AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
  } catch {
    return { ok: false, error: "network", detail: { path } };
  }

  const failed = (error: ApiError): ApiResult<T> => ({
    ok: false,
    error,
    detail: { path, status: response.status, responseType: response.type },
  });

  // Before any status check: an opaque redirect has status 0 and nothing readable.
  if (response.type === "opaqueredirect") return failed("signin");
  // The origin answers 403 to a request without a valid Access assertion.
  if (response.status === 401 || response.status === 403) return failed("unauthorized");
  if (response.status === 404) return failed("not_found");
  if (response.status >= 500) return failed("server");
  if (!response.ok) return failed("invalid");

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return failed("invalid");
  }
  const data = parse(body);
  if (data === null) return failed("invalid");
  signInRecovered(path);
  return { ok: true, data };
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

export function getEvals(signal?: AbortSignal): Promise<ApiResult<EvalsResponse>> {
  return apiGet("/evals", (body) => (isEvals(body) ? body : null), {}, signal);
}

export function getBox(range: BoxRange, signal?: AbortSignal): Promise<ApiResult<BoxResponse>> {
  return apiGet("/box", (body) => (isBox(body, range) ? body : null), { range }, signal);
}

export function getDelivery(signal?: AbortSignal): Promise<ApiResult<DeliveryResponse>> {
  return apiGet("/delivery", (body) => (isDelivery(body) ? body : null), {}, signal);
}

export function getAlerts(signal?: AbortSignal): Promise<ApiResult<AlertsResponse>> {
  return apiGet("/alerts", (body) => (isAlerts(body) ? body : null), {}, signal);
}

/** The name is a path segment: encoded here, so no name can add a segment or a query. */
export function getService(
  name: string,
  env: OverviewEnv,
  range: ServiceRange,
  signal?: AbortSignal,
): Promise<ApiResult<ServiceResponse>> {
  return apiGet(
    `/services/${encodeURIComponent(name)}`,
    (body) => (isService(body, name, env) ? body : null),
    { env, range },
    signal,
  );
}

/**
 * The running build's version (`GET /api/version`). `dev` is a real answer (an unstamped build);
 * anything that is not a non-empty string is `invalid`, so the footer never draws a made-up one.
 */
export function getVersion(signal?: AbortSignal): Promise<ApiResult<string>> {
  return apiGet(
    "/version",
    (body) => {
      const v =
        typeof body === "object" && body !== null ? (body as { version?: unknown }).version : null;
      return typeof v === "string" && v !== "" ? v : null;
    },
    {},
    signal,
  );
}
