import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { createTempDir, dockerComposeTemplatePath } from "./formbricks-script-helpers";

/** The 6.2 and 6.3 authzed-ops service shapes, and what the migration and updater suites (ENG-1825) both use. */

// The head of the authzed-ops service as docker/docker-compose.yml ships it from 6.3, and verbatim as
// release/6.2 shipped it. The rest of the 6.2 file differs only in comments and image pins this step never reads.
export const authzedOps62Head = `    environment:
      # Backfill is the only operation that reads Formbricks PostgreSQL. The other required values are
      # inert placeholders for the shared server environment validator and are not application secrets.
      <<: *formbricks-database
      ENCRYPTION_KEY: authzed-ops-unused
`;
export const backupSuffix = ".before-authzed-ops-environment";
export const upgradeNoteUrl =
  "https://formbricks.com/docs/self-hosting/upgrade/versions/6.3-security-hardening#before-you-upgrade";
export const appSecrets = {
  ENCRYPTION_KEY: "a".repeat(64),
  BETTER_AUTH_SECRET: "b".repeat(64),
  NEXTAUTH_SECRET: "b".repeat(64),
};

// What the one-click installer's sed writes into x-environment: the generated secrets, as literals.
export const withOneClickSecrets = (contents: string): string =>
  Object.entries(appSecrets).reduce(
    (written, [name, value]) => written.replace(new RegExp(`^( +${name}:)$`, "m"), `$1 ${value}`),
    contents
  );

export const template = (): string => readFileSync(dockerComposeTemplatePath, "utf8");

// The authzed-ops service exactly as 6.2 shipped it (release/6.2 docker/docker-compose.yml). The 6.2 input
// swaps it in whole, so it doesn't depend on how the 6.3 template words its own block.
const authzedOps62Service = `  authzed-ops:
    profiles: ["authzed-ops"]
    image: ghcr.io/formbricks/formbricks:latest
    entrypoint: ["formbricks-authzed"]
    command: ["health"]
    environment:
      # Backfill is the only operation that reads Formbricks PostgreSQL. The other required values are
      # inert placeholders for the shared server environment validator and are not application secrets.
      <<: *formbricks-database
      ENCRYPTION_KEY: authzed-ops-unused
      CUBEJS_API_SECRET: authzed-ops-unused
      CUBEJS_API_URL: http://localhost
      HUB_API_KEY: authzed-ops-unused
      HUB_API_URL: http://localhost
      REDIS_URL: redis://localhost
      LOG_LEVEL: fatal
      AUTHZED_ENABLED: \${AUTHZED_ENABLED:-true}
      AUTHZED_ENDPOINT: \${AUTHZED_ENDPOINT:-spicedb:50051}
      AUTHZED_TOKEN: \${AUTHZED_TOKEN:?AUTHZED_TOKEN is required}
      AUTHZED_SYSTEM_KEY: \${AUTHZED_SYSTEM_KEY:-formbricks}
      AUTHZED_INSECURE: \${AUTHZED_INSECURE:-true}
      AUTHZED_CONSISTENCY: \${AUTHZED_CONSISTENCY:-fully_consistent}
    depends_on:
      postgres:
        condition: service_healthy
      spicedb:
        condition: service_healthy`;

export const asReleased62 = (contents: string): string => {
  const start = contents.indexOf("\n  authzed-ops:\n") + 1;
  expect(start).toBeGreaterThan(0);
  const end = contents.indexOf("\n\n", start);
  expect(end).toBeGreaterThan(start);
  return contents.slice(0, start) + authzedOps62Service + contents.slice(end);
};

export const writeCompose = (contents: string): string => {
  const composePath = join(createTempDir(), "docker-compose.yml");
  writeFileSync(composePath, contents);
  chmodSync(composePath, 0o600);
  return composePath;
};

// What the stubs print for the check that renders authzed-ops beside the app: both bound to the same values.
export const matchingBindings = `services:
  authzed-ops:
    environment:
      ENCRYPTION_KEY: stub-key
  formbricks:
    environment:
      ENCRYPTION_KEY: stub-key
`;

// Returns the longest prefix of `expected` that runs in that order in `log`: what must run, and before what, without
// pinning any other command the updater runs around or between them.
export const inOrder = (log: string[], expected: string[]): string[] => {
  const found: string[] = [];
  for (const command of log) {
    if (command === expected[found.length]) found.push(command);
  }
  return found;
};
