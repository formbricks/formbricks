import { spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  type RenderedDockerComposeConfig,
  createTempDir,
  dockerComposeTemplatePath,
  dockerComposeTest,
  dockerComposeTestTimeout,
  formbricksScriptPath,
  getDockerComposeProcessEnv,
  getRenderedServiceEnvironment,
  removeTempDirs,
} from "./formbricks-script-helpers";

/**
 * Runs the whole installer against this repository's docker-compose.yml and reads the storage settings back from the
 * rendered app service, so a Compose change that cuts the installer's way to the app fails here.
 */

const dockerDir = dirname(dockerComposeTemplatePath);
// Everything sed, YAML, dotenv, Compose interpolation and `read` treat specially.
const awkwardValue = "p|a&s/$HOME ${X} $$ \"q\" 'r' \\d\\n #1 `t`=";

const createHost = () => {
  const hostDir = createTempDir();
  const binDir = join(hostDir, "bin");
  mkdirSync(binDir);
  const stub = (name: string, body: string) =>
    writeFileSync(join(binDir, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o700 });

  // Only rendering is real: no daemon is asked for anything. Keeps the .env each `up` starts the stack with.
  stub(
    "docker",
    `case "$*" in
  *" config"*) PATH="\${PATH#*:}" exec docker "$@" ;;
  *" up -d") cp .env "$ENV_AT_UP" ;;
esac`
  );
  stub("sudo", 'case "$1" in apt-get | groupadd | usermod) exit 0 ;; esac\nexec "$@"');
  stub("dpkg", "echo amd64");
  // Serves this checkout's docker/ directory in place of the files on GitHub.
  stub(
    "curl",
    'while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; https://*) url="$1" ;; esac; shift; done\ncp "$DOCKER_DIR/${url##*/docker/}" "$out"'
  );
  writeFileSync(join(hostDir, "os-release"), "ID=debian\nVERSION_CODENAME=bookworm\n");

  const envAtUpPath = join(hostDir, "env-at-up");
  const env = getDockerComposeProcessEnv({
    DOCKER_DIR: dockerDir,
    ENV_AT_UP: envAtUpPath,
    PATH: `${binDir}:${process.env.PATH ?? ""}`,
  });
  const envPath = join(hostDir, "formbricks", ".env");

  const run = (command: string, input = "") => {
    const result = spawnSync(
      "bash",
      ["-c", `source "$1"; host_has_ipv6() { return 1; }; ${command}`, "bash", formbricksScriptPath, hostDir],
      { cwd: hostDir, encoding: "utf8", env, input, timeout: 25_000 }
    );
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    return result;
  };

  return {
    envPath,
    envAtUpPath,
    install: (answers: string[]) =>
      run(
        'install_formbricks "$2/os-release" "$2/docker.list" "$2/docker.gpg" "$2"',
        `${answers.join("\n")}\n`
      ),
    update: () => run("update_formbricks"),
    /** The storage settings a service of the installed stack starts with. */
    readSettings: (serviceName: string): Record<string, string> => {
      const { stdout, status, stderr } = spawnSync("docker", ["compose", "config", "--format", "json"], {
        cwd: dirname(envPath),
        encoding: "utf8",
        env,
      });
      expect(status, stderr).toBe(0);
      const config = JSON.parse(stdout) as RenderedDockerComposeConfig;
      return Object.fromEntries(
        Object.entries(getRenderedServiceEnvironment(config, serviceName))
          .filter(([key]) => key.startsWith("S3_"))
          // The rendered model doubles a literal dollar sign so that it can be parsed again.
          .map(([key, value]) => [key, value.replaceAll("$$", () => "$")])
      );
    },
  };
};

const domainAnswers = (https: "y" | "n") =>
  https === "y"
    ? ["surveys.example.com", "y", "y", "ops@example.com", "y"]
    : ["surveys.example.com", "n", "y"];
const noEmail = ["n"];
const bundledStorage = ["y", "n", ""];

const readEnvValue = (envPath: string, key: string): string | undefined =>
  new RegExp(`^${key}=(.*)$`, "m").exec(readFileSync(envPath, "utf8"))?.[1];

afterEach(removeTempDirs);

