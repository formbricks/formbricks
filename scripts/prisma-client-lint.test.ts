import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

const webDir = fileURLToPath(new URL("../apps/web/", import.meta.url));
const databaseDir = fileURLToPath(new URL("../packages/database/", import.meta.url));
const schemasDir = fileURLToPath(new URL("../packages/api-v3-schemas/", import.meta.url));
const loggerDir = fileURLToPath(new URL("../packages/logger/", import.meta.url));

const bannedImports = [
  'import { Prisma } from "@prisma/client";',
  'import type { PrismaClientKnownRequestError } from "@prisma/client";',
  'import { PrismaClientKnownRequestError } from "@prisma/client/runtime/client";',
  'import { Prisma } from ".prisma/client";',
  'import { Prisma } from ".prisma/client/default";',
  'export { Prisma } from "@prisma/client";',
  'import * as prisma from "@prisma/client";',
];

const importErrors = (results: Record<string, FixtureDiagnostic[]>, file: string) =>
  results[file].filter((d) => d.ruleId === "no-restricted-imports");

describe("Prisma client import ban in the web oxlint config", () => {
  let results: Record<string, FixtureDiagnostic[]>;

  beforeAll(() => {
    // One oxlint run for every case, through apps/web's real config. Served code, a test and an
    // integration file each take a different override, and each must carry the ban.
    results = lintFixtures(webDir, {
      ...Object.fromEntries(bannedImports.map((source, index) => [`lib/banned-${index}.ts`, source])),
      "modules/ee/contacts/directories/lib/banned.ts": bannedImports[0],
      "lib/banned.test.ts": bannedImports[0],
      "integration/banned.ts": bannedImports[0],
      "lib/facade.ts": 'import { Prisma } from "@formbricks/database/prisma";',
      "lib/errors.ts": 'import { isUniqueConstraintError } from "@formbricks/database/errors";',
      "lib/lookalike.ts": 'import { client } from "@prisma/client-extensions";',
    });
  }, 30_000);

  test.each(bannedImports.map((source, index) => [source, index] as const))(
    "rejects %s",
    (_source, index) => {
      expect(importErrors(results, `lib/banned-${index}.ts`)).toEqual([
        expect.objectContaining({ severity: "error" }),
      ]);
    }
  );

  test.each(["modules/ee/contacts/directories/lib/banned.ts", "lib/banned.test.ts", "integration/banned.ts"])(
    "rejects it in %s, which takes a different override",
    (file) => {
      expect(importErrors(results, file)).toEqual([expect.objectContaining({ severity: "error" })]);
    }
  );

  test("permits the facade, the error guards and a package that only shares the name prefix", () => {
    expect(importErrors(results, "lib/facade.ts")).toEqual([]);
    expect(importErrors(results, "lib/errors.ts")).toEqual([]);
    expect(importErrors(results, "lib/lookalike.ts")).toEqual([]);
  });
});

describe("Prisma client import ban in the other workspaces", () => {
  const source = 'import { Prisma } from "@prisma/client";';

  test("rejects it in a package that takes only the shared tier", () => {
    const logger = lintFixtures(loggerDir, { "src/banned.ts": source });

    expect(importErrors(logger, "src/banned.ts")).toEqual([expect.objectContaining({ severity: "error" })]);
  });

  test("rejects it in a package whose own override replaces the rule's options", () => {
    const schemas = lintFixtures(schemasDir, { "src/banned.ts": source });

    expect(importErrors(schemas, "src/banned.ts")).toEqual([expect.objectContaining({ severity: "error" })]);
  });

  test("allows it in packages/database, which owns the client", () => {
    const database = lintFixtures(databaseDir, { "src/banned.ts": source });

    expect(importErrors(database, "src/banned.ts")).toEqual([]);
  });
});
