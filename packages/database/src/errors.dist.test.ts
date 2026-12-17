import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";

/*
 * Consumers get the build, not `src/`: `@formbricks/database/errors` resolves to `dist/src/errors.{js,cjs}`
 * and `@formbricks/database/prisma` to its sibling. Every guard is an `instanceof` against the one error
 * class the prisma entry exports, so a build that gave `errors` its own copy of that class would answer
 * false for an error the real client threw, and nothing else would fail. This drives the built guards with
 * errors made by the built prisma entry of the same format. The task graph builds the package before its
 * tests (docs/agents/monorepo-builds.md).
 */
const dist = resolve(dirname(fileURLToPath(import.meta.url)), "../dist");

type ErrorsModule = {
  isUniqueConstraintError: (error: unknown) => boolean;
  isForeignKeyConstraintError: (error: unknown) => boolean;
  isPrismaKnownRequestError: (error: unknown, ...codes: string[]) => boolean;
};
type PrismaModule = {
  Prisma: { PrismaClientKnownRequestError: new (message: string, init: object) => Error };
};
type Build = ErrorsModule & PrismaModule;

const importBuilt = async <T>(file: string): Promise<T> =>
  (await import(/* @vite-ignore */ pathToFileURL(resolve(dist, file)).href)) as T;

const requireBuilt = <T>(file: string): T => createRequire(import.meta.url)(resolve(dist, file)) as T;

const loadEsm = async (): Promise<Build> => ({
  ...(await importBuilt<ErrorsModule>("src/errors.js")),
  ...(await importBuilt<PrismaModule>("src/prisma.js")),
});

const loadCjs = (): Build => ({
  ...requireBuilt<ErrorsModule>("src/errors.cjs"),
  ...requireBuilt<PrismaModule>("src/prisma.cjs"),
});

const builds: [string, () => Build | Promise<Build>][] = [
  ["ESM", loadEsm],
  ["CJS", loadCjs],
];

describe.each(builds)("the built @formbricks/database/errors entry (%s)", (_format, load) => {
  const known = (build: Build, code: string) =>
    new build.Prisma.PrismaClientKnownRequestError("boom", { code, clientVersion: "test" });

  test("classifies an error thrown by the same build's prisma entry", async () => {
    const build = await load();

    expect(build.isUniqueConstraintError(known(build, "P2002"))).toBe(true);
    expect(build.isUniqueConstraintError(known(build, "P2003"))).toBe(false);
    expect(build.isForeignKeyConstraintError(known(build, "P2003"))).toBe(true);
    expect(build.isPrismaKnownRequestError(known(build, "P2025"), "P2025")).toBe(true);
  });

  test("does not classify a look-alike that is not the client's error class", async () => {
    const build = await load();

    expect(build.isUniqueConstraintError({ code: "P2002" })).toBe(false);
    expect(build.isUniqueConstraintError(Object.assign(new Error("dup"), { code: "P2002" }))).toBe(false);
  });
});

describe("the declarations of the built errors entry", () => {
  test("only import files the build wrote", () => {
    // `errors.d.ts` imports `PrismaErrorType` from `../types/error.js`. When that file is missing, a
    // consumer's `skipLibCheck` hides the failed import and every `PrismaErrorType` parameter becomes `any`.
    const declarations = readFileSync(resolve(dist, "src/errors.d.ts"), "utf8");
    const imported = [...declarations.matchAll(/from ['"](\.[^'"]+)\.js['"]/g)].map((match) => match[1]);

    expect(imported.length).toBeGreaterThan(0);
    for (const specifier of imported) {
      expect(existsSync(resolve(dist, "src", `${specifier}.d.ts`)), specifier).toBe(true);
    }
  });
});