describe("docker/formbricks.sh passes the storage settings to the app", () => {
  dockerComposeTest("bundled RustFS reaches the app, until a rerun turns uploads off", () => {
    const host = createHost();

    host.install([...domainAnswers("y"), ...noEmail, ...bundledStorage]);

    const secret = readEnvValue(host.envPath, "FORMBRICKS_RUSTFS_SERVICE_PASSWORD");
    expect(secret).toBeTruthy();
    expect(host.readSettings("formbricks")).toEqual({
      S3_ACCESS_KEY: readEnvValue(host.envPath, "FORMBRICKS_RUSTFS_SERVICE_USER"),
      S3_SECRET_KEY: secret,
      S3_REGION: "us-east-1",
      S3_BUCKET_NAME: "formbricks-uploads",
      S3_ENDPOINT_URL: "https://files.surveys.example.com",
      S3_FORCE_PATH_STYLE: "1",
    });
    expect(statSync(host.envPath).mode & 0o777).toBe(0o600);

    const { stdout } = host.install([...domainAnswers("y"), ...noEmail, "n"]);
    expect(host.readSettings("formbricks")).toEqual({});
    expect(stdout).not.toContain("Formbricks keeps using that storage");
  });

  dockerComposeTest("external S3 reaches the app, and a rerun replaces every earlier answer", () => {
    const host = createHost();

    host.install([
      ...domainAnswers("n"),
      ...noEmail,
      ...["y", "y", "access&key", awkwardValue, "eu-central-1", "bucket", "https://s3.example.com"],
    ]);
    const thirdParty = {
      S3_ACCESS_KEY: "access&key",
      S3_SECRET_KEY: awkwardValue,
      S3_REGION: "eu-central-1",
      S3_BUCKET_NAME: "bucket",
      S3_ENDPOINT_URL: "https://s3.example.com",
      S3_FORCE_PATH_STYLE: "1",
    };
    expect(host.readSettings("formbricks")).toEqual(thirdParty);

    // Skipping the question keeps storage the operator runs elsewhere.
    const { stdout } = host.install([...domainAnswers("n"), ...noEmail, "n"]);
    expect(stdout).toContain("Formbricks keeps using that storage");
    expect(host.readSettings("formbricks")).toEqual(thirdParty);

    // AWS S3 has no endpoint.
    host.install([
      ...domainAnswers("n"),
      ...noEmail,
      ...["y", "y", "AKIA", "secret", "us-west-2", "aws-bucket", ""],
    ]);
    expect(host.readSettings("formbricks")).toEqual({
      S3_ACCESS_KEY: "AKIA",
      S3_SECRET_KEY: "secret",
      S3_REGION: "us-west-2",
      S3_BUCKET_NAME: "aws-bucket",
    });
  });
});

describe("docker/formbricks.sh update repairs installs made without the RustFS settings", () => {
  const dropStorageSettings = (envPath: string) =>
    writeFileSync(envPath, readFileSync(envPath, "utf8").replace(/^S3_.*\n/gm, ""));

  test.each([
    { https: "y" as const, endpoint: "https://files.surveys.example.com" },
    { https: "n" as const, endpoint: "http://files.surveys.example.com" },
  ])(
    "adds the missing settings before the stack starts again (HTTPS $https)",
    ({ https, endpoint }) => {
      const host = createHost();
      host.install([...domainAnswers(https), ...noEmail, ...bundledStorage]);
      const installed = host.readSettings("formbricks");
      dropStorageSettings(host.envPath);
      expect(host.readSettings("formbricks")).toEqual({});

      const { stdout } = host.update();

      expect(stdout).toContain("added the missing S3_* settings");
      expect(installed.S3_ENDPOINT_URL).toBe(endpoint);
      expect(host.readSettings("formbricks")).toEqual(installed);
      expect(readFileSync(host.envAtUpPath, "utf8")).toBe(readFileSync(host.envPath, "utf8"));
    },
    dockerComposeTestTimeout
  );

  dockerComposeTest("writes through a symlinked .env", () => {
    const host = createHost();
    host.install([...domainAnswers("y"), ...noEmail, ...bundledStorage]);
    dropStorageSettings(host.envPath);
    const target = join(dirname(dirname(host.envPath)), "shared.env");
    renameSync(host.envPath, target);
    symlinkSync(target, host.envPath);

    host.update();

    expect(lstatSync(host.envPath).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toContain('S3_ENDPOINT_URL="https://files.surveys.example.com"');
  });

  // One setting of theirs is enough: the rest may live where Compose cannot show it, such as an IAM role.
  test.each(["S3_BUCKET_NAME=own-bucket", "export S3_REGION=eu-west-1"])(
    "keeps the storage an operator configured in the meantime (%s)",
    (setting) => {
      const host = createHost();
      host.install([...domainAnswers("y"), ...noEmail, ...bundledStorage]);
      dropStorageSettings(host.envPath);
      const before = `${readFileSync(host.envPath, "utf8")}${setting}\n`;
      writeFileSync(host.envPath, before);

      const { stdout } = host.update();

      expect(stdout).not.toContain("S3_*");
      expect(readFileSync(host.envPath, "utf8")).toBe(before);
    },
    dockerComposeTestTimeout
  );

  test.each([
    {
      change: "an unreadable files domain",
      from: /rule=Host\(`files[^`]*`\)/,
      to: "rule=PathPrefix(`/files`)",
    },
    // Compose lets a value in the file win over .env, so the repair cannot take effect.
    { change: "a blank override", from: /^ {4}WEBAPP_URL:/m, to: '    S3_SECRET_KEY: ""\n    WEBAPP_URL:' },
  ])(
    "warns and still updates when it cannot connect the app: $change",
    ({ from, to }) => {
      const host = createHost();
      host.install([...domainAnswers("y"), ...noEmail, ...bundledStorage]);
      dropStorageSettings(host.envPath);
      const composePath = join(dirname(host.envPath), "docker-compose.yml");
      const compose = readFileSync(composePath, "utf8");
      const changed = compose.replace(from, () => to);
      expect(changed).not.toBe(compose);
      writeFileSync(composePath, changed);
      const before = readFileSync(host.envPath, "utf8");

      const { stdout } = host.update();

      expect(stdout).toContain("The app is missing settings for the bundled file storage");
      expect(stdout).not.toContain("Connected the app");
      expect(stdout).toContain("Formbricks updated successfully!");
      // A half-made repair would make the next update skip it.
      expect(readFileSync(host.envPath, "utf8")).toBe(before);
      expect(readdirSync(dirname(host.envPath)).filter((name) => name.startsWith(".env.tmp"))).toEqual([]);
    },
    dockerComposeTestTimeout
  );
});
