import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  type RenderedDockerComposeConfig,
  createTempDir,
  dockerComposeTemplatePath,
  dockerComposeTestTimeout,
  formbricksScriptPath,
  getDockerComposeProcessEnv,
  getRenderedServiceEnvironment,
  removeTempDirs,
  runDockerCompose,
} from "./formbricks-script-helpers";

afterEach(removeTempDirs);

const template = readFileSync(dockerComposeTemplatePath, "utf8");
// The installer downloads stable, which can still carry the commented settings from older releases.
const appEnvironment = "  environment: &app-environment";
const withPlaceholders = template.replace(
  appEnvironment,
  `${appEnvironment}
    # MAIL_FROM:
    # MAIL_FROM_NAME:
    # SMTP_HOST:
    # SMTP_PORT:
    # SMTP_USER:
    # SMTP_PASSWORD:
    # SMTP_AUTHENTICATED:
    # SMTP_SECURE_ENABLED:`
);

const installWithEmail = (
  compose: string,
  {
    host = "relay.example.test",
    port = "25",
    user = "",
    password = "",
    authenticated = "0",
    secure = "",
    cwd = createTempDir(),
  } = {}
) => {
  writeFileSync(join(cwd, "template.yml"), compose);
  // Use local downloads and leave the host and daemon alone; only config rendering is real. Render the finished file with real Compose.
  const install = `
    source "$1"
    sudo() { :; }
    docker() { [[ " $* " != *" config "* ]] || command docker "$@"; }
    curl() {
      if [[ "$3" == docker-compose.yml ]]; then
        cp ../template.yml "$3"
      else
        cp "$formbricks_script_dir/$3" "$3"
      fi
    }
    install_formbricks /dev/null
  `;
  execFileSync("bash", ["-c", install, "bash", formbricksScriptPath], {
    cwd,
    env: getDockerComposeProcessEnv(),
    input: [
      "surveys.example.test",
      "n",
      "n",
      "y",
      "sender@example.test",
      "",
      host,
      port,
      user,
      password,
      authenticated,
      secure,
      "n",
      "",
    ].join("\n"),
  });

  const file = join(cwd, "formbricks", "docker-compose.yml");
  const config: RenderedDockerComposeConfig = JSON.parse(
    runDockerCompose(["-f", file, "config", "--format", "json"])
  );
  return { config, envFile: join(cwd, "formbricks", ".env") };
};

test.each([
  ["current template", template],
  ["older template", withPlaceholders],
])(
  "keeps the unauthenticated relay and omits blank SMTP settings with the %s",
  (_, compose) => {
    expect(withPlaceholders).toContain("# SMTP_PASSWORD:");
    const { config } = installWithEmail(compose);
    for (const service of ["formbricks", "formbricks-migrate"]) {
      const env = getRenderedServiceEnvironment(config, service);
      expect(env).toMatchObject({
        MAIL_FROM: "sender@example.test",
        SMTP_HOST: "relay.example.test",
        SMTP_PORT: "25",
        SMTP_AUTHENTICATED: "0",
      });
      for (const key of ["SMTP_USER", "SMTP_PASSWORD", "MAIL_FROM_NAME", "SMTP_SECURE_ENABLED"]) {
        expect(env).not.toHaveProperty(key);
      }
    }
  },
  dockerComposeTestTimeout
);

test.each([
  { blank: "SMTP_USER", user: "", password: "fixture", supplied: "SMTP_PASSWORD" },
  { blank: "SMTP_PASSWORD", user: "fixture", password: "", supplied: "SMTP_USER" },
])(
  "omits a blank $blank with default authentication",
  ({ blank, user, password, supplied }) => {
    const { config } = installWithEmail(template, { user, password, authenticated: "" });
    const env = getRenderedServiceEnvironment(config, "formbricks");
    expect(env.SMTP_AUTHENTICATED).toBe("1");
    expect(env).not.toHaveProperty(blank);
    expect(env[supplied]).toBe("fixture");
  },
  dockerComposeTestTimeout
);

