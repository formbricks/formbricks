// @vitest-environment node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const script = readFileSync(join(import.meta.dirname, "next-start.sh"), "utf8");
const heapSplit = /# heap-split:start\n([\s\S]*?)# heap-split:end/.exec(script)?.[1] ?? "";

const halve = (nodeOptions: string): string => {
  const result = spawnSync("sh", ["-c", `${heapSplit}\nhalve_heap_option "$1"`, "sh", nodeOptions], {
    encoding: "utf8",
  });
  expect(result.status).toBe(0);
  return result.stdout;
};

describe("the heap budget in split mode", () => {
  test.each([
    ["--max-old-space-size=2048", "--max-old-space-size=1024"],
    ["--max_old_space_size=8192", "--max-old-space-size=4096"],
    [
      "--enable-source-maps --max-old-space-size=1001 --trace-warnings",
      "--enable-source-maps --max-old-space-size=500 --trace-warnings",
    ],
    // Never below what Node.js needs to start.
    ["--max-old-space-size=100", "--max-old-space-size=64"],
    // No explicit limit: Node.js sizes each heap from the container's memory.
    ["--enable-source-maps", "--enable-source-maps"],
  ])("%s becomes %s", (given, expected) => {
    expect(halve(given)).toBe(expected);
  });

  test("the start script halves it only in split mode, before it starts the API server", () => {
    expect(heapSplit).toContain("halve_heap_option()");
    const split = script.slice(script.indexOf('= "split" ]; then', script.indexOf("# heap-split:end")));
    expect(split.indexOf("halve_heap_option")).toBeGreaterThan(-1);
    expect(split.indexOf("halve_heap_option")).toBeLessThan(
      split.indexOf("exec node apps/web/dist/api-server/index.mjs")
    );
  });

  test("the variables the API server sets for Next.js are cleared before either server starts", () => {
    const cleared = script.indexOf("unset FORMBRICKS_BEHIND_API_SERVER FORMBRICKS_NEXT_SOCKET");
    expect(cleared).toBeGreaterThan(-1);
    expect(cleared).toBeLessThan(script.indexOf("exec node apps/web/dist/api-server/index.mjs"));
    expect(cleared).toBeLessThan(script.lastIndexOf("exec node"));
  });
});
