import { describe, expect, test } from "bun:test";
import { parseEnv } from "../../src/env";

const URL = "postgres://u@db:5432/satlink";

describe("parseEnv", () => {
  test("applies the PORT default and leaves VERSION and GIT_SHA unset", () => {
    const env = parseEnv({ DATABASE_URL: URL });
    expect(env).toMatchObject({ PORT: 4015, DATABASE_URL: URL });
    expect(env.VERSION).toBeUndefined();
    expect(env.GIT_SHA).toBeUndefined();
  });

  test("a blank PORT is the default, a blank VERSION and GIT_SHA are unset", () => {
    const env = parseEnv({ DATABASE_URL: URL, PORT: "", VERSION: " ", GIT_SHA: "" });
    expect(env.PORT).toBe(4015);
    expect(env.VERSION).toBeUndefined();
    expect(env.GIT_SHA).toBeUndefined();
  });

  test("the host collector vars default, and the Aperture URL stays unset", () => {
    const env = parseEnv({ DATABASE_URL: URL, HOST_DISK_MOUNTS: "", HOST_ROCM_SMI_BIN: " " });
    expect(env.HOST_DISK_MOUNTS).toEqual(["/mnt/ssd_storage", "/data", "/"]);
    expect(env.HOST_ROCM_SMI_BIN).toBe("rocm-smi");
    expect(env.HOST_BACKUP_STATE_PATH).toBe("/var/lib/construct-backup/state.json");
    expect(env.HOST_APERTURE_URL).toBeUndefined();
    expect(
      parseEnv({ DATABASE_URL: URL, HOST_APERTURE_URL: " " }).HOST_APERTURE_URL,
    ).toBeUndefined();
  });

  test("real values are kept", () => {
    const env = parseEnv({ DATABASE_URL: URL, PORT: "8080", VERSION: "1.2.3", GIT_SHA: "a" });
    expect(env).toMatchObject({ PORT: 8080, VERSION: "1.2.3", GIT_SHA: "a" });
  });

  test.each([undefined, "", "   ", "not a url"])("DATABASE_URL %p fails boot", (value) => {
    expect(() => parseEnv({ DATABASE_URL: value })).toThrow(/DATABASE_URL/);
  });

  test("a garbage PORT fails boot rather than falling back", () => {
    expect(() => parseEnv({ DATABASE_URL: URL, PORT: "abc" })).toThrow(/PORT/);
    expect(() => parseEnv({ DATABASE_URL: URL, PORT: "70000" })).toThrow(/PORT/);
  });

  test.each(["1e3", "0x10", " 80 ", "80.5", "-1", "+80"])("PORT %p is not plain digits", (port) => {
    expect(() => parseEnv({ DATABASE_URL: URL, PORT: port })).toThrow(/PORT/);
  });
});
