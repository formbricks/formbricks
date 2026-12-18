import { load } from "js-yaml";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createTempDir, formbricksScriptPath } from "./formbricks-script-helpers";

// From 6.4 the app image has no shell (ENG-7336). Every Compose file up to 6.3 starts the migration through
// `sh -c`, and the updater keeps the operator's file, so it has to move that one service to the image's own
// command before it stops the stack.

// The service as released, copied from the docker-compose.yml of the 6.2.10 and 5.1.5 tags; 6.3 ships the same command as 6.2.
export const stockMigration =
  "if command -v timeout >/dev/null 2>&1; then timeout 300 node packages/database/dist/scripts/apply-migrations.js; else node packages/database/dist/scripts/apply-migrations.js; fi";
export const service62 = `  # Run Formbricks Prisma migrations before Hub writes tables to the shared database.
  formbricks-migrate:
    image: ghcr.io/formbricks/formbricks:latest
    restart: "no"
    env_file:
      - path: .env
        required: false
    entrypoint: ["sh", "-c"]
    command:
      [
        "node /home/nextjs/validate-env.mjs && ${stockMigration}",
      ]
    depends_on:
      postgres:
        condition: service_healthy
    # validate-env requires these when .env enables AuthZed, so the migration gets the app's defaults too.
    environment:
      AUTHZED_ENDPOINT: \${AUTHZED_ENDPOINT:-spicedb:50051}
`;
export const service51 = `  formbricks-migrate:
    image: ghcr.io/formbricks/formbricks:latest
    restart: "no"
    entrypoint: ["sh", "-c"]
    command:
      [
        '${stockMigration}',
      ]
    depends_on:
      postgres:
        condition: service_healthy
`;
export const composeWith = (migrateService: string) => `services:
  postgres:
    image: pgvector/pgvector:pg18
    # A command of the operator's own, in another service, is not the migration's.
    entrypoint: ["sh", "-c"]
    command: ["exec docker-entrypoint.sh postgres"]

${migrateService}
  formbricks:
    image: ghcr.io/formbricks/formbricks:latest
    command: ["node", "custom.js"]
  authzed-ops:
  spicedb:
  hub-worker:
`;

type TComposeFile = { services: Record<string, { entrypoint?: unknown; command?: unknown }> };
export const parse = (contents: string) => load(contents) as TComposeFile;

// Stands in for `docker compose config --format json formbricks-migrate`: renders the service from the files in
// the directory as Compose does, with its dependency beside it. docker-compose.yml and the first override file are
// merged key by key, YAML merge keys are resolved, and a command given as a string is split into its words.
const renderProject = `const { load } = require(process.env.JS_YAML);
const { existsSync, readFileSync } = require("node:fs");
const words = (value) =>
  typeof value === "string"
    ? (value.match(/"[^"]*"|'[^']*'|\\S+/g) ?? []).map((word) => word.replace(/^(["'])(.*)\\1$/, "$2"))
    : value;
const files = ["docker-compose.yml"];
const override = ["compose.override.yml", "compose.override.yaml", "docker-compose.override.yml"].find(existsSync);
if (override) files.push(override);
const services = {};
for (const file of files) {
  for (const [name, service] of Object.entries(load(readFileSync(file, "utf8")).services ?? {})) {
    services[name] = { ...services[name], ...service };
  }
}
if (!services["formbricks-migrate"]) {
  console.error("no such service: formbricks-migrate");
  process.exit(1);
}
const rendered = { name: "formbricks", services: {} };
for (const name of ["postgres", "formbricks-migrate"]) {
  if (!services[name]) continue;
  const { entrypoint, command, ...rest } = services[name];
  rendered.services[name] = { command: words(command) ?? null, entrypoint: words(entrypoint) ?? null, ...rest };
}
console.log(JSON.stringify(rendered, null, 2));
`;

export interface TScenario {
  /** What the pulled image answers when asked for /usr/local/bin/formbricks-migrate: 0 has it, 3 does not. */
  probeStatus?: number;
  /**
   * What `docker compose config --format json formbricks-migrate` prints, before and after a rewrite. Without it
   * the project is rendered from the files, as Compose does.
   */
  rendered?: string;
  /** The operator saves docker-compose.yml after the update backed it up, just before the rewrite displaces it. */
  saveAfterBackup?: boolean;
  /** The operator's editor replaces docker-compose.yml while the update has set the file aside. */
  saveWhileSetAside?: boolean;
  extraFiles?: Record<string, string>;
  /** The operator saves docker-compose.yml while the update stages the rewrite. */
  saveDuringProbe?: boolean;
  /** The operator saves docker-compose.yml just before the update backs it up and replaces it. */
  saveBeforeBackup?: boolean;
  script?: string;
}

export const renderCommand = "docker compose config --format json formbricks-migrate";

