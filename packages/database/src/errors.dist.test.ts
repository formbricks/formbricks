import { existsSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

/*
 * What consumers get is the build, not `src/`. Two things about `dist/src/errors.*` break them without
 * failing anything else, so they are asserted on the output. The task graph builds the package before
 * its tests (docs/agents/monorepo-builds.md).
 */
const dist = (path: string) => new URL(`../dist/${path}`, import.meta.url);

describe("the built @formbricks/database/errors entry", () => {
  test("imports the Prisma runtime from the prisma entry instead of bundling its own", () => {
    // Every guard is an `instanceof` against the one error class `@formbricks/database/prisma` exports. A copy
    // bundled into this entry would make each guard answer false for an error the real client threw.
    expect(readFileSync(dist("src/errors.js"), "utf8")).toMatch(/from\s+["']\.\/prisma\.js["']/);
    expect(readFileSync(dist("src/errors.cjs"), "utf8")).toMatch(/require\(["']\.\/prisma\.cjs["']\)/);
    for (const entry of ["src/errors.js", "src/errors.cjs"]) {
      expect(readFileSync(dist(entry), "utf8")).not.toMatch(/class\s+\w*PrismaClientKnownRequestError/);
    }
  });

  test("ships the declaration its own declarations import", () => {
    // `dist/src/errors.d.ts` imports `PrismaErrorType` from `../types/error.js`. When that file is missing,
    // a consumer's `skipLibCheck` hides the failed import and every `PrismaErrorType` parameter becomes `any`.
    const declarations = readFileSync(dist("src/errors.d.ts"), "utf8");

    expect(declarations).toContain("../types/error.js");
    expect(existsSync(dist("types/error.d.ts"))).toBe(true);
  });
});
