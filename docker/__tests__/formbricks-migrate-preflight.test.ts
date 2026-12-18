import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import {
  type TScenario,
  composeWith,
  parse,
  renderCommand,
  run,
  service62,
} from "./formbricks-migrate-fixtures";
import {
  dockerComposeTemplatePath,
  removeTempDirs,
  updateFormbricksWithoutIpv6,
} from "./formbricks-script-helpers";

afterEach(removeTempDirs);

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
    const { result, commands } = run(readFileSync(dockerComposeTemplatePath, "utf8"), {
      rendered: rendered({ command: null, entrypoint: ["formbricks-migrate"] }),
    });

    expect(result.status).toBe(0);
    expect(commands).toEqual([renderCommand]);
  });

  test("does not take a hook's command for the service's", () => {
    const { result, commands } = run(readFileSync(dockerComposeTemplatePath, "utf8"), {
      rendered: rendered({
        entrypoint: ["formbricks-migrate"],
        post_start: [{ command: ["sh", "-c", "exit 0"] }],
      }),
    });

    expect(result.status).toBe(0);
    expect(commands).toEqual([renderCommand]);
  });
});

describe("./formbricks.sh update", () => {
  const update = (scenario: TScenario = {}) =>
    run(composeWith(service62), { ...scenario, script: updateFormbricksWithoutIpv6 });

  test.each([
    { name: "a missing service", file: composeWith("") },
    { name: "the web server default", file: composeWith("  formbricks-migrate:\n    image: app\n") },
    {
      name: "no migration in the rendered project",
      file: composeWith(service62),
      rendered: '{"services":{}}',
    },
    {
      name: "an override that clears both keys",
      file: composeWith(service62),
      rendered: JSON.stringify({ services: { "formbricks-migrate": { entrypoint: [], command: [] } } }),
    },
  ])("stops before shutdown for $name", ({ file, rendered }) => {
    const { result, commands, unchanged } = run(file, { rendered, script: updateFormbricksWithoutIpv6 });

    expect(result.status).toBe(1);
    expect(commands).toContain(renderCommand);
    expect(commands).not.toContain("docker compose down");
    expect(unchanged).toBe(true);
  });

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
