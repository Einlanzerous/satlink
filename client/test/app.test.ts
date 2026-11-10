import { expect, test } from "bun:test";
import { appTitle } from "../src/app";

test("client derives its title from the shared service name", () => {
  expect(appTitle).toBe("Satlink");
});