export const run = (composeContents: string, scenario: TScenario = {}) => {
  const tempDir = createTempDir();
  const installationDir = join(tempDir, "formbricks");
  const binDir = join(tempDir, "bin");
  const commandLog = join(tempDir, "commands.log");
  const composePath = join(installationDir, "docker-compose.yml");
  mkdirSync(installationDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(composePath, composeContents);
  writeFileSync(join(installationDir, ".env"), "FORMBRICKS_AUTHZED_V6_MIGRATION_ACKNOWLEDGED=true\n");
  for (const [name, contents] of Object.entries(scenario.extraFiles ?? {})) {
    writeFileSync(join(installationDir, name), contents);
  }
  if (scenario.rendered) writeFileSync(join(tempDir, "rendered.json"), scenario.rendered);
  writeFileSync(join(tempDir, "render-project.cjs"), renderProject);
  writeFileSync(commandLog, "");
  writeFileSync(
    join(binDir, "sudo"),
    `#!/bin/sh
printf "%s\\n" "$*" >> "$COMMAND_LOG"
case "$*" in
  *"config --services")
    printf "authzed-ops\\nspicedb\\nhub-worker\\nformbricks\\n"
    if grep -q "formbricks-migrate" docker-compose.yml; then printf "formbricks-migrate\\n"; fi ;;
  *"--entrypoint node formbricks-migrate"*) exit "$PROBE_STATUS" ;;
  *"--format json formbricks-migrate")
    if [ -e "$RENDERED_JSON" ]; then cat "$RENDERED_JSON"; else node "$RENDER_PROJECT" || exit 1; fi ;;
esac
exit 0
`,
    { mode: 0o700 }
  );

  if (scenario.saveDuringProbe) {
    // Saves the file while the update stages the rewrite: just before it compares the file with its snapshot.
    writeFileSync(
      join(binDir, "cmp"),
      `#!/bin/sh
if [ ! -e "$COMMAND_LOG.saved" ]; then
  : > "$COMMAND_LOG.saved"
  printf "# saved during the update\\n" >> docker-compose.yml
fi
exec /usr/bin/cmp "$@"
`,
      { mode: 0o700 }
    );
  }

  if (scenario.saveBeforeBackup) {
    // Saves the file after the update compared it with its snapshot, just as the backup is taken.
    writeFileSync(
      join(binDir, "cp"),
      `#!/bin/sh
case "$3" in *.before-migrate-command.tmp) printf "# saved during the update\\n" >> "$2" ;; esac
exec /bin/cp "$@"
`,
      { mode: 0o700 }
    );
  }

  if (scenario.saveAfterBackup) {
    // Saves the file once the backup is copied, just before the update sets the file aside for the rewrite.
    writeFileSync(
      join(binDir, "mv"),
      `#!/bin/sh
case "$1 $2" in
  "docker-compose.yml docker-compose.yml.restore-check."*)
    if [ ! -e "$COMMAND_LOG.saved" ]; then
      : > "$COMMAND_LOG.saved"
      printf "# saved during the update\\n" >> "$1"
    fi ;;
esac
exec /bin/mv "$@"
`,
      { mode: 0o700 }
    );
  }

  if (scenario.saveWhileSetAside) {
    // An editor that saves by renaming a new file into place, between the update's two renames.
    writeFileSync(
      join(binDir, "ln"),
      `#!/bin/sh
if [ "$2" = docker-compose.yml ] && [ ! -e "$2" ]; then printf "# a new file from the editor\\n" > "$2"; fi
exec /bin/ln "$@"
`,
      { mode: 0o700 }
    );
  }

  const result = spawnSync(
    "bash",
    [
      "-c",
      scenario.script ?? 'source "$1"; cd formbricks; migrate_formbricks_migrate_command docker-compose.yml',
      "bash",
      formbricksScriptPath,
    ],
    {
      cwd: tempDir,
      encoding: "utf8",
      env: {
        ...process.env,
        COMMAND_LOG: commandLog,
        PATH: `${binDir}:${process.env.PATH}`,
        PROBE_STATUS: String(scenario.probeStatus ?? 0),
        RENDERED_JSON: join(tempDir, "rendered.json"),
        RENDER_PROJECT: join(tempDir, "render-project.cjs"),
        JS_YAML: createRequire(import.meta.url).resolve("js-yaml"),
      },
    }
  );
  const commands = readFileSync(commandLog, "utf8").split("\n").filter(Boolean);
  const after = readFileSync(composePath, "utf8");
  const backupPath = `${composePath}.before-migrate-command`;
  return {
    result,
    commands,
    after,
    unchanged: after === composeContents,
    backup: existsSync(backupPath) ? readFileSync(backupPath, "utf8") : undefined,
    leftovers: existsSync(`${composePath}.tmp`),
  };
};
