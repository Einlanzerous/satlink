import { describe, expect, test } from "bun:test";
import { parseEnv } from "../../src/env";
import { ACCESS_ENV } from "../access-fixture";

const URL = "postgres://u@db:5432/satlink";

describe("parseEnv", () => {
  test("applies the PORT default and leaves VERSION and GIT_SHA unset", () => {
    const env = parseEnv({ ...ACCESS_ENV, DATABASE_URL: URL });
    expect(env).toMatchObject({ PORT: 4015, DATABASE_URL: URL });
    expect(env.VERSION).toBeUndefined();
    expect(env.GIT_SHA).toBeUndefined();
  });

  test("a blank PORT is the default, a blank VERSION and GIT_SHA are unset", () => {
    const env = parseEnv({ ...ACCESS_ENV, DATABASE_URL: URL, PORT: "", VERSION: " ", GIT_SHA: "" });
    expect(env.PORT).toBe(4015);
    expect(env.VERSION).toBeUndefined();
    expect(env.GIT_SHA).toBeUndefined();
  });

  test("the host collector vars default, and the Aperture URL stays unset", () => {
    const env = parseEnv({
      ...ACCESS_ENV,
      DATABASE_URL: URL,
      HOST_DISK_MOUNTS: "",
      HOST_ROCM_SMI_BIN: " ",
    });
    expect(env.HOST_DISK_MOUNTS).toEqual(["/mnt/ssd_storage", "/data", "/"]);
    expect(env.HOST_ROCM_SMI_BIN).toBe("rocm-smi");
    expect(env.HOST_BACKUP_STATE_PATH).toBe("/var/lib/construct-backup/state.json");
    expect(env.HOST_APERTURE_URL).toBeUndefined();
    expect(
      parseEnv({ ...ACCESS_ENV, DATABASE_URL: URL, HOST_APERTURE_URL: " " }).HOST_APERTURE_URL,
    ).toBeUndefined();
  });

  test("real values are kept", () => {
    const env = parseEnv({
      ...ACCESS_ENV,
      DATABASE_URL: URL,
      PORT: "8080",
      VERSION: "1.2.3",
      GIT_SHA: "a",
    });
    expect(env).toMatchObject({ PORT: 8080, VERSION: "1.2.3", GIT_SHA: "a" });
  });

  test.each([undefined, "", "   ", "not a url"])("DATABASE_URL %p fails boot", (value) => {
    expect(() => parseEnv({ ...ACCESS_ENV, DATABASE_URL: value })).toThrow(/DATABASE_URL/);
  });

  test("a garbage PORT fails boot rather than falling back", () => {
    expect(() => parseEnv({ ...ACCESS_ENV, DATABASE_URL: URL, PORT: "abc" })).toThrow(/PORT/);
    expect(() => parseEnv({ ...ACCESS_ENV, DATABASE_URL: URL, PORT: "70000" })).toThrow(/PORT/);
  });

  test.each(["1e3", "0x10", " 80 ", "80.5", "-1", "+80"])("PORT %p is not plain digits", (port) => {
    expect(() => parseEnv({ ...ACCESS_ENV, DATABASE_URL: URL, PORT: port })).toThrow(/PORT/);
  });
});

describe("HOST (SATL-46)", () => {
  const parse = (HOST?: string) => parseEnv({ ...ACCESS_ENV, DATABASE_URL: URL, HOST });

  test("unset is 0.0.0.0, so a deployment is unchanged", () => {
    expect(parse().HOST).toBe("0.0.0.0");
  });

  test.each(["", "  "])("blank %p is the default", (blank) => {
    expect(parse(blank).HOST).toBe("0.0.0.0");
  });

  test.each([
    ["127.0.0.1", "127.0.0.1"],
    ["0.0.0.0", "0.0.0.0"],
    ["::1", "::1"],
    ["[::1]", "::1"],
    ["::", "::"],
    ["localhost", "localhost"],
    [" Satlink.Internal ", "satlink.internal"],
  ])("%p is accepted as %p", (raw, bound) => {
    expect(parse(raw).HOST).toBe(bound);
  });

  test.each([
    "http://127.0.0.1",
    "127.0.0.1:4015",
    "999.1.1.1",
    "10.0.1",
    "[127.0.0.1]",
    "[::1",
    "a b",
    "host/path",
    "*",
    "a,b",
    "-bad.example",
  ])("%p fails boot rather than falling back", (raw) => {
    expect(() => parse(raw)).toThrow(/HOST: must be an IPv4 or IPv6 address or a bare hostname/);
  });
});

