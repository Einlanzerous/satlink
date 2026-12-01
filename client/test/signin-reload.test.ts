import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { RELOAD_SPACING_MS, reloadForSignIn, signInRecovered } from "../src/lib/signin-reload";

const reload = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  vi.spyOn(window.location, "reload").mockImplementation(reload);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  reload.mockReset();
});

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe("the automatic reload", () => {
  test("a path that caused one cannot cause another, however long the tab stays open", () => {
    reloadForSignIn("/overview");
    expect(reload).toHaveBeenCalledTimes(1);
    reloadForSignIn("/overview");
    later(RELOAD_SPACING_MS * 100);
    reloadForSignIn("/overview");
    // Another path succeeding releases nothing.
    signInRecovered("/practices");
    reloadForSignIn("/overview");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test("at most one every 10 minutes, whatever the path", () => {
    reloadForSignIn("/overview");
    later(RELOAD_SPACING_MS - 1);
    reloadForSignIn("/practices");
    expect(reload).toHaveBeenCalledTimes(1);
    later(1);
    reloadForSignIn("/practices");
    expect(reload).toHaveBeenCalledTimes(2);
    // Both are latched now.
    later(RELOAD_SPACING_MS);
    reloadForSignIn("/overview");
    reloadForSignIn("/practices");
    expect(reload).toHaveBeenCalledTimes(2);
  });

  test("a success of the path re-arms it, still not within 10 minutes", () => {
    reloadForSignIn("/overview");
    signInRecovered("/overview");
    later(RELOAD_SPACING_MS - 1);
    reloadForSignIn("/overview");
    expect(reload).toHaveBeenCalledTimes(1);
    later(1);
    reloadForSignIn("/overview");
    expect(reload).toHaveBeenCalledTimes(2);
  });

  test.each(["getItem", "setItem"] as const)("%s throwing means no reload", (method) => {
    const refuse = () => {
      throw new DOMException("denied", "SecurityError");
    };
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      setItem: () => undefined,
      [method]: refuse,
    });
    reloadForSignIn("/overview");
    signInRecovered("/overview");
    expect(reload).not.toHaveBeenCalled();
  });

  test("a record that cannot be read means no reload", () => {
    for (const raw of ["not json", "{}", '{"at":"x","paths":[]}', "null"]) {
      sessionStorage.setItem("satlink:signin-reload", raw);
      reloadForSignIn("/overview");
    }
    // "null" parses to nothing this module wrote.
    expect(reload).not.toHaveBeenCalled();
  });
});
