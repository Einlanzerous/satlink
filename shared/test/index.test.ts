import { expect, test } from "bun:test";
import { SERVICE_NAME } from "../src/index";

test("shared exports the service name", () => {
  expect(SERVICE_NAME).toBe("satlink");
});
