import {
  bareOverride,
  bindFormbricksPortToLoopback,
  duplicateRender,
  getPublishedPorts,
  loopbackPort,
  renderFormbricksPorts,
  runUpdate,
  writeDockerComposeTemplate,
} from "./__mocks__/formbricks-script-setup";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { createTempDir, formbricksScriptPath } from "./formbricks-script-helpers";

const everyInterfacePort = { mode: "ingress", target: 3000, published: "3000", protocol: "tcp" };

describe("docker/formbricks.sh loopback-only app port (ENG-3983)", () => {
  test("the updater stops before stopping the stack when a restore fails", () => {
    const { result, commands } = runUpdate({ failPortValidation: true, failRestore: true });

    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("Could not restore docker-compose.yml");
    expect(result.stdout).toContain("Stopped the update before touching the running stack");
    expect(result.stdout).not.toContain("Continuing the update");
    expect(commands).not.toContain("docker compose down");
  });

  test("the updater narrows the override Compose loads first, in Compose's order", () => {
    const { result, composePath } = runUpdate({
      extraFiles: { "compose.override.yml": bareOverride, "docker-compose.override.yml": bareOverride },
    });
    const installationDir = dirname(composePath);

    expect(result.status).toBe(0);
    expect(
      getPublishedPorts(readFileSync(join(installationDir, "compose.override.yml"), "utf8"), "formbricks")
    ).toEqual(["127.0.0.1:3000:3000"]);
    expect(readFileSync(join(installationDir, "docker-compose.override.yml"), "utf8")).toBe(bareOverride);
  });

  test("the updater narrows a docker-compose.override.yaml", () => {
    const { result, composePath } = runUpdate({
      extraFiles: { "docker-compose.override.yaml": bareOverride },
    });

    expect(result.status).toBe(0);
    expect(
      getPublishedPorts(
        readFileSync(join(dirname(composePath), "docker-compose.override.yaml"), "utf8"),
        "formbricks"
      )
    ).toEqual(["127.0.0.1:3000:3000"]);
  });

  test.each([
    "COMPOSE_FILE=docker-compose.yml:extra.yml",
    "COMPOSE_FILE: docker-compose.yml:extra.yml",
    "export COMPOSE_FILE=docker-compose.yml:extra.yml",
  ])("the updater leaves the port alone when .env has %s", (setting) => {
    const { result, composePath, composeContents, commands } = runUpdate({ envExtra: `${setting}\n` });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(".env sets COMPOSE_FILE");
    expect(result.stdout).toContain("Continuing the update with port 3000 published as before");
    expect(readFileSync(composePath, "utf8")).toBe(composeContents);
    expect(existsSync(`${composePath}.before-loopback-port`)).toBe(false);
    expect(commands).toContain("docker compose up -d");
  });

  test.each([
    [
      "a compose.yaml Compose prefers still publishes it on every interface",
      renderFormbricksPorts(everyInterfacePort),
    ],
    ["the project Compose loads publishes no port 3000", renderFormbricksPorts()],
    ["the binding is on another address", renderFormbricksPorts({ ...loopbackPort, host_ip: "::1" })],
  ])("the updater restores the file and keeps going when %s", (_case, renderedFormbricks) => {
    const { result, composePath, composeContents, commands } = runUpdate({
      extraFiles: { "compose.yaml": bareOverride },
      renderedFormbricks,
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("would not publish port 3000 on 127.0.0.1 only");
    expect(result.stdout).toContain(
      "Restored docker-compose.yml from docker-compose.yml.before-loopback-port"
    );
    expect(result.stdout).not.toContain("127.0.0.1 only. Traefik");
    expect(readFileSync(composePath, "utf8")).toBe(composeContents);
    expect(readFileSync(join(dirname(composePath), "compose.yaml"), "utf8")).toBe(bareOverride);
    expect(commands).toContain("docker compose up -d");
  });

  test("the updater spots a double publication in compact JSON too", () => {
    const { result, composePath, composeContents } = runUpdate({
      renderedFormbricks: JSON.stringify(JSON.parse(duplicateRender)),
    });

    expect(result.stdout).toContain("would publish port 3000 more than once");
    expect(readFileSync(composePath, "utf8")).toBe(composeContents);
  });

  test("the updater restores every file and keeps going when the port would be published twice", () => {
    const renderedFormbricks = duplicateRender;
    const { result, composePath, composeContents, commands } = runUpdate({ renderedFormbricks });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("would publish port 3000 more than once");
    expect(result.stdout).toContain(
      "Restored docker-compose.yml from docker-compose.yml.before-loopback-port"
    );
    expect(result.stdout).not.toContain("127.0.0.1 only");
    expect(readFileSync(composePath, "utf8")).toBe(composeContents);
    expect(commands).toContain("docker compose up -d");
  });

  test.each([
    ["27.5.1", true],
    ["28.2.2", true],
    ["28.3.3", false],
    ["29.0.1", false],
  ])("the updater warns about Docker Engine %s: %s", (engineVersion, warns) => {
    const { result } = runUpdate({ engineVersion });

    expect(result.stdout.includes("Upgrade Docker Engine to 28.3.3 or later")).toBe(warns);
  });

  test("a commented service header still scopes the rewrite to the formbricks service", () => {
    const tempDir = createTempDir();
    const composePath = join(tempDir, "docker-compose.yml");
    writeFileSync(
      composePath,
      `services:
  formbricks: # the app
    ports:
      - 3000:3000
  hub: # the hub
    ports:
      - 3000:3000
`
    );

    bindFormbricksPortToLoopback(composePath, "install");

    const updatedCompose = readFileSync(composePath, "utf8");
    expect(getPublishedPorts(updatedCompose, "formbricks")).toEqual(["127.0.0.1:3000:3000"]);
    expect(getPublishedPorts(updatedCompose, "hub")).toEqual(["3000:3000"]);
  });

  test("leaves a formbricks key outside the services section alone", () => {
    const tempDir = createTempDir();
    const composePath = join(tempDir, "docker-compose.yml");
    const compose = `services:
  web:
    image: example
volumes:
  formbricks:
    ports:
      - 3000:3000
`;
    writeFileSync(composePath, compose);

    bindFormbricksPortToLoopback(composePath, "install");

    expect(readFileSync(composePath, "utf8")).toBe(compose);
  });

  test("recognises quoted, anchored and dotted service headers", () => {
    const tempDir = createTempDir();
    const composePath = join(tempDir, "docker-compose.yml");
    writeFileSync(
      composePath,
      `services:
  "formbricks": &app
    ports:
      - 3000:3000
  hub.v2:
    ports:
      - 3000:3000
`
    );

    bindFormbricksPortToLoopback(composePath, "install");

    const updated = readFileSync(composePath, "utf8");
    expect(updated).toContain('  "formbricks": &app\n    ports:\n      - "127.0.0.1:3000:3000"\n');
    expect(updated).toContain("  hub.v2:\n    ports:\n      - 3000:3000\n");
  });

  test.each([
    ["27.5.1", false],
    ["28.0.0", true],
    ["28.1.1", true],
    ["28.2.0", false],
    ["28.3.2", false],
    ["28.3.3", true],
    ["29.1.0-rc.1", true],
    ["", true],
    ["unknown", true],
  ])("docker_engine_isolates_loopback_ports(%s) is %s", (version, isolates) => {
    const result = spawnSync(
      "bash",
      [
        "-c",
        'source "$1"; set +e; docker_engine_isolates_loopback_ports "$2"',
        "bash",
        formbricksScriptPath,
        version,
      ],
      { encoding: "utf8" }
    );

    expect(result.status === 0).toBe(isolates);
  });

  test.each([
    ["- 3000:3000 # app port", '- "127.0.0.1:3000:3000" # app port'],
    ['- "3000:3000" # app port', '- "127.0.0.1:3000:3000" # app port'],
    ["- '3000:3000'   # app", "- '127.0.0.1:3000:3000'   # app"],
  ])("keeps the trailing comment on %s", (mapping, expected) => {
    const composePath = writeDockerComposeTemplate();
    writeFileSync(composePath, readFileSync(composePath, "utf8").replace("- 3000:3000", mapping));

    bindFormbricksPortToLoopback(composePath, "install");

    expect(readFileSync(composePath, "utf8")).toContain(`      ${expected}\n`);
  });

  test("recognises comments after services: and ports:", () => {
    const tempDir = createTempDir();
    const composePath = join(tempDir, "docker-compose.yml");
    writeFileSync(
      composePath,
      `services: # the stack
  formbricks:
    ports: # published for local checks
      - 3000:3000
`
    );

    bindFormbricksPortToLoopback(composePath, "install");

    expect(getPublishedPorts(readFileSync(composePath, "utf8"), "formbricks")).toEqual([
      "127.0.0.1:3000:3000",
    ]);
  });

  test.each(["- 3000:3000:3000 # odd", '- "3000:3000"x', "- '3000:3000' :tcp"])(
    "leaves %s alone",
    (mapping) => {
      const composePath = writeDockerComposeTemplate();
      const custom = readFileSync(composePath, "utf8").replace("- 3000:3000", mapping);
      writeFileSync(composePath, custom);

      bindFormbricksPortToLoopback(composePath, "install");

      expect(readFileSync(composePath, "utf8")).toBe(custom);
    }
  );

  test("stops before writing when the mode-preserving copy fails", () => {
    const composePath = writeDockerComposeTemplate();
    const originalCompose = readFileSync(composePath, "utf8");
    chmodSync(composePath, 0o600);
    const binDir = join(createTempDir(), "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "cp"), '#!/bin/sh\ncase "$*" in *.tmp) exit 1 ;; esac\nexec /bin/cp "$@"\n', {
      mode: 0o700,
    });

    const result = spawnSync(
      "bash",
      [
        "-c",
        'source "$1"; set +e; bind_formbricks_port_to_loopback "$2"',
        "bash",
        formbricksScriptPath,
        composePath,
      ],
      { encoding: "utf8", env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ""}` } }
    );

    expect(result.status).not.toBe(0);
    expect(readFileSync(composePath, "utf8")).toBe(originalCompose);
    expect(statSync(composePath).mode & 0o777).toBe(0o600);
    expect(existsSync(`${composePath}.tmp`)).toBe(false);
    expect(existsSync(`${composePath}.before-loopback-port`)).toBe(false);
  });

  test("on install, narrows an override kept from an earlier install and backs it up", () => {
    const composePath = writeDockerComposeTemplate();
    const overridePath = join(dirname(composePath), "docker-compose.override.yml");
    writeFileSync(overridePath, bareOverride);

    bindFormbricksPortToLoopback(composePath, "install");

    expect(getPublishedPorts(readFileSync(composePath, "utf8"), "formbricks")).toEqual([
      "127.0.0.1:3000:3000",
    ]);
    expect(getPublishedPorts(readFileSync(overridePath, "utf8"), "formbricks")).toEqual([
      "127.0.0.1:3000:3000",
    ]);
    expect(readFileSync(`${overridePath}.before-loopback-port`, "utf8")).toBe(bareOverride);
  });

  test.each([
    [
      "a later service header with a dotted anchor",
      `services:
  formbricks:
    ports:
      - 3000:3000
  hub: &hub.v2
    ports:
      - 3000:3000
`,
    ],
    [
      "a block scalar that mentions ports",
      `services:
  formbricks:
    image: example
    command: |
      ports:
      - 3000:3000
`,
    ],
    [
      "a nested ports: key",
      `services:
  formbricks:
    deploy:
      ports:
        - 3000:3000
`,
    ],
  ])("only rewrites the formbricks service's own ports, with %s", (_case, contents) => {
    const composePath = join(createTempDir(), "docker-compose.yml");
    writeFileSync(composePath, contents);

    bindFormbricksPortToLoopback(composePath, "install");

    const expectedFormbricksOnly = contents.replace("- 3000:3000\n  hub", '- "127.0.0.1:3000:3000"\n  hub');
    expect(readFileSync(composePath, "utf8")).toBe(expectedFormbricksOnly);
  });

  test("keeps CRLF line endings", () => {
    const composePath = writeDockerComposeTemplate();
    const crlf = readFileSync(composePath, "utf8").replace(/\n/g, "\r\n");
    writeFileSync(composePath, crlf);

    bindFormbricksPortToLoopback(composePath, "install");

    expect(readFileSync(composePath, "utf8")).toBe(
      crlf.replace("- 3000:3000\r\n", '- "127.0.0.1:3000:3000"\r\n')
    );
  });

  test.each([
    ["a tab", "\t"],
    ["spaces and a tab", "  \t "],
  ])("keeps reading the formbricks service past a blank line with %s", (_case, blank) => {
    const composePath = join(createTempDir(), "docker-compose.yml");
    writeFileSync(
      composePath,
      `services:\n  formbricks:\n    image: x\n${blank}\n    ports:\n${blank}\n      - 3000:3000\n`
    );

    bindFormbricksPortToLoopback(composePath, "install");

    expect(readFileSync(composePath, "utf8")).toContain('      - "127.0.0.1:3000:3000"\n');
  });

  test("keeps reading the formbricks service past a blank CRLF line", () => {
    const composePath = join(createTempDir(), "docker-compose.yml");
    writeFileSync(
      composePath,
      "services:\r\n  formbricks:\r\n    image: example\r\n\r\n    ports:\r\n      - 3000:3000\r\n"
    );

    bindFormbricksPortToLoopback(composePath, "install");

    expect(readFileSync(composePath, "utf8")).toContain('      - "127.0.0.1:3000:3000"\r\n');
  });

  test("reads past a comment line inside the ports list", () => {
    const composePath = join(createTempDir(), "docker-compose.yml");
    writeFileSync(
      composePath,
      `services:
  formbricks:
    ports:
# published for local checks
      - 3000:3000
`
    );

    bindFormbricksPortToLoopback(composePath, "install");

    expect(getPublishedPorts(readFileSync(composePath, "utf8"), "formbricks")).toEqual([
      "127.0.0.1:3000:3000",
    ]);
  });

  test("is idempotent", () => {
    const composePath = writeDockerComposeTemplate();
    bindFormbricksPortToLoopback(composePath, "install");
    const onceCompose = readFileSync(composePath, "utf8");

    bindFormbricksPortToLoopback(composePath, "update");

    expect(readFileSync(composePath, "utf8")).toBe(onceCompose);
    expect(existsSync(`${composePath}.before-loopback-port`)).toBe(false);
  });
});
