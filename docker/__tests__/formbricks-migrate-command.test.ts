import { load } from "js-yaml";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  createTempDir,
  dockerComposeTemplatePath,
  formbricksScriptPath,
  removeTempDirs,
  updateFormbricksWithoutIpv6,
} from "./formbricks-script-helpers";

// From 6.4 the app image has no shell (ENG-7336). Every Compose file up to 6.3 starts the migration through
// `sh -c`, and the updater keeps the operator's file, so it has to move that one service to the image's own
// command before it stops the stack.

// The service as released, copied from the docker-compose.yml of the 6.2.10 and 5.1.5 tags; 6.3 ships the same command as 6.2.
const stockMigration =
  "if command -v timeout >/dev/null 2>&1; then timeout 300 node packages/database/dist/scripts/apply-migrations.js; else node packages/database/dist/scripts/apply-migrations.js; fi";
const service62 = `  # Run Formbricks Prisma migrations before Hub writes tables to the shared database.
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
const service51 = `  formbricks-migrate:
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
const composeWith = (migrateService: string) => `services:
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
const parse = (contents: string) => load(contents) as TComposeFile;

interface TScenario {
  /** What the pulled image answers when asked for /usr/local/bin/formbricks-migrate: 0 has it, 3 does not. */
  probeStatus?: number;
  /** What `docker compose config --format json formbricks-migrate` prints once the file is rewritten. */
  rendered?: string;
  extraFiles?: Record<string, string>;
  /** The operator saves docker-compose.yml while the update stages the rewrite. */
  saveDuringProbe?: boolean;
  /** The operator saves docker-compose.yml just before the update backs it up and replaces it. */
  saveBeforeBackup?: boolean;
  script?: string;
}

const renderedWithImageCommand = JSON.stringify({
  services: { "formbricks-migrate": { command: null, entrypoint: ["formbricks-migrate"] } },
});

const run = (composeContents: string, scenario: TScenario = {}) => {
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
  writeFileSync(join(tempDir, "rendered.json"), scenario.rendered ?? renderedWithImageCommand);
  writeFileSync(commandLog, "");
  writeFileSync(
    join(binDir, "sudo"),
    `#!/bin/sh
printf "%s\\n" "$*" >> "$COMMAND_LOG"
case "$*" in
  *"config --services") printf "authzed-ops\\nspicedb\\nhub-worker\\nformbricks\\n" ;;
  *"--entrypoint node formbricks-migrate"*) exit "$PROBE_STATUS" ;;
  *"--format json formbricks-migrate") cat "$RENDERED_JSON" ;;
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

afterEach(removeTempDirs);