describe("PRACTICES_GITHUB_TOKEN (SATL-35)", () => {
  test("unset and blank are both unset, so the scan reports unavailable", () => {
    expect(parseEnv({ ...ACCESS_ENV, DATABASE_URL: URL }).PRACTICES_GITHUB_TOKEN).toBeUndefined();
    expect(
      parseEnv({ ...ACCESS_ENV, DATABASE_URL: URL, PRACTICES_GITHUB_TOKEN: "  " })
        .PRACTICES_GITHUB_TOKEN,
    ).toBe(undefined);
    expect(
      parseEnv({ ...ACCESS_ENV, DATABASE_URL: URL, PRACTICES_GITHUB_TOKEN: "t" })
        .PRACTICES_GITHUB_TOKEN,
    ).toBe("t");
  });
});

describe("SWITCHYARD_ALLOW_HTTP_HOST (SATL-49)", () => {
  const parse = (url: string, allow?: string) =>
    parseEnv({
      ...ACCESS_ENV,
      DATABASE_URL: URL,
      SWITCHYARD_URL: url,
      SWITCHYARD_ALLOW_HTTP_HOST: allow,
    });

  test("an http URL whose hostname equals the allowed host is accepted, case-insensitively", () => {
    expect(parse("http://switchyard:4002", "switchyard").SWITCHYARD_URL).toBe(
      "http://switchyard:4002",
    );
    expect(parse("http://switchyard/", "switchyard").SWITCHYARD_URL).toBeDefined();
    expect(parse("http://SwitchYard:4002", "switchyard").SWITCHYARD_URL).toBeDefined();
    expect(parse("http://switchyard:4002", "SWITCHYARD").SWITCHYARD_URL).toBeDefined();
  });

  test("an unparseable URL fails validation without echoing its userinfo", () => {
    let message = "";
    try {
      parse("http://user:SECRETPW@evil%2f.x", "switchyard");
    } catch (e) {
      message = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    }
    expect(message).toContain("SWITCHYARD_URL");
    expect(message).not.toContain("SECRETPW");
  });

  test("lookalike and userinfo hosts are refused, naming the URL", () => {
    for (const bad of [
      "http://switchyard@evil/",
      "http://switchyard:pw@evil:4002/",
      "http://switchyard.evil.example",
      "http://switchyard-x",
      "http://xswitchyard",
      "http://evil/#switchyard",
      "http://evil/?h=switchyard",
      "http://evil",
    ]) {
      expect(() => parse(bad, "switchyard")).toThrow(/SWITCHYARD_URL/);
    }
  });

  test("the error says what is wrong", () => {
    expect(() => parse("http://switchyard:4002")).toThrow(/only for localhost.*use https/);
    expect(() => parse("http://evil", "switchyard")).toThrow(
      /does not equal SWITCHYARD_ALLOW_HTTP_HOST/,
    );
    expect(() => parse("http://switchyard", "sw*")).toThrow(
      /SWITCHYARD_ALLOW_HTTP_HOST.*bare hostname/,
    );
  });

  test("unset (or blank) leaves http loopback-only; loopback and https are unchanged", () => {
    for (const allow of [undefined, "", "  "]) {
      expect(() => parse("http://switchyard:4002", allow)).toThrow(/SWITCHYARD_URL/);
      expect(parse("http://localhost:4002", allow).SWITCHYARD_URL).toBeDefined();
      expect(parse("http://[::1]:4002", allow).SWITCHYARD_URL).toBeDefined();
    }
    expect(parse("http://127.0.0.1:4002", "switchyard").SWITCHYARD_URL).toBeDefined();
    expect(parse("https://switchyard.example.com", "switchyard").SWITCHYARD_URL).toBeDefined();
    expect(parse("https://elsewhere", "switchyard").SWITCHYARD_URL).toBeDefined();
  });

  test("query and fragment are still refused for the allowed host", () => {
    for (const bad of ["http://switchyard/?a=1", "http://switchyard/#x", "http://switchyard?"]) {
      expect(() => parse(bad, "switchyard")).toThrow(/SWITCHYARD_URL.*no query or fragment/);
    }
  });

  test("the allowed host must be one bare hostname", () => {
    for (const bad of [
      "http://switchyard",
      "switchyard:4002",
      "switchyard/",
      "*.example",
      "*",
      "a,b",
      "a b",
      "user@switchyard",
      ".switchyard",
      "switchyard.",
      "-switchyard",
    ]) {
      expect(() => parse("http://switchyard", bad)).toThrow(/SWITCHYARD_ALLOW_HTTP_HOST/);
    }
  });

  test("an allowed host with no URL is harmless", () => {
    expect(
      parseEnv({ ...ACCESS_ENV, DATABASE_URL: URL, SWITCHYARD_ALLOW_HTTP_HOST: "switchyard" })
        .SWITCHYARD_URL,
    ).toBeUndefined();
  });
});
