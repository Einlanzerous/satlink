import { describe, expect, test } from "bun:test";
import { DEV_VERSION, resolveBuildIdentity } from "../../src/lib/build-identity";

const SHA = "08679beff57e82e4749793b73bd7337bfeb796e8";

describe("version resolution", () => {
  test.each([
    // [VERSION, reported]
    [undefined, DEV_VERSION],
    ["", DEV_VERSION],
    ["   ", DEV_VERSION],
    ["latest", DEV_VERSION],
    ["v1.2.3", DEV_VERSION],
    ["V1.2.3", DEV_VERSION],
    ["main", DEV_VERSION],
    ["1.2", DEV_VERSION],
    ["01.2.3", DEV_VERSION],
    ["1.2.3", "1.2.3"],
    ["0.0.1", "0.0.1"],
    ["1.10.0", "1.10.0"],
    [" 1.2.3 ", DEV_VERSION], // not repaired: the label keeps the raw string
    ["1.2.3\n", DEV_VERSION],
    ["2.0.0-rc.1", "2.0.0-rc.1"],
    ["1.2.3+build.5", "1.2.3+build.5"],
  ] as const)("VERSION %p reports %p", (raw, reported) => {
    expect(resolveBuildIdentity({ VERSION: raw }).version).toBe(reported);
  });
});

describe("sha resolution", () => {
  const release = "1.2.3";
  test.each([
    [undefined, null],
    ["", null],
    ["  ", null],
    ["08679be", null], // abbreviated is not a commit identity
    [SHA.toUpperCase(), null],
    [`${SHA}0`, null],
    ["z".repeat(40), null],
    [SHA, SHA],
    [` ${SHA} `, null],
  ] as const)("GIT_SHA %p reports %p, with a release or without", (raw, reported) => {
    expect(resolveBuildIdentity({ VERSION: release, GIT_SHA: raw }).sha).toBe(reported);
    expect(resolveBuildIdentity({ GIT_SHA: raw }).sha).toBe(reported);
  });

  test.each([undefined, "", "latest", "v1.2.3"])(
    "a dev build (VERSION %p) reports the commit it was built from",
    (version) => {
      expect(resolveBuildIdentity({ VERSION: version, GIT_SHA: SHA })).toEqual({
        version: "dev",
        sha: SHA,
      });
    },
  );
});

test("nothing set is the dev identity", () => {
  expect(resolveBuildIdentity({})).toEqual({ version: "dev", sha: null });
});

test("a release identity carries both fields", () => {
  expect(resolveBuildIdentity({ VERSION: "1.2.3", GIT_SHA: SHA })).toEqual({
    version: "1.2.3",
    sha: SHA,
  });
});
