import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const script = fileURLToPath(new URL("./configure-ci-license.sh", import.meta.url));
const development = "dev_" + "a".repeat(64);

const configure = (supported: boolean, key: string, legacy = "customer") => {
  const cwd = mkdtempSync(join(tmpdir(), "license-ci-"));
  try {
    if (supported) {
      const library = join(cwd, "apps/web/modules/ee/license-check/lib");
      mkdirSync(library, { recursive: true });
      writeFileSync(join(library, "development-license.ts"), "");
    }
    const dotenv = join(cwd, ".env");
    const github = join(cwd, "github-env");
    writeFileSync(dotenv, "ENVIRONMENT=production\nENTERPRISE_LICENSE_KEY=old\n");
    writeFileSync(github, "");
    execFileSync("bash", [script], {
      stdio: "pipe",
      cwd,
      env: {
        PATH: process.env.PATH,
        GITHUB_ENV: github,
        DEVELOPMENT_LICENSE_KEY: key,
        ENTERPRISE_LICENSE_KEY: legacy,
      },
    });
    return { settings: readFileSync(dotenv, "utf8"), probe: readFileSync(github, "utf8") };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
};

test("a supported build and the Workflows probe use the same normalized staging key", () => {
  expect(configure(true, " " + development + "\n")).toEqual({
    settings: "ENVIRONMENT=staging\nENTERPRISE_LICENSE_KEY=" + development + "\n",
    probe: "CI_DEVELOPMENT_LICENSE=1\n",
  });
});

test("an app without the staging protocol and a run without a development key retain customer settings", () => {
  const fallback = { settings: "ENVIRONMENT=production\nENTERPRISE_LICENSE_KEY=customer\n", probe: "" };
  expect(configure(false, development)).toEqual(fallback);
  expect(configure(true, "")).toEqual(fallback);
});

test("a fork without secrets clears any prefilled key", () => {
  expect(configure(true, "", "")).toEqual({
    settings: "ENVIRONMENT=production\nENTERPRISE_LICENSE_KEY=\n",
    probe: "",
  });
});

test("an invalid development key fails setup without falling back to shallow coverage", () => {
  expect(() => configure(true, "dev_bad")).toThrow("Invalid DEVELOPMENT_LICENSE_KEY format.");
});
