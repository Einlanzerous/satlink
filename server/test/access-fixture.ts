import { sign } from "hono/jwt";
import {
  ASSERTION_HEADER,
  createAccessGate,
  parseAllowedEmails,
  type AccessGate,
  type AccessOptions,
} from "../src/lib/access";

// Fixture JWKS and signed tokens for the Access origin check. Reserved example domains only; the
// keys are generated per process and never leave it.

export const TEAM_DOMAIN = "team.example.test";
export const ISSUER = `https://${TEAM_DOMAIN}`;
export const AUD = "aud-tag-0123456789abcdef";
export const OWNER = "owner@example.test";
/** A fixed instant, so token times and the cache's clock agree without the wall clock. */
export const T0 = Date.UTC(2026, 10, 13, 12, 0, 0);
export const T0_S = T0 / 1000;

type Jwk = Record<string, unknown>;

async function rsaKeyPair(kid: string) {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const priv = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as Jwk;
  const pub = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as Jwk;
  return {
    kid,
    privateKey: { ...priv, kid, alg: "RS256" } as Jwk,
    publicKey: { ...pub, kid, alg: "RS256", use: "sig" } as Jwk,
  };
}

export const KEY_A = await rsaKeyPair("kid-a");
/** A second key, served only once a test says Cloudflare rotated. */
export const KEY_B = await rsaKeyPair("kid-b");
/** Signs tokens the JWKS never lists. */
export const KEY_ROGUE = await rsaKeyPair("kid-a");

export const jwksBody = (...keys: { publicKey: Jwk }[]) =>
  JSON.stringify({ keys: keys.map((k) => k.publicKey) });

export type Claims = Record<string, unknown>;

export function validClaims(over: Claims = {}): Claims {
  return {
    iss: ISSUER,
    aud: [AUD],
    email: OWNER,
    iat: T0_S - 10,
    nbf: T0_S - 10,
    exp: T0_S + 3600,
    ...over,
  };
}

/** Drop a claim: `{ exp: undefined }` is not enough, a signed token must lack the key. */
export function claimsWithout(...names: string[]): Claims {
  const c = validClaims();
  for (const n of names) delete c[n];
  return c;
}

export function signToken(claims: Claims = validClaims(), key = KEY_A): Promise<string> {
  return sign(claims, key.privateKey as never);
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

/** A token with a hand-written header and a signature that need not be real. */
export function rawToken(header: Claims, claims: Claims = validClaims(), signature = "c2ln") {
  return `${b64(header)}.${b64(claims)}.${signature}`;
}

/** A really-signed token under a given alg, for the algorithms the check must refuse. */
export async function signedWith(alg: "HS256" | "ES256", claims: Claims = validClaims()) {
  const head = b64({ alg, typ: "JWT", kid: KEY_A.kid });
  const body = b64(claims);
  const data = new TextEncoder().encode(`${head}.${body}`);
  let sig: ArrayBuffer;
  if (alg === "HS256") {
    // The classic confusion attack: the public key's text used as the HMAC secret.
    const secret = new TextEncoder().encode(JSON.stringify(KEY_A.publicKey));
    const k = await crypto.subtle.importKey(
      "raw",
      secret,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    sig = await crypto.subtle.sign("HMAC", k, data);
  } else {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
      "sign",
    ]);
    sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, data);
  }
  return `${head}.${body}.${Buffer.from(sig).toString("base64url")}`;
}

export type FakeCerts = {
  fetch: typeof fetch;
  calls: { url: string; init: RequestInit | undefined }[];
  /** What the next fetch does; the default serves KEY_A. */
  respond: (init: RequestInit | undefined) => Promise<Response>;
};

export function fakeCerts(): FakeCerts {
  const certs: FakeCerts = {
    calls: [],
    respond: async () => new Response(jwksBody(KEY_A), { status: 200 }),
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      certs.calls.push({ url: String(url), init });
      return certs.respond(init);
    }) as typeof fetch,
  };
  return certs;
}

export function makeGate(over: Partial<AccessOptions> = {}): {
  gate: AccessGate;
  certs: FakeCerts;
  clock: { t: number };
  logs: string[];
} {
  const certs = fakeCerts();
  const clock = { t: T0 };
  const logs: string[] = [];
  const gate = createAccessGate({
    teamDomain: TEAM_DOMAIN,
    aud: AUD,
    allowedEmails: parseAllowedEmails(OWNER),
    fetch: certs.fetch,
    now: () => clock.t,
    log: (m) => logs.push(m),
    ...over,
  });
  return { gate, certs, clock, logs };
}

/** A gate and a header that passes it, for tests that are about something else. */
export async function passingAccess() {
  const { gate } = makeGate();
  const token = await signToken();
  return { access: gate.middleware, headers: { [ASSERTION_HEADER]: token } };
}

/** The three required Access variables, as dummies, for tests that parse an environment. */
export const ACCESS_ENV = {
  CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
  CF_ACCESS_AUD: AUD,
  ACCESS_ALLOWED_EMAILS: OWNER,
};