test(
  "preserves supplied SMTP credentials literally through Compose",
  () => {
    const password = 'fixture\\value$with&"quotes"|';
    const { config, envFile } = installWithEmail(template, {
      user: "relay-user",
      password,
      authenticated: "1",
      secure: "1",
    });
    const env = getRenderedServiceEnvironment(config, "formbricks");
    expect(env.SMTP_USER).toBe("relay-user");
    // Compose escapes dollar signs in its rendered model so it can be parsed again.
    expect(env.SMTP_PASSWORD.replaceAll("$$", "$")).toBe(password);
    expect(statSync(envFile).mode & 0o077).toBe(0);
    expect(env.SMTP_AUTHENTICATED).toBe("1");
    expect(env.SMTP_SECURE_ENABLED).toBe("1");
  },
  dockerComposeTestTimeout
);

test.each([
  {
    name: "authentication disabled",
    answers: { host: "new-relay.example.test", authenticated: "0" },
    expected: { SMTP_HOST: "new-relay.example.test", SMTP_PORT: "25", SMTP_AUTHENTICATED: "0" },
    absent: ["MAIL_FROM_NAME", "SMTP_USER", "SMTP_PASSWORD", "SMTP_SECURE_ENABLED"],
  },
  {
    name: "default authentication",
    answers: { host: "new-relay.example.test", authenticated: "" },
    expected: { SMTP_HOST: "new-relay.example.test", SMTP_PORT: "25", SMTP_AUTHENTICATED: "1" },
    absent: ["MAIL_FROM_NAME", "SMTP_USER", "SMTP_PASSWORD", "SMTP_SECURE_ENABLED"],
  },
  {
    name: "a blank host and port",
    answers: { host: "", port: "", user: "new-user", password: "new-fixture", authenticated: "1" },
    expected: { SMTP_USER: "new-user", SMTP_PASSWORD: "new-fixture", SMTP_AUTHENTICATED: "1" },
    absent: ["MAIL_FROM_NAME", "SMTP_HOST", "SMTP_PORT", "SMTP_SECURE_ENABLED"],
  },
])(
  "clears SMTP settings from an earlier attempt with $name",
  ({ answers, expected, absent }) => {
    const cwd = createTempDir();
    const first = installWithEmail(template, {
      cwd,
      host: "old-relay.example.test",
      port: "465",
      user: "old-user",
      password: "old-fixture",
      authenticated: "1",
      secure: "1",
    });
    // Older installers wrote blank answers, and a hand-edited file can use the other spellings Compose accepts.
    appendFileSync(
      first.envFile,
      'MAIL_FROM_NAME=""\nexport SMTP_PASSWORD = old-fixture\nSMTP_USER: old-user\nSMTP_REJECT_UNAUTHORIZED_TLS=0\n'
    );

    const { config, envFile } = installWithEmail(template, { ...answers, cwd });
    for (const service of ["formbricks", "formbricks-migrate"]) {
      const env = getRenderedServiceEnvironment(config, service);
      expect(env).toMatchObject({
        ...expected,
        MAIL_FROM: "sender@example.test",
        SMTP_REJECT_UNAUTHORIZED_TLS: "0",
      });
      for (const key of absent) {
        expect(env).not.toHaveProperty(key);
      }
    }
    expect(statSync(envFile).mode & 0o077).toBe(0);
  },
  dockerComposeTestTimeout
);

test(
  "disabling authentication removes a multiline password and preserves other quoted values",
  () => {
    const cwd = createTempDir();
    const { envFile } = installWithEmail(template, { cwd });
    appendFileSync(
      envFile,
      "SMTP_PASSWORD='old\\'s\nfixture'\n" +
        "NOTES[0]='first\nSMTP_HOST=literal\nINNER=\"text\nlast'\n" +
        "SMTP_REJECT_UNAUTHORIZED_TLS=0\n"
    );

    const { config } = installWithEmail(template, { cwd, authenticated: "0" });
    for (const service of ["formbricks", "formbricks-migrate"]) {
      const env = getRenderedServiceEnvironment(config, service);
      expect(env).not.toHaveProperty("SMTP_PASSWORD");
      expect(env["NOTES[0]"]).toBe('first\nSMTP_HOST=literal\nINNER="text\nlast');
      expect(env.SMTP_HOST).toBe("relay.example.test");
      expect(env.SMTP_REJECT_UNAUTHORIZED_TLS).toBe("0");
    }
  },
  dockerComposeTestTimeout
);
