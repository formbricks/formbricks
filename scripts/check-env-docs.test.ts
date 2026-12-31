import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { SERVER_ENV_SCHEMA } from "../apps/web/lib/env/server-schema";

const internalSettings = new Set([
  // Build, development and test infrastructure
  "NODE_ENV",
  "FORMBRICKS_DEPLOYMENT_ID",
  "DEBUG_SHOW_RESET_LINK",
  "E2E_TESTING",
  "ENTERPRISE_LICENSE_SERVER_URL",
  // Cloud deployments, support, analytics, billing and EU email auditing
  "ENVIRONMENT",
  "IS_FORMBRICKS_CLOUD",
  "SIGNUP_DOMAIN_CHECK_ON_INVITES",
  "PLAIN_APP_ID",
  "PLAIN_CHAT_HMAC_SECRET",
  "PLAIN_ACTIVE_CUSTOMER_LABEL_TYPE_ID",
  "POSTHOG_KEY",
  "STRIPE_PUBLISHABLE_KEY",
  "EMAIL_SEND_AUDIT_ENABLED",
  "EMAIL_SEND_AUDIT_BUCKET",
  "EMAIL_SEND_AUDIT_KMS_KEY_ARN",
  "EMAIL_SEND_AUDIT_HMAC_KEY_ARN",
  // Legacy aliases for BETTER_AUTH_URL and BETTER_AUTH_SECRET
  "NEXTAUTH_URL",
  "NEXTAUTH_SECRET",
]);

test("every web setting has an environment reference row or is explicitly internal", () => {
  const page = readFileSync("docs/self-hosting/configuration/environment-variables.mdx", "utf8");
  const tables = [page];
  for (const [, component, path] of page.matchAll(/^import (\w+) from "(\/snippets\/.+\.mdx)"/gm)) {
    if (page.includes(`<${component} />`)) tables.push(readFileSync(`docs${path}`, "utf8"));
  }

  const documented = new Set<string>();
  for (const [, cell] of tables.join("\n").matchAll(/^\|([^|\n]+)\|/gm)) {
    for (const name of cell.split(",")) documented.add(name.trim().replaceAll("`", ""));
  }

  // runtime-values.ts reads the three AUTH_DEFAULT_* fields under their public SSO names.
  const missing = Object.keys(SERVER_ENV_SCHEMA)
    .map((key) => key.replace(/^AUTH_DEFAULT_/, "AUTH_SSO_DEFAULT_"))
    .filter((name) => !internalSettings.has(name) && !documented.has(name));
  expect(
    missing,
    "Add a row in docs/snippets/configuration/environment or explain the internal setting"
  ).toEqual([]);
});
