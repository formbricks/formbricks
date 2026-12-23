import {
  bareOverride,
  bindFormbricksPortToLoopback,
  duplicateRender,
  getPublishedPorts,
  legacyValkeyImage,
  multiArchValkeyImage,
  runUpdate,
  writeDockerComposeTemplate,
} from "./__mocks__/formbricks-script-setup";
import { load } from "js-yaml";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  type RenderedDockerComposeConfig,
  createTempDir,
  dockerComposeTemplatePath,
  dockerComposeTest,
  formbricksScriptPath,
  getDockerComposeProcessEnv,
  runDockerCompose,
} from "./formbricks-script-helpers";

const migrateLegacyValkeyImage = (composePath: string, validationResult: "success" | "failure"): string => {
  const validationLogPath = join(createTempDir(), "validation.log");

  execFileSync(
    "bash",
    [
      "-lc",
      `source "$1"
sudo() {
  printf '[%s] %s\\n' "$PWD" "$*" >> "$VALIDATION_LOG_PATH"
  [[ "$VALIDATION_RESULT" == "success" ]]
}
migrate_legacy_valkey_image "$2"`,
      "bash",
      formbricksScriptPath,
      composePath,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        VALIDATION_LOG_PATH: validationLogPath,
        VALIDATION_RESULT: validationResult,
      },
    }
  );

  return validationLogPath;
};

describe("docker/docker-compose.yml Redis/Valkey exposure (ENG-2184)", () => {
  // The bundled Valkey is Better Auth's session/token store (secondaryStorage). Publishing it to
  // the host binds 0.0.0.0:6379 with no password, exposing every live session token — and Docker's
  // port rule bypasses host firewalls like ufw. The app reaches it over the internal compose
  // network (REDIS_URL=redis://redis:6379), so no host publish is needed. Assert on the *resolved*
  // compose model — js-yaml expands anchors and merge keys — so a port smuggled in via an alias or
  // a `<<` merge cannot slip past a raw-text check.
  test("the redis service publishes no host port", () => {
    const doc = load(readFileSync(dockerComposeTemplatePath, "utf8")) as {
      services?: Record<string, { ports?: unknown }>;
    };
    const redis = doc.services?.redis;

    expect(redis, "the redis service is missing from docker-compose.yml").toBeTypeOf("object");
    expect(
      redis?.ports ?? [],
      "the redis (Valkey) service must not publish any host port — it is reachable only on the internal compose network (ENG-2184)"
    ).toEqual([]);
  });
});

describe("docker/formbricks.sh Valkey image migration", () => {
  test("updates the known amd64-only pin and keeps a backup", () => {
    const composePath = writeDockerComposeTemplate();
    const originalCompose = readFileSync(composePath, "utf8");

    expect(originalCompose).toContain(multiArchValkeyImage);
    writeFileSync(composePath, originalCompose.replace(multiArchValkeyImage, legacyValkeyImage));
    chmodSync(composePath, 0o600);

    const validationLogPath = migrateLegacyValkeyImage(composePath, "success");

    expect(readFileSync(composePath, "utf8")).toBe(originalCompose);
    expect(readFileSync(`${composePath}.before-valkey-8.1.9`, "utf8")).toContain(legacyValkeyImage);
    expect(statSync(composePath).mode & 0o777).toBe(0o600);
    expect(statSync(`${composePath}.before-valkey-8.1.9`).mode & 0o777).toBe(0o600);
    expect(readFileSync(validationLogPath, "utf8")).toBe(`[${dirname(composePath)}] docker compose config\n`);
  });

  test("updates the live redis service when Compose uses four-space indentation", () => {
    const tempDir = createTempDir();
    const composePath = join(tempDir, "docker-compose.yml");
    writeFileSync(
      composePath,
      `services:
    redis:
        image: ${legacyValkeyImage}
        volumes:
            - redis:/data

volumes:
    redis:
`
    );

    const validationLogPath = migrateLegacyValkeyImage(composePath, "success");

    expect(readFileSync(composePath, "utf8")).toContain(multiArchValkeyImage);
    expect(readFileSync(`${composePath}.before-valkey-8.1.9`, "utf8")).toContain(legacyValkeyImage);
    expect(readFileSync(validationLogPath, "utf8")).toBe(`[${dirname(composePath)}] docker compose config\n`);
  });

  test.each([multiArchValkeyImage, "example.com/custom-valkey@sha256:custom"])(
    "leaves the %s reference untouched",
    (image) => {
      const composePath = writeDockerComposeTemplate();
      const originalCompose = readFileSync(composePath, "utf8").replace(multiArchValkeyImage, image);
      writeFileSync(composePath, originalCompose);

      migrateLegacyValkeyImage(composePath, "failure");

      expect(readFileSync(composePath, "utf8")).toBe(originalCompose);
      expect(existsSync(`${composePath}.before-valkey-8.1.9`)).toBe(false);
    }
  );

  test("restores the original Compose file when validation fails", () => {
    const composePath = writeDockerComposeTemplate();
    const legacyCompose = readFileSync(composePath, "utf8").replace(multiArchValkeyImage, legacyValkeyImage);
    writeFileSync(composePath, legacyCompose);

    expect(() => migrateLegacyValkeyImage(composePath, "failure")).toThrow();

    expect(readFileSync(composePath, "utf8")).toBe(legacyCompose);
    expect(readFileSync(`${composePath}.before-valkey-8.1.9`, "utf8")).toBe(legacyCompose);
    expect(existsSync(`${composePath}.tmp`)).toBe(false);
  });
});

