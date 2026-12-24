import { writeDockerComposeTemplate } from "./__mocks__/formbricks-script-setup";
import { load } from "js-yaml";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createTempDir, formbricksScriptPath, getServiceBlock } from "./formbricks-script-helpers";

const addFormbricksTraefikLabels = (
  composePath: string,
  hstsEnabled: "y" | "n",
  httpsSetup: "y" | "n"
): void => {
  execFileSync(
    "bash",
    [
      "-lc",
      'source "$1"; add_formbricks_traefik_labels "$2" "example.com" "$3" "$4"',
      "bash",
      formbricksScriptPath,
      composePath,
      hstsEnabled,
      httpsSetup,
    ],
    { encoding: "utf8" }
  );
};

describe("docker/formbricks.sh Traefik label injection", () => {
  test("pins a Traefik whose buffering middleware keeps empty auth redirects", () => {
    // Before v3.6.15 the auth routers' buffering middleware turned an empty chunked 302, the answer to every
    // OAuth/SSO callback, into a 500 (traefik#11568). docker/traefik-auth-smoke.sh proves it live.
    const image = execFileSync(
      "bash",
      ["-c", 'source "$1"; printf %s "$traefik_image"', "bash", formbricksScriptPath],
      { encoding: "utf8" }
    );
    const version = /^traefik:v(\d+)\.(\d+)\.(\d+)$/.exec(image);

    expect(version).not.toBeNull();
    const [major, minor, patch] = (version ?? []).slice(1).map(Number);
    expect(major * 1_000_000 + minor * 1_000 + patch).toBeGreaterThanOrEqual(3_006_015);
  });

  test.each([
    ["y", "y"],
    ["y", "n"],
    ["n", "y"],
    ["n", "n"],
  ])("writes a static config that refuses encoded path characters (HSTS %s, HTTPS %s)", (hsts, https) => {
    const configPath = join(createTempDir(), "traefik.yaml");
    execFileSync(
      "bash",
      [
        "-c",
        'source "$1"; write_traefik_config "$2" "$3" "$4" ops@example.com',
        "bash",
        formbricksScriptPath,
        configPath,
        hsts,
        https,
      ],
      { encoding: "utf8" }
    );
    type EntryPointHttp = {
      encodedCharacters?: Record<string, boolean>;
      redirections?: { entryPoint: { to: string } };
      middlewares?: string[];
      tls?: { certResolver?: string };
    };
    type EntryPoint = {
      http: EntryPointHttp;
      transport: { respondingTimeouts: { readTimeout: string } };
    };
    const config = load(readFileSync(configPath, "utf8")) as {
      entryPoints: { web: EntryPoint; websecure: EntryPoint };
      providers: { docker: { exposedByDefault: boolean }; file: { directory: string } };
      certificatesResolvers?: { default: { acme: { email: string } } };
    };
    const { web, websecure } = config.entryPoints;

    // The read timeout is what bounds how long a slow sender can hold the auth routers' buffer.
    expect(web.transport.respondingTimeouts.readTimeout).toBe("60s");
    expect(websecure.transport.respondingTimeouts.readTimeout).toBe("60s");
    expect(config.providers.docker.exposedByDefault).toBe(false);
    expect(config.providers.file.directory).toBe("/");

    // Traefik refused all seven by default until v3.6.7; the installer keeps refusing them on both entry points.
    for (const entryPoint of [web.http, websecure.http]) {
      expect(entryPoint.encodedCharacters).toEqual({
        allowEncodedSlash: false,
        allowEncodedBackSlash: false,
        allowEncodedNullCharacter: false,
        allowEncodedSemicolon: false,
        allowEncodedPercent: false,
        allowEncodedQuestionMark: false,
        allowEncodedHash: false,
      });
    }
    expect(web.http.redirections?.entryPoint.to).toBe(hsts === "y" ? "websecure" : undefined);
    expect(websecure.http.middlewares).toEqual(hsts === "y" ? ["hstsHeader"] : undefined);
    expect(websecure.http.tls?.certResolver).toBe(https === "y" ? "default" : undefined);
    expect(config.certificatesResolvers?.default.acme.email).toBe(
      https === "y" ? "ops@example.com" : undefined
    );
  });

  test("adds HTTPS Traefik labels to the formbricks service only", () => {
    const composePath = writeDockerComposeTemplate();
    const originalSpicedbBlock = getServiceBlock(readFileSync(composePath, "utf8"), "spicedb");

    addFormbricksTraefikLabels(composePath, "y", "y");

    const composeContents = readFileSync(composePath, "utf8");
    const formbricksMigrateBlock = getServiceBlock(composeContents, "formbricks-migrate");
    const formbricksBlock = getServiceBlock(composeContents, "formbricks");
    const authzedBootstrapBlock = getServiceBlock(composeContents, "authzed-db-bootstrap");
    const authzedOpsBlock = getServiceBlock(composeContents, "authzed-ops");
    const authzedInitializeBlock = getServiceBlock(composeContents, "authzed-initialize");
    const spicedbBlock = getServiceBlock(composeContents, "spicedb");

    expect(formbricksMigrateBlock).not.toContain("    labels:");
    expect(formbricksMigrateBlock).not.toContain("traefik.enable=true");
    expect(authzedBootstrapBlock).toContain("authzed-postgres-bootstrap.sh");
    expect(authzedBootstrapBlock).not.toContain("traefik.enable=true");
    expect(spicedbBlock).toBe(originalSpicedbBlock);
    expect(spicedbBlock).not.toContain("traefik.enable=true");
    expect(authzedOpsBlock).toContain('profiles: ["authzed-ops"]');
    expect(authzedOpsBlock).not.toContain("traefik.enable=true");
    expect(authzedInitializeBlock).toContain('command: ["upgrade", "prepare"]');
    expect(authzedInitializeBlock).not.toContain("traefik.enable=true");
    expect(formbricksBlock).toContain("    labels:");
    expect(formbricksBlock.indexOf("    labels:")).toBeLessThan(formbricksBlock.indexOf("    environment:"));
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks.rule=Host(`example.com`)");
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks.entrypoints=websecure");
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks.tls.certresolver=default");
    expect(formbricksBlock).toContain("traefik.http.services.formbricks.loadbalancer.server.port=3000");
    expect(formbricksBlock).toContain(
      "traefik.http.routers.feedback-records-token.rule=Host(`example.com`) && Path(`/api/v3/feedbackRecords/token`)"
    );
    expect(formbricksBlock).toContain("traefik.http.routers.feedback-records-token.tls.certresolver=default");
    expect(formbricksBlock).toContain("traefik.http.middlewares.hstsHeader.headers.stsSeconds=31536000");
    expect(formbricksBlock).not.toContain("traefik.http.routers.formbricks_http.entrypoints=web");
    expect(formbricksBlock).toContain(
      "traefik.http.middlewares.auth-body-limit.buffering.maxRequestBodyBytes=1048576"
    );
    expect(formbricksBlock).toContain(
      "traefik.http.middlewares.auth-body-limit.buffering.memRequestBodyBytes=1048576"
    );
    expect(formbricksBlock).toContain(
      "traefik.http.routers.formbricks-auth.rule=Host(`example.com`) && PathPrefix(`/api/auth`)"
    );
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks-auth.priority=1000");
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks-auth.entrypoints=websecure");
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks-auth.tls.certresolver=default");
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks-auth.service=formbricks");
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks-auth.middlewares=auth-body-limit");
    expect(formbricksBlock).not.toContain("formbricks-auth-http");

    const compose = load(composeContents) as { services: { formbricks: { labels: string[] } } };
    expect(compose.services.formbricks.labels).toContain(
      "traefik.http.routers.formbricks-auth.rule=Host(`example.com`) && PathPrefix(`/api/auth`)"
    );
  });

  test("omits ACME certresolver labels when HTTPS setup is disabled", () => {
    const composePath = writeDockerComposeTemplate();

    addFormbricksTraefikLabels(composePath, "y", "n");

    const composeContents = readFileSync(composePath, "utf8");
    const formbricksBlock = getServiceBlock(composeContents, "formbricks");

    expect(formbricksBlock).toContain("traefik.http.routers.formbricks.entrypoints=websecure");
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks.tls=true");
    expect(formbricksBlock).toContain("traefik.http.routers.feedback-records-token.tls=true");
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks-auth.tls=true");
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks-auth.middlewares=auth-body-limit");
    expect(formbricksBlock).toContain("traefik.http.middlewares.hstsHeader.headers.stsSeconds=31536000");
    expect(formbricksBlock).not.toContain("tls.certresolver=default");
    expect(formbricksBlock).not.toContain("formbricks-auth-http");
  });

  test("adds HTTP fallback labels when HSTS is disabled", () => {
    const composePath = writeDockerComposeTemplate();

    addFormbricksTraefikLabels(composePath, "n", "n");

    const composeContents = readFileSync(composePath, "utf8");
    const formbricksMigrateBlock = getServiceBlock(composeContents, "formbricks-migrate");
    const formbricksBlock = getServiceBlock(composeContents, "formbricks");

    expect(formbricksMigrateBlock).not.toContain("    labels:");
    expect(formbricksBlock).toContain("    labels:");
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks_http.entrypoints=web");
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks_http.rule=Host(`example.com`)");
    expect(formbricksBlock).toContain(
      "traefik.http.routers.feedback-records-token-http.rule=Host(`example.com`) && Path(`/api/v3/feedbackRecords/token`)"
    );
    expect(formbricksBlock).toContain(
      "traefik.http.routers.formbricks-auth-http.rule=Host(`example.com`) && PathPrefix(`/api/auth`)"
    );
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks-auth-http.entrypoints=web");
    expect(formbricksBlock).toContain(
      "traefik.http.routers.formbricks-auth-http.middlewares=auth-body-limit"
    );
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks-auth-http.priority=1000");
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks-auth-http.service=formbricks");
    expect(formbricksBlock).not.toContain("formbricks-auth-http.tls");
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks-auth.middlewares=auth-body-limit");
    expect(formbricksBlock).not.toContain("tls.certresolver=default");
    expect(formbricksBlock).not.toContain("traefik.http.middlewares.hstsHeader.headers.stsSeconds=31536000");
  });

  test("caps auth bodies on both entrypoints when HTTPS is on and HSTS is off", () => {
    const composePath = writeDockerComposeTemplate();

    addFormbricksTraefikLabels(composePath, "n", "y");

    const formbricksBlock = getServiceBlock(readFileSync(composePath, "utf8"), "formbricks");

    expect(formbricksBlock).toContain("traefik.http.routers.formbricks-auth.tls.certresolver=default");
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks-auth.middlewares=auth-body-limit");
    expect(formbricksBlock).toContain("traefik.http.routers.formbricks-auth-http.entrypoints=web");
    expect(formbricksBlock).toContain(
      "traefik.http.routers.formbricks-auth-http.middlewares=auth-body-limit"
    );
    expect(formbricksBlock).not.toContain("formbricks-auth-http.tls");
  });

  test("fails when the formbricks service insertion point is missing", () => {
    const tempDir = createTempDir();
    const composePath = join(tempDir, "docker-compose.yml");

    writeFileSync(
      composePath,
      `services:
  formbricks:
    image: ghcr.io/formbricks/formbricks:latest
`
    );

    expect(() => {
      addFormbricksTraefikLabels(composePath, "y", "y");
    }).toThrow();
    expect(existsSync(`${composePath}.tmp`)).toBe(false);
  });
});
