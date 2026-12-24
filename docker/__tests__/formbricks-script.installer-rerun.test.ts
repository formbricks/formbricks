import { parseEnvFile, writeGeneratedEnvFile } from "./__mocks__/formbricks-script-setup";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  type RenderedDockerComposeConfig,
  createTempDir,
  dockerComposeTemplatePath,
  dockerComposeTest,
  formbricksScriptPath,
  getDockerComposeProcessEnv,
  getRenderedServiceEnvironment,
  runDockerCompose,
  withRequiredComposeEnv,
} from "./formbricks-script-helpers";

// Rerunning the installer over an existing install downloads a fresh docker-compose.yml and rewrites .env. Every
// secret the earlier install generated must survive that: new ones sign every user out, lock out every 2FA user and
// make single-use links and encrypted integration tokens unreadable (ENG-7615).
describe("docker/formbricks.sh installer rerun keeps the existing secrets (ENG-7615)", () => {
  const appSecretKeys = ["BETTER_AUTH_SECRET", "NEXTAUTH_SECRET", "ENCRYPTION_KEY", "CRON_SECRET"] as const;
  const envSecretKeys = [
    "POSTGRES_PASSWORD",
    "HUB_API_KEY",
    "CUBEJS_API_SECRET",
    "AUTHZED_TOKEN",
    "AUTHZED_DATABASE_PASSWORD",
  ] as const;

  // The secret steps of install_formbricks, in its order: read what the earlier install left, download the
  // compose file again (here: copy the template), then write the secrets.
  const runInstallSecretSteps = (installationDir: string) => {
    const result = spawnSync(
      "bash",
      [
        "-c",
        `source "$1"
cd "$2"
existing_postgres_password=""
if [ -f .env ] || [ -f docker-compose.yml ]; then
  existing_postgres_password=$(read_existing_postgres_password .env docker-compose.yml) || exit 1
fi
read_existing_install_secrets docker-compose.yml .env || exit 1
cp "$3" docker-compose.yml
write_install_secrets docker-compose.yml .env "$existing_postgres_password"`,
        "bash",
        formbricksScriptPath,
        installationDir,
        dockerComposeTemplatePath,
      ],
      { encoding: "utf8", env: getDockerComposeProcessEnv(), timeout: 30_000 }
    );

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    return result.stdout;
  };

  const readInstalledSecrets = (installationDir: string): Record<string, string> => {
    const config = JSON.parse(
      runDockerCompose([
        "--env-file",
        join(installationDir, ".env"),
        "-f",
        join(installationDir, "docker-compose.yml"),
        "config",
        "--format",
        "json",
      ])
    ) as RenderedDockerComposeConfig;
    const app = getRenderedServiceEnvironment(config, "formbricks");
    const env = parseEnvFile(readFileSync(join(installationDir, ".env"), "utf8"));
    const secrets: Record<string, string> = {};

    // The rendered model doubles a literal dollar sign so that it can be parsed again.
    for (const key of appSecretKeys) secrets[key] = (app[key] ?? "").replaceAll("$$", "$");
    for (const key of envSecretKeys) secrets[key] = env.get(key) ?? "";
    return secrets;
  };

  // The install's RustFS steps, in its order: settle the credentials, then write them to .env.
  const runRustfsCredentialSteps = (envPath: string) =>
    spawnSync(
      "bash",
      [
        "-c",
        'source "$1"; prepare_rustfs_credentials "$2" || exit 1; rustfs_bucket_name=formbricks-uploads; rustfs_policy_name=formbricks-policy; write_rustfs_env_file "$2"',
        "bash",
        formbricksScriptPath,
        envPath,
      ],
      { encoding: "utf8" }
    );
  const existingRustfsCredentials = [
    "FORMBRICKS_RUSTFS_ADMIN_USER=formbricks-1a2b3c4d",
    "FORMBRICKS_RUSTFS_ADMIN_PASSWORD=ab+c/d=",
    "FORMBRICKS_RUSTFS_SERVICE_USER=formbricks-service-5e6f7a8b",
    "FORMBRICKS_RUSTFS_SERVICE_PASSWORD=ef/gh+ij==",
  ];

  dockerComposeTest("a rerun writes back every secret the first install generated", () => {
    const installationDir = createTempDir();

    const firstOutput = runInstallSecretSteps(installationDir);
    const firstSecrets = readInstalledSecrets(installationDir);
    const secondOutput = runInstallSecretSteps(installationDir);
    const secondSecrets = readInstalledSecrets(installationDir);

    for (const value of Object.values(firstSecrets)) expect(value).not.toBe("");
    expect(firstSecrets.NEXTAUTH_SECRET).toBe(firstSecrets.BETTER_AUTH_SECRET);
    expect(secondSecrets).toEqual(firstSecrets);
    expect(firstOutput).toContain("BETTER_AUTH_SECRET updated successfully!");
    expect(secondOutput).toContain("Kept the existing BETTER_AUTH_SECRET.");
    expect(secondOutput).toContain("Kept the existing ENCRYPTION_KEY.");
    expect(secondOutput).toContain("Kept the existing CRON_SECRET.");
    expect(secondOutput).toContain("Kept the existing PostgreSQL, Hub, Cube, and AuthZed secrets in .env");
  });

  dockerComposeTest("a rerun over an install from before the rename keeps its legacy auth secret", () => {
    const installationDir = createTempDir();
    const legacySecret = "legacy-auth-secret";
    writeFileSync(
      join(installationDir, ".env"),
      withRequiredComposeEnv("POSTGRES_PASSWORD=legacy-password\n")
    );
    writeFileSync(
      join(installationDir, "docker-compose.yml"),
      readFileSync(dockerComposeTemplatePath, "utf8")
        .replace(/^ {4}BETTER_AUTH_SECRET:\n/m, "")
        .replace(/^ {4}NEXTAUTH_SECRET:$/m, `    NEXTAUTH_SECRET: ${legacySecret}`)
        .replace(/^ {4}ENCRYPTION_KEY:$/m, "    ENCRYPTION_KEY: legacy-encryption-key")
        .replace(/^ {4}CRON_SECRET:$/m, "    CRON_SECRET: legacy-cron-secret")
    );

    runInstallSecretSteps(installationDir);
    const secrets = readInstalledSecrets(installationDir);

    expect(secrets.BETTER_AUTH_SECRET).toBe(legacySecret);
    expect(secrets.NEXTAUTH_SECRET).toBe(legacySecret);
    expect(secrets.ENCRYPTION_KEY).toBe("legacy-encryption-key");
    expect(secrets.CRON_SECRET).toBe("legacy-cron-secret");
    expect(secrets.POSTGRES_PASSWORD).toBe('"legacy-password"');
  });

  dockerComposeTest("a kept secret with characters sed and YAML treat specially comes back unchanged", () => {
    const installationDir = createTempDir();
    const secret = 'a/b&c|d\\e"f$g h#i';
    writeFileSync(join(installationDir, ".env"), withRequiredComposeEnv("POSTGRES_PASSWORD=password\n"));
    writeFileSync(
      join(installationDir, "docker-compose.yml"),
      // Compose reads `$$` as one literal dollar sign. A replacer function, because a replacement string reads it too.
      readFileSync(dockerComposeTemplatePath, "utf8").replace(
        /^ {4}ENCRYPTION_KEY:$/m,
        () => `    ENCRYPTION_KEY: '${secret.replaceAll("$", () => "$$")}'`
      )
    );

    runInstallSecretSteps(installationDir);

    expect(readInstalledSecrets(installationDir).ENCRYPTION_KEY).toBe(secret);
  });

  test("keeps the Hub key, Cube secret and AuthZed values .env already holds, and fills empty ones", () => {
    const envPath = join(createTempDir(), ".env");
    writeFileSync(
      envPath,
      [
        'POSTGRES_PASSWORD="old-password"',
        "HUB_API_KEY=existing-hub-key",
        "CUBEJS_API_SECRET=existing-cube-secret",
        "AUTHZED_TOKEN=existing-authzed-token",
        "AUTHZED_DATABASE_PASSWORD=existing-authzed-password",
        "",
      ].join("\n")
    );

    writeGeneratedEnvFile(envPath, "old-password");
    const env = parseEnvFile(readFileSync(envPath, "utf8"));

    expect(env.get("POSTGRES_PASSWORD")).toBe('"old-password"');
    expect(env.get("HUB_API_KEY")).toBe("existing-hub-key");
    expect(env.get("CUBEJS_API_SECRET")).toBe("existing-cube-secret");
    expect(env.get("AUTHZED_TOKEN")).toBe("existing-authzed-token");
    expect(env.get("AUTHZED_DATABASE_PASSWORD")).toBe("existing-authzed-password");

    writeFileSync(
      envPath,
      'POSTGRES_PASSWORD="old-password"\nHUB_API_KEY=\nCUBEJS_API_SECRET=""\nexport HUB_API_KEY=\'\' # operator note\nCUBEJS_API_SECRET="" # operator note\n'
    );
    writeGeneratedEnvFile(envPath, "old-password");
    const filled = readFileSync(envPath, "utf8");

    expect(filled).toMatch(/^HUB_API_KEY=[a-f0-9]{64}$/m);
    expect(filled).toMatch(/^CUBEJS_API_SECRET=[a-f0-9]{64}$/m);
    expect(filled.match(/^HUB_API_KEY=/gm)).toHaveLength(1);
    expect(filled.match(/^CUBEJS_API_SECRET=/gm)).toHaveLength(1);
    expect(filled).not.toContain("operator note");
  });

  test("stops before writing .env when a secret cannot be written into docker-compose.yml", () => {
    const installationDir = createTempDir();
    writeFileSync(
      join(installationDir, "docker-compose.yml"),
      readFileSync(dockerComposeTemplatePath, "utf8").replace(/^ {4}CRON_SECRET:\n/m, "")
    );

    const result = spawnSync(
      "bash",
      [
        "-c",
        'source "$1"; cd "$2"; write_install_secrets docker-compose.yml .env ""',
        "bash",
        formbricksScriptPath,
        installationDir,
      ],
      { encoding: "utf8", env: getDockerComposeProcessEnv(), timeout: 30_000 }
    );

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Could not set CRON_SECRET in docker-compose.yml");
    expect(existsSync(join(installationDir, ".env"))).toBe(false);
  });

  test("a compose-only install keeps its PostgreSQL password and says the other .env secrets are new", () => {
    const installationDir = createTempDir();
    const composePath = join(installationDir, "docker-compose.yml");
    writeFileSync(composePath, readFileSync(dockerComposeTemplatePath, "utf8"));

    const result = spawnSync(
      "bash",
      [
        "-c",
        'source "$1"; cd "$2"; existing_auth_secret=""; write_install_secrets docker-compose.yml .env kept-password',
        "bash",
        formbricksScriptPath,
        installationDir,
      ],
      { encoding: "utf8", env: getDockerComposeProcessEnv(), timeout: 30_000 }
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "Kept the existing PostgreSQL password and generated Hub, Cube, and AuthZed secrets in .env."
    );
    expect(result.stdout).not.toContain("AuthZed credentials");
  });
  dockerComposeTest("reads the secrets from the installation's files, not from the installer's shell", () => {
    const installationDir = createTempDir();
    writeFileSync(join(installationDir, ".env"), withRequiredComposeEnv("POSTGRES_PASSWORD=password\n"));
    writeFileSync(
      join(installationDir, "docker-compose.yml"),
      readFileSync(dockerComposeTemplatePath, "utf8")
    );

    // An empty `KEY:` line makes Compose take the value from the shell, so an exported one would otherwise be read.
    const result = spawnSync(
      "bash",
      [
        "-c",
        'source "$1"; cd "$2"; read_existing_install_secrets docker-compose.yml .env || exit 1; printf "[%s][%s]" "$existing_auth_secret" "$existing_encryption_key"',
        "bash",
        formbricksScriptPath,
        installationDir,
      ],
      {
        encoding: "utf8",
        env: getDockerComposeProcessEnv({
          BETTER_AUTH_SECRET: "shell-auth-secret",
          ENCRYPTION_KEY: "shell-encryption-key",
        }),
        timeout: 30_000,
      }
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("[][]");
  });

  dockerComposeTest("refuses to replace an existing secret it cannot read back exactly", () => {
    const installationDir = createTempDir();
    writeFileSync(join(installationDir, ".env"), withRequiredComposeEnv("POSTGRES_PASSWORD=password\n"));
    writeFileSync(
      join(installationDir, "docker-compose.yml"),
      readFileSync(dockerComposeTemplatePath, "utf8").replace(
        /^ {4}ENCRYPTION_KEY:$/m,
        () => '    ENCRYPTION_KEY: "first-line\\nsecond-line"'
      )
    );

    const result = spawnSync(
      "bash",
      [
        "-c",
        'source "$1"; cd "$2"; read_existing_install_secrets docker-compose.yml .env',
        "bash",
        formbricksScriptPath,
        installationDir,
      ],
      { encoding: "utf8", env: getDockerComposeProcessEnv(), timeout: 30_000 }
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "Could not read the existing ENCRYPTION_KEY exactly. Refusing to replace it."
    );
  });

  test("install_formbricks reads the existing secrets before it downloads docker-compose.yml again", () => {
    const script = readFileSync(formbricksScriptPath, "utf8");
    const install = script.slice(
      script.indexOf("install_formbricks() {"),
      script.indexOf("uninstall_formbricks() {")
    );
    const readSecrets = install.indexOf('read_existing_install_secrets "docker-compose.yml" ".env"');
    const download = install.indexOf("curl -fsSL -o docker-compose.yml");
    const writeSecrets = install.indexOf('write_install_secrets "docker-compose.yml" ".env"');

    expect(readSecrets).toBeGreaterThan(-1);
    expect(readSecrets).toBeLessThan(download);
    expect(writeSecrets).toBeGreaterThan(download);
    expect(install).not.toMatch(/(AUTH_SECRET|ENCRYPTION_KEY|CRON_SECRET)[^\n]*openssl rand/);
  });

  test("a rerun keeps the RustFS credentials .env holds", () => {
    const envPath = join(createTempDir(), ".env");
    writeFileSync(envPath, `${existingRustfsCredentials.join("\n")}\n`);

    const result = runRustfsCredentialSteps(envPath);
    const env = readFileSync(envPath, "utf8");

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Keeping the existing RustFS credentials from .env.");
    for (const line of existingRustfsCredentials) expect(env).toContain(`${line}\n`);
  });

  test("a rerun refuses an incomplete set of RustFS credentials and leaves .env unchanged", () => {
    const envPath = join(createTempDir(), ".env");
    // Bhagya's reproduction: three values kept, the service password missing.
    const contents = `${existingRustfsCredentials.slice(0, 3).join("\n")}\n`;
    writeFileSync(envPath, contents);

    const result = runRustfsCredentialSteps(envPath);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("holds only some of the RustFS credentials");
    expect(readFileSync(envPath, "utf8")).toBe(contents);
  });

  test("an install with no RustFS credentials generates all four", () => {
    const envPath = join(createTempDir(), ".env");
    writeFileSync(envPath, "POSTGRES_PASSWORD=password\n");

    const result = runRustfsCredentialSteps(envPath);
    const env = readFileSync(envPath, "utf8");

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Generating RustFS credentials...");
    expect(env).toMatch(/^FORMBRICKS_RUSTFS_ADMIN_USER=formbricks-[a-f0-9]{8}$/m);
    expect(env).toMatch(/^FORMBRICKS_RUSTFS_ADMIN_PASSWORD=.+$/m);
    expect(env).toMatch(/^FORMBRICKS_RUSTFS_SERVICE_USER=formbricks-service-[a-f0-9]{8}$/m);
    expect(env).toMatch(/^FORMBRICKS_RUSTFS_SERVICE_PASSWORD=.+$/m);
  });

  test("install_formbricks settles the RustFS credentials through prepare_rustfs_credentials", () => {
    const script = readFileSync(formbricksScriptPath, "utf8");
    const install = script.slice(
      script.indexOf("install_formbricks() {"),
      script.indexOf("uninstall_formbricks() {")
    );

    expect(install).toContain('if ! prepare_rustfs_credentials ".env"; then');
    expect(install).not.toContain("openssl rand -base64 20");
  });
});
