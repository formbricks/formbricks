import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { LOOSE_SCHEMA_ALLOWLIST } from "@formbricks/config-oxlint/base";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * `formbricks/no-loose-schema` (ENG-7450, ENG-7127's class): a zod schema that keeps unknown keys,
 * flagged where it is declared, outside the files in `LOOSE_SCHEMA_ALLOWLIST`
 * (packages/config-oxlint/base.mjs). The rule sits in `base.mjs`, which every tier shares.
 */

const root = fileURLToPath(new URL("..", import.meta.url));
const RULE = "formbricks/no-loose-schema";
const header = 'import { z } from "zod";\n';

// Each reports `RULE` once.
const banned: Record<string, string> = {
  "passthrough.ts": `${header}export const S = z.object({ name: z.string() }).passthrough();\n`,
  "loose.ts": `${header}export const S = z.object({ name: z.string() }).loose();\n`,
  "loose-object.ts": `${header}export const S = z.looseObject({ name: z.string() });\n`,
  "catchall-named-schema.ts": `${header}declare const ZBase: z.ZodObject<{}>;
declare const rest: z.ZodType;
export const S = ZBase.catchall(rest);
`,
  "catchall-local-schema.ts": `${header}const base = z.object({ a: z.string() });
const rest = z.unknown();
export const S = base.catchall(rest);
`,
  "catchall-local-from-zname.ts": `${header}declare const ZBase: z.ZodObject<{}>;
declare const rest: unknown;
const base = ZBase.extend({});
export const S = base.catchall(rest as z.ZodType);
`,
  // A method named never that is not zod's: the object stays open.
  "catchall-fake-never.ts": `${header}declare const fallback: { never: () => z.ZodString };
export const S = z.object({ a: z.string() }).catchall(fallback.never());
`,
  "catchall.ts": `${header}export const S = z.object({ name: z.string() }).catchall(z.unknown());\n`,
};

const allowed: Record<string, string> = {
  "strict.ts": `${header}export const S = z.object({ name: z.string() }).strict();\n`,
  "plain-object.ts": `${header}export const S = z.object({ name: z.string() });\n`,
  // Another library's catchall: not a zod chain.
  "catchall-other-library.ts": `declare const handlers: { catchall: (fallback: unknown) => unknown };
declare const fallback: unknown;
export const routes = handlers.catchall(fallback);
`,
  "catchall-imported-never.ts": `import { z, never } from "zod";
export const S = z.object({ a: z.string() }).catchall(never());
`,
  // A same-named parameter in another function is not the zod binding.
  "catchall-shadowed-name.ts": `${header}export const schema = () => {
  const base = z.object({ a: z.string() });
  return base;
};
export const route = (base: { catchall: (fallback: unknown) => unknown }, fallback: unknown) =>
  base.catchall(fallback);
`,
  "catchall-never.ts": `${header}export const S = z.object({ name: z.string() }).catchall(z.never());\n`,
  // A path in the allowlist, as the fixture helper nests it under the workspace.
  "apps/web/modules/mcp/tools/output-schemas.ts": `${header}export const S = z.looseObject({});\n`,
};

let results: Record<string, FixtureDiagnostic[]>;
const hits = (file: string) => results[file].filter((diagnostic) => diagnostic.ruleId === RULE);

describe(RULE, () => {
  beforeAll(() => {
    results = lintFixtures(`${root}apps/web`, { ...banned, ...allowed });
  }, 120_000);

  test.each(Object.keys(banned))("reports %s", (file) => {
    expect(hits(file)).toEqual([expect.objectContaining({ severity: "error" })]);
  });

  test.each(Object.keys(allowed))("allows %s", (file) => {
    expect(hits(file)).toEqual([]);
  });

  // The allowlist only shrinks: adding a file means changing this snapshot, which a reviewer sees.
  test("the allowlist is frozen", () => {
    expect(Object.keys(LOOSE_SCHEMA_ALLOWLIST).toSorted()).toEqual([
      "apps/web/app/api/v3/lib/bounded-parse.test.ts",
      "apps/web/modules/custom-css/lib/service.ts",
      "apps/web/modules/mcp/tools/output-schemas.ts",
      "apps/web/modules/mcp/tools/response-schemas.ts",
      "apps/web/modules/mcp/tools/survey-output-schemas.ts",
      "apps/web/modules/mcp/tools/tag-output-schemas.ts",
      "packages/workflows/src/handlers/run-detail.ts",
    ]);
  });

  test.each(Object.entries(LOOSE_SCHEMA_ALLOWLIST))(
    "the allowlisted %s exists and has a reason",
    (file, reason) => {
      expect(existsSync(`${root}${file}`)).toBe(true);
      expect(reason.trim()).not.toBe("");
    }
  );
});
