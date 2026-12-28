import { execFileSync } from "node:child_process";
import { copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect } from "vitest";
import {
  type RenderedDockerComposeConfig,
  createTempDir,
  dockerComposeTemplatePath,
  dockerComposeTest,
  formbricksScriptPath,
  getDockerComposeProcessEnv,
  getRenderedServiceEnvironment,
  removeTempDirs,
  runDockerCompose,
  withRequiredComposeEnv,
} from "./formbricks-script-helpers";

afterEach(removeTempDirs);

const render = (dir: string): RenderedDockerComposeConfig =>
  JSON.parse(
    runDockerCompose([
      "--env-file",
      join(dir, ".env"),
      "--project-directory",
      dir,
      "config",
      "--format",
      "json",
    ])
  ) as RenderedDockerComposeConfig;

describe("Compose email and Redis settings", () => {
  for (const [scenario, overrides, expected] of [
    [
      "honours .env overrides",
      "EMAIL_VERIFICATION_DISABLED=0\nPASSWORD_RESET_DISABLED=0\nREDIS_URL=redis://cache:6380/1",
      { EMAIL_VERIFICATION_DISABLED: "0", PASSWORD_RESET_DISABLED: "0", REDIS_URL: "redis://cache:6380/1" },
    ],
    [
      "keeps email features off and uses bundled Redis by default",
      "",
      { EMAIL_VERIFICATION_DISABLED: "1", PASSWORD_RESET_DISABLED: "1", REDIS_URL: "redis://redis:6379" },
    ],
  ] as const) {
    dockerComposeTest(scenario, () => {
      const dir = createTempDir();
      copyFileSync(dockerComposeTemplatePath, join(dir, "docker-compose.yml"));
      writeFileSync(join(dir, ".env"), withRequiredComposeEnv(`POSTGRES_PASSWORD=fixture\n${overrides}`));

      const config = render(dir);
      for (const service of ["formbricks", "formbricks-migrate"]) {
        expect(getRenderedServiceEnvironment(config, service)).toMatchObject(expected);
      }
    });
  }

  dockerComposeTest("one-click saves SMTP and shows the opt-in command for a sudo-only host", () => {
    const cwd = createTempDir();
    const output = execFileSync(
      "bash",
      [
        "-c",
        `
source "$1"
sudo() { :; }
docker() { return 1; }
curl() { cp "$formbricks_script_dir/$3" "$3"; }
install_formbricks /dev/null
`,
        "bash",
        formbricksScriptPath,
      ],
      {
        cwd,
        encoding: "utf8",
        env: getDockerComposeProcessEnv(),
        input: [
          "app.example.org\nn\nn", // Domain, HTTPS, HSTS
          "y\nsender@example.org\nTest Mail\nsmtp.example.org\n587",
          "sender\nfixture\\test#&|\n\n0", // Credentials, default authentication, STARTTLS
          "n\n", // File uploads
        ].join("\n"),
      }
    );

    const app = getRenderedServiceEnvironment(render(join(cwd, "formbricks")), "formbricks");
    expect(app.SMTP_HOST).toBe("smtp.example.org");
    expect(app.SMTP_PASSWORD).toBe("fixture\\test#&|");
    expect(app.SMTP_AUTHENTICATED).toBe("1");
    expect(app.EMAIL_VERIFICATION_DISABLED).toBe("1");
    expect(app.PASSWORD_RESET_DISABLED).toBe("1");
    expect(output).toContain("EMAIL_VERIFICATION_DISABLED=0");
    expect(output).toContain("PASSWORD_RESET_DISABLED=0");
    expect(output).toContain("sudo docker compose up -d");
  });
});
