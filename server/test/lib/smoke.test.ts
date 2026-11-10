import { expect, test } from "bun:test";
import { serverName } from "../../src/index";

test("server resolves the shared package", () => {
  expect(serverName).toBe("satlink-server");
});
