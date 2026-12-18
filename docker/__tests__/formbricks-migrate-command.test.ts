import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import {
  composeWith,
  parse,
  renderCommand,
  run,
  service51,
  service62,
  stockMigration,
} from "./formbricks-migrate-fixtures";
import { dockerComposeTemplatePath, removeTempDirs } from "./formbricks-script-helpers";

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

  test("is left alone, with nothing run in a container, once it runs the image's command", () => {
    const template = readFileSync(dockerComposeTemplatePath, "utf8");
    expect(parse(template).services["formbricks-migrate"].entrypoint).toEqual(["formbricks-migrate"]);

    const { result, commands, unchanged, backup } = run(template);

    expect(result.status).toBe(0);
    expect(commands).toEqual([renderCommand]);
    expect(unchanged).toBe(true);
    expect(backup).toBeUndefined();
  });

  test("keeps its shell command while the pinned image still has a shell", () => {
    const { result, commands, unchanged, backup } = run(composeWith(service62), { probeStatus: 3 });

    expect(result.status).toBe(0);
    expect(commands).toHaveLength(2);
    expect(commands[1]).toContain("docker compose run --rm --no-deps --entrypoint node formbricks-migrate");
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
    expect(result.stdout).toContain("the Formbricks image now holds only Node and its own commands");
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
  ])("is left alone, with nothing run in a container, when it starts $name", ({ keys }) => {
    const service = `  formbricks-migrate:\n    image: ghcr.io/formbricks/formbricks:latest\n${keys}`;
    const { result, commands, unchanged } = run(composeWith(service));

    expect(result.status).toBe(0);
    expect(commands).toEqual([renderCommand]);
    expect(unchanged).toBe(true);
  });

  const shellOverride =
    'services:\n  formbricks-migrate:\n    entrypoint: ["sh", "-c"]\n    command: ["exit 0"]\n';

  test("stops the update when an override file gives a migrated service a shell", () => {
    const { result, unchanged, backup } = run(readFileSync(dockerComposeTemplatePath, "utf8"), {
      extraFiles: { "docker-compose.override.yml": shellOverride },
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("the formbricks-migrate service starts 'sh'");
    expect(unchanged).toBe(true);
    expect(backup).toBeUndefined();
  });

  test("undoes the rewrite of a stock service when an override file still gives it a shell", () => {
    const { result, unchanged } = run(composeWith(service62), {
      extraFiles: { "docker-compose.override.yml": shellOverride },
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
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("the formbricks-migrate service starts 'formbricks-migrate'");
    expect(unchanged).toBe(true);
  });

  test("goes on when an override file only changes other keys of the service", () => {
    const { result, commands, unchanged } = run(readFileSync(dockerComposeTemplatePath, "utf8"), {
      extraFiles: {
        "docker-compose.override.yml": "services:\n  formbricks-migrate:\n    environment:\n      A: b\n",
      },
    });

    expect(result.status).toBe(0);
    expect(commands).toEqual([renderCommand]);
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
    expect(commands).toEqual([renderCommand]);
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
    const { result, unchanged } = run(file);

    expect(result.status).toBe(1);
    expect(unchanged).toBe(true);
  });

  // What a single file says is not what Compose runs: these all render with a shell, and none is the stock shape.
  const template = () => readFileSync(dockerComposeTemplatePath, "utf8");
  test.each([
    {
      name: "an override file written in flow style",
      file: template(),
      extraFiles: {
        "docker-compose.override.yml":
          'services: { formbricks-migrate: { entrypoint: [sh, -c], command: ["exit 0"] } }\n',
      },
    },
    {
      name: "a merge key",
      file: `x-shell: &shell\n  entrypoint: ["sh", "-c"]\n  command: ["exit 0"]\n${composeWith(
        "  formbricks-migrate:\n    <<: *shell\n    image: ghcr.io/formbricks/formbricks:latest\n"
      )}`,
    },
  ])("stops the update when $name gives the service a shell", ({ file, extraFiles }) => {
    const { result, unchanged, backup } = run(file, { extraFiles });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("the formbricks-migrate service starts 'sh'");
    expect(unchanged).toBe(true);
    expect(backup).toBeUndefined();
  });

  // A lifecycle hook has a command of its own, which is not the service's.
  const hook = '    post_start:\n      - command: ["node", "-e", "0"]\n';
  test("goes on when the image's command has a hook with a command of its own", () => {
    const { result, unchanged } = run(
      composeWith(`  formbricks-migrate:\n    entrypoint: ["formbricks-migrate"]\n${hook}`)
    );

    expect(result.status).toBe(0);
    expect(unchanged).toBe(true);
  });

  test("rewrites a stock service that has a hook with a command of its own", () => {
    const { result, after } = run(composeWith(service62 + hook));

    expect(result.status).toBe(0);
    const migrate = parse(after).services["formbricks-migrate"] as Record<string, unknown>;
    expect(migrate.entrypoint).toEqual(["formbricks-migrate"]);
    expect(migrate).not.toHaveProperty("command");
    expect(migrate.post_start).toEqual([{ command: ["node", "-e", "0"] }]);
  });

  test("has nothing to judge in a project without the service", () => {
    const { result, commands, unchanged } = run(composeWith(""));

    expect(result.status).toBe(0);
    expect(commands).toEqual([renderCommand, "docker compose config --services"]);
    expect(unchanged).toBe(true);
  });

  test("stops the update when the project does not render", () => {
    const { result, unchanged } = run("services:\n  formbricks-migrate: [\n");

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Could not read the formbricks-migrate service");
    expect(unchanged).toBe(true);
  });

  test("puts back a save made after the backup was taken, and stops", () => {
    const before = composeWith(service62);
    const { result, after, backup, leftovers } = run(before, { saveAfterBackup: true });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("changed while this update rewrote its formbricks-migrate service");
    expect(after).toBe(`${before}# saved during the update\n`);
    // The backup is the file the rewrite displaced, so the save is in it too.
    expect(backup).toBe(after);
    expect(leftovers).toBe(false);
  });

  test("keeps a file the editor put in place while the update had set the original aside", () => {
    const before = composeWith(service62);
    const { result, after, backup, leftovers } = run(before, { saveWhileSetAside: true });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("was saved while the update replaced it, so it stays as you saved it");
    expect(after).toBe("# a new file from the editor\n");
    expect(backup).toBe(before);
    expect(leftovers).toBe(false);
  });

  test.each(otherFiles)("is not rewritten with $name, and the update stops", ({ extraFiles, env }) => {
    const { result, unchanged } = run(composeWith(service62), {
      extraFiles: { ...extraFiles, ...(env && { ".env": env }) },
      rendered: JSON.stringify({
        services: { "formbricks-migrate": { command: ["x"], entrypoint: ["sh", "-c"] } },
      }),
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("the formbricks-migrate service starts 'sh'");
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
    expect(commands).toEqual([renderCommand]);
    expect(unchanged).toBe(true);
  });
});
