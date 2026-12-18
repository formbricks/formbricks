import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

test("the published one-click script matches its sources", () => {
  const builder = fileURLToPath(new URL("../one-click/build.sh", import.meta.url));
  expect(() => execFileSync("bash", [builder, "--check"])).not.toThrow();
});