describe("docker/formbricks.sh loopback-only app port (ENG-3983)", () => {
  const runBindWithRealCompose = (files: Record<string, string>) => {
    const installationDir = createTempDir();
    for (const [name, contents] of Object.entries(files))
      writeFileSync(join(installationDir, name), contents);
    const result = spawnSync(
      "bash",
      [
        "-c",
        'source "$1"; sudo() { "$@"; }; cd "$2"; bind_formbricks_port_to_loopback docker-compose.yml validate',
        "bash",
        formbricksScriptPath,
        installationDir,
      ],
      { encoding: "utf8", env: getDockerComposeProcessEnv() }
    );
    const rendered = runDockerCompose([
      "--project-directory",
      installationDir,
      "config",
      "--format",
      "json",
      "formbricks",
    ]);
    return { result, installationDir, rendered: JSON.parse(rendered) as RenderedDockerComposeConfig };
  };

  const realComposeFile = `services:
  formbricks:
    image: ghcr.io/formbricks/formbricks:latest
    ports:
      - 3000:3000
`;
  test("binds the formbricks service's published port to loopback and leaves the rest of the file alone", () => {
    const composePath = writeDockerComposeTemplate();
    const originalCompose = readFileSync(composePath, "utf8");
    expect(getPublishedPorts(originalCompose, "formbricks")).toEqual(["3000:3000"]);

    bindFormbricksPortToLoopback(composePath, "install");

    const updatedCompose = readFileSync(composePath, "utf8");
    expect(getPublishedPorts(updatedCompose, "formbricks")).toEqual(["127.0.0.1:3000:3000"]);
    expect(updatedCompose).toContain('      - "127.0.0.1:3000:3000"\n');
    expect(updatedCompose.replace('"127.0.0.1:3000:3000"', "3000:3000")).toBe(originalCompose);
    expect(existsSync(`${composePath}.before-loopback-port`)).toBe(false);
  });

  test.each([
    ['"3000:3000"', '"127.0.0.1:3000:3000"'],
    ["'3000:3000'", "'127.0.0.1:3000:3000'"],
    ["3000:3000/tcp", '"127.0.0.1:3000:3000/tcp"'],
  ])("rewrites %s, quoted as Compose recommends", (mapping, expected) => {
    const composePath = writeDockerComposeTemplate();
    writeFileSync(composePath, readFileSync(composePath, "utf8").replace("- 3000:3000", `- ${mapping}`));

    bindFormbricksPortToLoopback(composePath, "install");

    expect(readFileSync(composePath, "utf8")).toContain(`      - ${expected}\n`);
  });

  test.each(["127.0.0.1:3000:3000", "0.0.0.0:3000:3000", "8080:3000", "10.0.0.5:3000:3000"])(
    "leaves an operator's %s mapping untouched",
    (mapping) => {
      const composePath = writeDockerComposeTemplate();
      const customCompose = readFileSync(composePath, "utf8").replace("- 3000:3000", `- ${mapping}`);
      writeFileSync(composePath, customCompose);

      const validationLogPath = bindFormbricksPortToLoopback(composePath, "update");

      expect(readFileSync(composePath, "utf8")).toBe(customCompose);
      expect(existsSync(`${composePath}.before-loopback-port`)).toBe(false);
      expect(existsSync(validationLogPath)).toBe(false);
    }
  );

  test("only touches the formbricks service, with any indentation", () => {
    const tempDir = createTempDir();
    const composePath = join(tempDir, "docker-compose.yml");
    writeFileSync(
      composePath,
      `services:
    other:
        image: example
        ports:
            - 3000:3000
    formbricks:
        image: ghcr.io/formbricks/formbricks:latest
        ports:
            - 3000:3000
        environment:
            WEBAPP_URL: http://localhost:3000
`
    );

    bindFormbricksPortToLoopback(composePath, "install");

    const updatedCompose = readFileSync(composePath, "utf8");
    expect(getPublishedPorts(updatedCompose, "formbricks")).toEqual(["127.0.0.1:3000:3000"]);
    expect(getPublishedPorts(updatedCompose, "other")).toEqual(["3000:3000"]);
  });

  test("on update, keeps a backup with the file's mode and validates the result", () => {
    const composePath = writeDockerComposeTemplate();
    const originalCompose = readFileSync(composePath, "utf8");
    chmodSync(composePath, 0o600);

    const validationLogPath = bindFormbricksPortToLoopback(composePath, "update");

    expect(getPublishedPorts(readFileSync(composePath, "utf8"), "formbricks")).toEqual([
      "127.0.0.1:3000:3000",
    ]);
    expect(readFileSync(`${composePath}.before-loopback-port`, "utf8")).toBe(originalCompose);
    expect(statSync(composePath).mode & 0o777).toBe(0o600);
    expect(statSync(`${composePath}.before-loopback-port`).mode & 0o777).toBe(0o600);
    expect(readFileSync(validationLogPath, "utf8")).toBe(
      `[${dirname(composePath)}] docker compose config\n[${dirname(composePath)}] docker compose config --format json formbricks\n`
    );
  });

  test("on update, restores the original when the result does not validate", () => {
    const composePath = writeDockerComposeTemplate();
    const originalCompose = readFileSync(composePath, "utf8");

    expect(() => bindFormbricksPortToLoopback(composePath, "update", "failure")).toThrow();

    expect(readFileSync(composePath, "utf8")).toBe(originalCompose);
    expect(existsSync(`${composePath}.tmp`)).toBe(false);
  });

  test("the updater narrows an existing install's port after its last gate, before stopping the stack", () => {
    const { result, composePath, composeContents, commands } = runUpdate();

    expect(result.status).toBe(0);
    expect(getPublishedPorts(readFileSync(composePath, "utf8"), "formbricks")).toEqual([
      "127.0.0.1:3000:3000",
    ]);
    expect(readFileSync(`${composePath}.before-loopback-port`, "utf8")).toBe(composeContents);
    const validation = commands.indexOf("docker compose config\n");
    expect(validation).toBeGreaterThan(commands.indexOf("upgrade check"));
    expect(validation).toBeLessThan(commands.indexOf("docker compose down"));
  });

  test("a gate that stops the update leaves the port and the file untouched", () => {
    const { result, composePath, composeContents, commands } = runUpdate({ failUpgradeCheck: true });

    expect(result.status).not.toBe(0);
    expect(readFileSync(composePath, "utf8")).toBe(composeContents);
    expect(existsSync(`${composePath}.before-loopback-port`)).toBe(false);
    expect(commands).not.toContain("docker compose config\n");
    expect(result.stdout).not.toContain("127.0.0.1 only");
  });

  test("the updater restores the file and still updates when the narrowed file does not validate", () => {
    const { result, composePath, composeContents, commands } = runUpdate({ failPortValidation: true });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "Restored docker-compose.yml from docker-compose.yml.before-loopback-port"
    );
    expect(result.stdout).toContain("Continuing the update with port 3000 published as before");
    expect(readFileSync(composePath, "utf8")).toBe(composeContents);
    expect(commands).toContain("docker compose up -d");
  });

  test("the updater validates the project the way its own `up` loads it, with no -f", () => {
    const { commands } = runUpdate({ withOverride: true });

    expect(commands).toContain("docker compose config\n");
    expect(commands).not.toMatch(/docker compose -f .* config/);
  });

  test("the updater narrows the override's bare mapping in the same transaction", () => {
    const overrideContents = `services:
  formbricks:
    ports:
      - 3000:3000 # from an older guide
`;
    const { result, composePath } = runUpdate({ withOverride: true, overrideContents });
    const overridePath = composePath.replace("docker-compose.yml", "docker-compose.override.yml");

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Changed: docker-compose.yml docker-compose.override.yml (");
    expect(readFileSync(overridePath, "utf8")).toContain(
      '      - "127.0.0.1:3000:3000" # from an older guide\n'
    );
    expect(readFileSync(`${overridePath}.before-loopback-port`, "utf8")).toBe(overrideContents);
    expect(getPublishedPorts(readFileSync(composePath, "utf8"), "formbricks")).toEqual([
      "127.0.0.1:3000:3000",
    ]);
  });

  test.each([
    ["the port would be published twice", { renderedFormbricks: duplicateRender }],
    ["the merged project does not render", { failPortValidation: true }],
  ])("the updater restores the override too when %s", (_case, options) => {
    const { result, composePath, composeContents, commands } = runUpdate({
      withOverride: true,
      overrideContents: bareOverride,
      ...options,
    });
    const overridePath = composePath.replace("docker-compose.yml", "docker-compose.override.yml");

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "Restored docker-compose.yml from docker-compose.yml.before-loopback-port"
    );
    expect(result.stdout).toContain(
      "Restored docker-compose.override.yml from docker-compose.override.yml.before-loopback-port"
    );
    expect(readFileSync(composePath, "utf8")).toBe(composeContents);
    expect(readFileSync(overridePath, "utf8")).toBe(bareOverride);
    expect(commands).toContain("docker compose up -d");
  });

  // Only the file saved during the check stays as saved; the override, untouched since, goes back.
  test("the updater stops before touching the stack when a file is saved while it validates the port", () => {
    const { result, composePath, composeContents, commands } = runUpdate({
      failPortValidation: true,
      editDuringValidation: true,
      withOverride: true,
      overrideContents: bareOverride,
    });
    const overridePath = composePath.replace("docker-compose.yml", "docker-compose.override.yml");

    expect(result.status).toBe(1);
    expect(readFileSync(composePath, "utf8")).toContain("# saved during the check");
    expect(existsSync(`${composePath}.before-loopback-port`)).toBe(true);
    expect(readFileSync(`${composePath}.before-loopback-port`, "utf8")).toBe(composeContents);
    expect(readFileSync(overridePath, "utf8")).toBe(bareOverride);
    expect(result.stdout).toContain(
      "❌ docker-compose.yml changed while the update checked it, so the update left it as you saved it."
    );
    expect(result.stdout).toContain(
      "❌ Stopped the update before touching the running stack. Once the files above are the versions you want, rerun it."
    );
    expect(commands).not.toContain("docker compose down");
    expect(commands).not.toContain("docker compose up -d");
  });

  dockerComposeTest("with real Compose, the narrowed project publishes the port on loopback only", () => {
    const { result, installationDir, rendered } = runBindWithRealCompose({
      "docker-compose.yml": realComposeFile,
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("publishes port 3000 on 127.0.0.1 only");
    expect(existsSync(join(installationDir, "docker-compose.yml.before-loopback-port"))).toBe(true);
    expect(rendered.services.formbricks.ports).toEqual([
      expect.objectContaining({ host_ip: "127.0.0.1", published: "3000", target: 3000 }),
    ]);
  });

  dockerComposeTest(
    "with real Compose, a compose.yaml it prefers keeps the update from claiming the port is narrowed",
    () => {
      const { result, installationDir } = runBindWithRealCompose({
        "docker-compose.yml": realComposeFile,
        "compose.yaml": realComposeFile,
      });

      expect(result.status).toBe(1);
      expect(result.stdout).toContain("would not publish port 3000 on 127.0.0.1 only");
      expect(result.stdout).not.toContain("127.0.0.1 only. Traefik");
      expect(readFileSync(join(installationDir, "docker-compose.yml"), "utf8")).toBe(realComposeFile);
    }
  );
});
