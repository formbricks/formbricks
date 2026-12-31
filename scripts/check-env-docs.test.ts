import yaml from "js-yaml";
import { lexer } from "marked";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { SERVER_ENV_SCHEMA } from "../apps/web/lib/env/server-schema";
import webTurbo from "../apps/web/turbo.json";

const internalSettings = new Set([
  // Build, development and test infrastructure
  "NODE_ENV",
  "NEXT_PHASE",
  "NEXT_RUNTIME",
  "npm_package_version",
  "CI_SKIP_BUILD_TYPECHECK",
  "PLAYWRIGHT_CI",
  "SURVEYS_PACKAGE_BUILD",
  "SURVEYS_PACKAGE_MODE",
  "VERSION",
  "FORMBRICKS_DEPLOYMENT_ID",
  "DEBUG_SHOW_RESET_LINK",
  "E2E_TESTING",
  "ENTERPRISE_LICENSE_SERVER_URL",
  // Legacy build inputs still passed through by Turbo
  "HEROKU_APP_NAME",
  "OPENAI_API_KEY",
  "STRAPI_API_KEY",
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

// Only count rows in the reference and the snippets it renders. Ignore commented-out
// content and fenced examples, where a variable may appear without a reference entry.
const readMdx = (path: string) => readFileSync(path, "utf8").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

const reference = () => {
  const page = readMdx("docs/self-hosting/configuration/environment-variables.mdx");
  const components = new Set(
    lexer(page)
      .filter((token) => token.type === "html")
      .flatMap((token) => Array.from(token.raw.matchAll(/<(\w+)/g), (match) => match[1]))
  );
  const tables = [page];
  for (const [, component, path] of page.matchAll(
    /^import\s+(\w+)\s+from\s+["'](\/snippets\/[^"']+\.mdx)["']/gm
  )) {
    if (components.has(component)) tables.push(readMdx(`docs${path}`));
  }

  return tables.join("\n");
};

const referenceRows = (text: string) => {
  const names = new Set<string>();
  for (const token of lexer(text)) {
    if (token.type !== "table") continue;
    for (const [cell] of token.rows) {
      for (const name of cell.text.split(",")) names.add(name.trim().replaceAll("`", ""));
    }
  }
  return names;
};

const substitutions = (text: string) =>
  Array.from(text.replaceAll("$$", "").matchAll(/\$\{?([A-Z][A-Z0-9_]*)/g), (match) => match[1]);

const undocumented = (settings: Set<string>, documented: Set<string>) =>
  [...settings].filter((name) => !internalSettings.has(name) && !documented.has(name));

test("every web setting has an environment reference row or is explicitly internal", () => {
  // A schema field can have a different public name, e.g. the SSO defaults.
  const runtime = readFileSync("apps/web/lib/env/runtime-values.ts", "utf8");
  const bindings = new Map<string, string>();
  for (const [, field, name] of runtime.matchAll(/(\w+):\s*process\.env\.(\w+)/g)) {
    bindings.set(field, name);
  }

  // Turbo also passes build settings and OpenTelemetry options read outside the schema.
  const { env, passThroughEnv } = webTurbo.tasks.build;
  const startup = readFileSync("apps/web/scripts/docker/next-start.sh", "utf8");
  const server = readFileSync("apps/web/scripts/docker/server.js", "utf8");
  const settings = new Set([
    ...Array.from(server.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g), (match) => match[1]),
    ...Object.keys(SERVER_ENV_SCHEMA).map((key) => bindings.get(key) ?? key),
    ...env,
    ...passThroughEnv,
    ...substitutions(startup),
  ]);
  const documented = referenceRows(reference());
  const missing = undocumented(settings, documented);
  expect(
    missing,
    "Add a row in docs/snippets/configuration/environment or explain the internal setting"
  ).toEqual([]);
});

// Compose also accepts settings for bundled services, documented in their setup guides.
// Include substitutions and empty pass-through keys, excluding fixed container values.
test("Compose inputs are documented for self-hosters", () => {
  const { services } = yaml.load(readFileSync("docker/docker-compose.yml", "utf8")) as {
    services: Record<string, { environment?: Record<string, unknown> | string[] }>;
  };
  const inputs = new Set(substitutions(JSON.stringify(services)));
  for (const { environment } of Object.values(services)) {
    if (Array.isArray(environment)) {
      for (const entry of environment) {
        if (!entry.includes("=")) inputs.add(entry);
      }
      continue;
    }
    for (const [name, value] of Object.entries(environment ?? {})) {
      if (value === null) inputs.add(name);
    }
  }
  const docs = [
    reference(),
    readMdx("docs/self-hosting/setup/docker.mdx"),
    readMdx("docs/self-hosting/configuration/ai-deployment.mdx"),
    readMdx("docs/self-hosting/deployment-components.mdx"),
  ].join("\n");
  const documented = referenceRows(docs);
  for (const [, name] of docs.matchAll(/(?:`|^ *)([A-Z][A-Z0-9_]*)(?:`|=)/gm)) documented.add(name);

  expect(undocumented(inputs, documented)).toEqual([]);
});