describe("the formbricks-migrate service of an existing Compose file", () => {
  test.each([
    { release: "5.2 to 6.3", service: service62 },
    { release: "5.1", service: service51 },
  ])("gets the image's own command in place of the stock $release shell command", ({ service }) => {
    const before = composeWith(service);
    const { result, after, backup, leftovers } = run(before);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "The formbricks-migrate service now runs the image's own migration command"
    );
    const migrate = parse(after).services["formbricks-migrate"];
    expect(migrate.entrypoint).toEqual(["formbricks-migrate"]);
    expect(migrate).not.toHaveProperty("command");
    // Nothing else of the file moved: the service keeps its other keys, and the other services their commands.
    const {
      entrypoint: _entrypoint,
      command: _command,
      ...rest
    } = parse(before).services["formbricks-migrate"];
    const { entrypoint: _newEntrypoint, ...newRest } = migrate;
    expect(newRest).toEqual(rest);
    for (const name of ["postgres", "formbricks"]) {
      expect(parse(after).services[name]).toEqual(parse(before).services[name]);
    }
    // The lines of the two keys are the only ones that changed.
    const [head, tail] = before.split(
      /    entrypoint: \["sh", "-c"\]\n    command:\n      \[\n.*\n      \]\n/
    );
    expect(after).toBe(
      `${head}    # The image has no shell. Its own command validates the environment, then runs the migrations with a\n` +
        `    # 300 second limit.\n    entrypoint: ["formbricks-migrate"]\n${tail}`
    );
    expect(backup).toBe(before);
    expect(leftovers).toBe(false);
  });

  test("keeps the file's CRLF line endings", () => {
    const before = composeWith(service62).replaceAll("\n", "\r\n");
    const { result, after } = run(before);

    expect(result.status).toBe(0);
    expect(after.replaceAll("\r\n", "")).not.toContain("\n");
    expect(parse(after).services["formbricks-migrate"].entrypoint).toEqual(["formbricks-migrate"]);
  });

  test("is left alone, without a single Docker command, once it runs the image's command", () => {
    const template = readFileSync(dockerComposeTemplatePath, "utf8");
    expect(parse(template).services["formbricks-migrate"].entrypoint).toEqual(["formbricks-migrate"]);

    const { result, commands, unchanged, backup } = run(template);

    expect(result.status).toBe(0);
    expect(commands).toEqual([]);
    expect(unchanged).toBe(true);
    expect(backup).toBeUndefined();
  });

  test("keeps its shell command while the pinned image still has a shell", () => {
    const { result, commands, unchanged, backup } = run(composeWith(service62), { probeStatus: 3 });

    expect(result.status).toBe(0);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toContain("docker compose run --rm --no-deps --entrypoint node formbricks-migrate");
    expect(unchanged).toBe(true);
    expect(backup).toBeUndefined();
  });

  test("stops the update when the image could not be asked", () => {
    const { result, unchanged } = run(composeWith(service62), { probeStatus: 125 });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Could not check whether the Formbricks image still has a shell");
    expect(unchanged).toBe(true);
  });

  test.each([
    {
      name: "a shell command of the operator's own",
      service: service62.replace("node /home/nextjs/validate-env.mjs && ", "./before-migration.sh && "),
    },
    {
      name: "a shell entrypoint in block form",
      service: service62.replace('entrypoint: ["sh", "-c"]', "entrypoint:\n      - /bin/sh\n      - -c"),
    },
    {
      name: "a shell behind another program",
      service: service62.replace('entrypoint: ["sh", "-c"]', 'entrypoint: ["timeout", "300", "sh", "-c"]'),
    },
    {
      name: "a quoted entrypoint key",
      service: service62.replace('entrypoint: ["sh", "-c"]', '"entrypoint": ["/usr/bin/env", "sh", "-c"]'),
    },
    {
      name: "the image's command with the old command left after it",
      service: service62.replace('entrypoint: ["sh", "-c"]', 'entrypoint: ["formbricks-migrate"]'),
    },
    {
      name: "the image's command with an argument",
      service: `  formbricks-migrate:\n    image: ghcr.io/formbricks/formbricks:latest\n    entrypoint: ["formbricks-migrate", "--force"]\n`,
    },
    {
      name: "the image's command as a string with an empty argument",
      service: `  formbricks-migrate:\n    image: ghcr.io/formbricks/formbricks:latest\n    entrypoint: 'formbricks-migrate ""'\n`,
    },
    {
      name: "a shell started from the command alone",
      service: `  formbricks-migrate:\n    image: ghcr.io/formbricks/formbricks:latest\n    command: ["sh", "-c", "${stockMigration}"]\n`,
    },
  ])("is not rewritten when it holds $name, and the update stops", ({ service }) => {
    const { result, unchanged, backup } = run(composeWith(service));

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("starts a command of your own");
    expect(result.stdout).toContain(
      "self-hosting/upgrade/versions/6.4-runtime#the-formbricks-migrate-service"
    );
    expect(unchanged).toBe(true);
    expect(backup).toBeUndefined();
  });

  test.each([
    { name: "keep a command after it", service: { command: ["exit 0"], entrypoint: ["formbricks-migrate"] } },
    { name: "still start a shell", service: { command: null, entrypoint: ["sh", "-c"] } },
  ])("goes back to the file before when the files Compose loads $name", ({ service }) => {
    const before = composeWith(service62);
    const { result, unchanged, leftovers } = run(before, {
      rendered: JSON.stringify({ services: { "formbricks-migrate": service } }),
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      "would not run the formbricks-migrate service with the image's own command"
    );
    expect(unchanged).toBe(true);
    expect(leftovers).toBe(false);
  });

  test.each([
    {
      name: "Node",
      keys: '    entrypoint: ["node", "packages/database/dist/scripts/apply-migrations.js"]\n',
    },
    { name: "the image's command as a plain string", keys: "    entrypoint: formbricks-migrate\n" },
    { name: "the image's default command", keys: "" },
  ])("is left alone, without a Docker command, when it starts $name", ({ keys }) => {
    const service = `  formbricks-migrate:\n    image: ghcr.io/formbricks/formbricks:latest\n${keys}`;
    const { result, commands, unchanged } = run(composeWith(service));

    expect(result.status).toBe(0);
    expect(commands).toEqual([]);
    expect(unchanged).toBe(true);
  });

  const shellOverride =
    'services:\n  formbricks-migrate:\n    entrypoint: ["sh", "-c"]\n    command: ["exit 0"]\n';
  const renderedShell = JSON.stringify({
    services: { "formbricks-migrate": { command: ["exit 0"], entrypoint: ["sh", "-c"] } },
  });

  test("stops the update when an override file gives a migrated service a shell", () => {
    const { result, unchanged, backup } = run(readFileSync(dockerComposeTemplatePath, "utf8"), {
      extraFiles: { "docker-compose.override.yml": shellOverride },
      rendered: renderedShell,
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      "With docker-compose.override.yml, the formbricks-migrate service starts"
    );
    expect(unchanged).toBe(true);
    expect(backup).toBeUndefined();
  });

  test("undoes the rewrite of a stock service when an override file still gives it a shell", () => {
    const { result, unchanged } = run(composeWith(service62), {
      extraFiles: { "docker-compose.override.yml": shellOverride },
      rendered: renderedShell,
    });

    expect(result.status).toBe(1);
    expect(unchanged).toBe(true);
  });

  // Each file is fine on its own; Compose merges them into the image's command with an argument, which it refuses.
  test("stops the update when an override file adds a command to the image's command", () => {
    const { result, unchanged } = run(readFileSync(dockerComposeTemplatePath, "utf8"), {
      extraFiles: {
        "docker-compose.override.yml":
          'services:\n  formbricks-migrate:\n    command: ["node", "script.js"]\n',
      },
      rendered: JSON.stringify({
        services: {
          "formbricks-migrate": { command: ["node", "script.js"], entrypoint: ["formbricks-migrate"] },
        },
      }),
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      "With docker-compose.override.yml, the formbricks-migrate service starts"
    );
    expect(unchanged).toBe(true);
  });

  test("goes on when an override file only changes other keys of the service", () => {
    const { result, commands, unchanged } = run(readFileSync(dockerComposeTemplatePath, "utf8"), {
      extraFiles: {
        "docker-compose.override.yml": "services:\n  formbricks-migrate:\n    environment:\n      A: b\n",
      },
    });

    expect(result.status).toBe(0);
    expect(commands).toEqual(["docker compose config --format json formbricks-migrate"]);
    expect(unchanged).toBe(true);
  });

  test("leaves an override file that does not touch the service alone", () => {
    const template = readFileSync(dockerComposeTemplatePath, "utf8");
    const { result, commands } = run(template, {
      extraFiles: {
        "docker-compose.override.yml": "services:\n  formbricks:\n    environment:\n      A: b\n",
      },
    });

    expect(result.status).toBe(0);
    expect(commands).toEqual([]);
  });

  test("keeps a save made while the rewrite was staged, and stops", () => {
    const before = composeWith(service62);
    const { result, after, backup } = run(before, { saveDuringProbe: true });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("changed while this update rewrote its formbricks-migrate service");
    expect(after).toBe(`${before}# saved during the update\n`);
    expect(backup).toBeUndefined();
  });

  // The service may then come from a file this step has not read, so the rendered project decides.
  const otherFiles = [
    { name: "a compose.yaml beside it", extraFiles: { "compose.yaml": "services: {}\n" } },
    { name: "COMPOSE_FILE in .env", env: "COMPOSE_FILE=docker-compose.yml:custom.yml\n" },
  ];

  test("puts back a save made just before the rewrite went in, and stops", () => {
    const before = composeWith(service62);
    const { result, after, leftovers } = run(before, { saveBeforeBackup: true });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("changed while this update rewrote its formbricks-migrate service");
    expect(after).toBe(`${before}# saved during the update\n`);
    expect(leftovers).toBe(false);
  });

  // The file reader knows block-style YAML only. What it cannot read is unknown, so the rendered project decides.
  test.each([
    { name: 'a quoted "services" key', file: composeWith(service62).replace(/^services:/, '"services":') },
    {
      name: "a service written in flow style",
      file: 'services:\n  formbricks-migrate: { image: "ghcr.io/formbricks/formbricks:latest", entrypoint: ["sh", "-c"], command: ["x"] }\n',
    },
  ])("stops the update for a shell in $name, which the file reader cannot see", ({ file }) => {
    const { result, unchanged } = run(file, {
      rendered: JSON.stringify({
        services: { "formbricks-migrate": { command: ["x"], entrypoint: ["sh", "-c"] } },
      }),
    });

    expect(result.status).toBe(1);
    expect(unchanged).toBe(true);
  });

  test.each(otherFiles)("is not rewritten with $name, and the update stops", ({ extraFiles, env }) => {
    const { result, unchanged } = run(composeWith(service62), {
      extraFiles: { ...extraFiles, ...(env && { ".env": env }) },
      rendered: JSON.stringify({
        services: { "formbricks-migrate": { command: ["x"], entrypoint: ["sh", "-c"] } },
      }),
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Docker Compose loads files other than docker-compose.yml");
    expect(unchanged).toBe(true);
  });

  test.each(otherFiles)(
    "stops the update with $name when another file gives the service a shell",
    ({ extraFiles, env }) => {
      const template = readFileSync(dockerComposeTemplatePath, "utf8");
      const { result, unchanged } = run(template, {
        extraFiles: { ...extraFiles, ...(env && { ".env": env }) },
        rendered: JSON.stringify({
          services: { "formbricks-migrate": { command: ["x"], entrypoint: ["sh", "-c"] } },
        }),
      });

      expect(result.status).toBe(1);
      expect(unchanged).toBe(true);
    }
  );

  test.each([
    { name: "the image's command", service: { command: null, entrypoint: ["formbricks-migrate"] } },
    { name: "Node from the command alone", service: { command: ["node", "x.js"], entrypoint: null } },
    { name: "the image's CMD", service: { command: null, entrypoint: null } },
  ])("goes on with COMPOSE_FILE in .env when the rendered service starts $name", ({ service }) => {
    const { result, commands, unchanged } = run(composeWith(service62), {
      extraFiles: { ".env": "COMPOSE_FILE=docker-compose.yml:custom.yml\n" },
      rendered: JSON.stringify({ services: { "formbricks-migrate": service } }),
    });

    expect(result.status).toBe(0);
    expect(commands).toEqual(["docker compose config --format json formbricks-migrate"]);
    expect(unchanged).toBe(true);
  });
});

describe("the rendered project, which holds the service's dependencies too", () => {
  // What `docker compose config --format json formbricks-migrate` prints: postgres is rendered with it.
  const rendered = (migrate: object) =>
    JSON.stringify(
      {
        name: "formbricks",
        services: {
          postgres: {
            command: ["postgres", "-c", "a={b}"],
            entrypoint: ["node"],
            image: "pgvector/pgvector",
          },
          "formbricks-migrate": { ...migrate, depends_on: { postgres: { condition: "service_healthy" } } },
        },
        networks: { default: { name: "formbricks_default" } },
      },
      null,
      2
    );

  test("stops the update when the rendered service passes the image's command an argument", () => {
    const { result } = run(readFileSync(dockerComposeTemplatePath, "utf8"), {
      extraFiles: { ".env": "COMPOSE_FILE=docker-compose.yml:custom.yml\n" },
      rendered: rendered({ command: ["node x.js"], entrypoint: ["formbricks-migrate"] }),
    });

    expect(result.status).toBe(1);
  });

  test("does not take an entrypoint with a space in it for the image's command", () => {
    const { result } = run(readFileSync(dockerComposeTemplatePath, "utf8"), {
      extraFiles: { ".env": "COMPOSE_FILE=docker-compose.yml:custom.yml\n" },
      rendered: rendered({ command: null, entrypoint: ["formbricks- migrate"] }),
    });

    expect(result.status).toBe(1);
  });

  test("does not take a dependency's entrypoint for the migration's", () => {
    const { result, unchanged } = run(readFileSync(dockerComposeTemplatePath, "utf8"), {
      extraFiles: { ".env": "COMPOSE_FILE=docker-compose.yml:custom.yml\n" },
      rendered: rendered({ command: ["exit 0"], entrypoint: ["sh", "-c"] }),
    });

    expect(result.status).toBe(1);
    expect(unchanged).toBe(true);
  });

  test("does not take a dependency's command for one after the image's command", () => {
    const { result, after } = run(composeWith(service62), {
      rendered: rendered({ command: null, entrypoint: ["formbricks-migrate"] }),
    });

    expect(result.status).toBe(0);
    expect(parse(after).services["formbricks-migrate"].entrypoint).toEqual(["formbricks-migrate"]);
  });
});

describe("./formbricks.sh update", () => {
  const update = (scenario: TScenario = {}) =>
    run(composeWith(service62), { ...scenario, script: updateFormbricksWithoutIpv6 });

  test("moves the service to the image's command after the pull and before it stops the stack", () => {
    const { result, commands, after } = update();

    expect(result.status).toBe(0);
    expect(parse(after).services["formbricks-migrate"].entrypoint).toEqual(["formbricks-migrate"]);
    const probe = commands.findIndex((command) => command.includes("--entrypoint node formbricks-migrate"));
    expect(probe).toBeGreaterThan(commands.indexOf("docker compose pull"));
    expect(probe).toBeLessThan(commands.indexOf("docker compose down"));
    expect(commands.indexOf("docker compose run --rm --no-deps formbricks-migrate")).toBeGreaterThan(
      commands.indexOf("docker compose down")
    );
  });

  test("stops with the stack running when the service cannot run in the new image", () => {
    const { result, commands, unchanged } = update({ probeStatus: 125 });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Stopped the update before touching the running stack");
    expect(commands).not.toContain("docker compose down");
    expect(unchanged).toBe(true);
  });
});
