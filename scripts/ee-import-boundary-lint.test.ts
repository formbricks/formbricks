import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * `no-restricted-imports` Enterprise Edition boundary for `apps/web/modules/api/**` (ENG-2577).
 * OSS API code may reach `modules/ee/**` only through the `license-check` boundary. A later override in
 * apps/web/oxlint.config.ts replaces the broader no-restricted-imports options, so these cases also pin
 * that the served-code, Prisma client and directory-save restrictions still apply inside modules/api.
 */

const webDir = fileURLToPath(new URL("../apps/web/", import.meta.url));

const flagged: Record<string, string> = {
  "modules/api/v2/lib/runtime-import.ts":
    'import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";\nexport { queueAuditEvent };\n',
  "modules/api/v2/lib/reexport.ts":
    'export { evaluateResponseQuotas } from "@/modules/ee/quotas/lib/evaluation-service";\n',
  "modules/api/v2/lib/type-import.ts":
    'import type { TAuditAction } from "@/modules/ee/audit-logs/types/audit-log";\nexport type T = TAuditAction;\n',
  "modules/api/v2/lib/relative-import.ts":
    'import { x } from "../../../ee/contacts/lib/contact-directory";\nexport { x };\n',
  "modules/api/v2/lib/license-check-traversal.ts":
    'import { x } from "@/modules/ee/license-check/../audit-logs/lib/handler";\nexport { x };\n',
  "modules/api/v2/lib/dynamic-import.ts":
    'export const load = () => import("@/modules/ee/audit-logs/lib/handler");\n',
  "modules/api/v2/lib/import-equals.ts":
    'import handler = require("@/modules/ee/audit-logs/lib/handler");\nexport { handler };\n',
  "modules/api/lib/top-level.ts":
    'import { getKnowledgeGraph } from "@/modules/ee/knowledge-graphs/lib/service";\nexport { getKnowledgeGraph };\n',
  "modules/api/v2/lib/schema-testing.ts":
    'import { fixture } from "@formbricks/api-v3-schemas/testing";\nexport { fixture };\n',
  "modules/api/v2/lib/directory-save.ts":
    'import { save } from "@/modules/other/directory-save";\nexport { save };\n',
  "modules/api/v2/lib/prisma-client.ts":
    'import { Prisma } from "@prisma/client";\nexport type T = Prisma.Sql;\n',
};

const allowed: Record<string, string> = {
  "modules/api/v2/lib/license-utils.ts":
    'import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";\nexport { getIsContactsEnabled };\n',
  "modules/api/lib/license-guard.ts":
    'import { checkContactsEnabledApiV2 } from "@/modules/ee/license-check/lib/contacts-api-guard";\nexport { checkContactsEnabledApiV2 };\n',
  "modules/api/v2/lib/oss-import.ts":
    'import { isFeatureOn } from "@/modules/entitlements/lib/feature-access";\nexport { isFeatureOn };\n',
  "modules/api/v2/lib/runtime.test.ts":
    'import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";\nexport { queueAuditEvent };\n',
  "modules/ee/contacts/api/v2/example.ts":
    'import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";\nexport { queueAuditEvent };\n',
  "app/api/v2/example.ts":
    'import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";\nexport { queueAuditEvent };\n',
};

let results: Record<string, FixtureDiagnostic[]>;

const importErrors = (file: string) =>
  results[file].filter((diagnostic) => diagnostic.ruleId === "no-restricted-imports");

describe("Enterprise Edition import boundary in the web oxlint config", () => {
  beforeAll(() => {
    results = lintFixtures(webDir, { ...flagged, ...allowed });
  }, 30_000);

  test.each(Object.keys(flagged))("rejects the restricted import in %s", (file) => {
    expect(importErrors(file)).toEqual([expect.objectContaining({ severity: "error" })]);
  });

  test("names the offending EE import", () => {
    expect(importErrors("modules/api/v2/lib/runtime-import.ts")[0].message).toContain(
      "@/modules/ee/audit-logs/lib/handler"
    );
  });

  test.each(Object.keys(allowed))("allows %s", (file) => {
    expect(importErrors(file)).toEqual([]);
  });
});
