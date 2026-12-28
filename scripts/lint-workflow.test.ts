import yaml from "js-yaml";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { repository } from "./ci-infrastructure-fixtures";

type Step = { run?: string; "timeout-minutes"?: number };
type Workflow = { jobs: { build: { "timeout-minutes": number; steps: Step[] } } };

describe("Linters job", () => {
  const workflow = yaml.load(
    readFileSync(join(repository, ".github/workflows/lint.yml"), "utf8")
  ) as Workflow;
  const job = workflow.jobs.build;
  const lint = job.steps.find((step) => step.run?.trim() === "pnpm lint");

  test("a hung lint step times out before the job can cancel it", () => {
    // Reserve six minutes for setup (up to five minutes in recent runs) and cleanup.
    expect(lint?.["timeout-minutes"]).toBeGreaterThan(0);
    expect(lint?.["timeout-minutes"]).toBeLessThanOrEqual(job["timeout-minutes"] - 6);
  });

  test("pnpm lint streams Turbo task output even if a task never finishes", () => {
    const pkg = JSON.parse(readFileSync(join(repository, "package.json"), "utf8")) as {
      scripts: { lint: string };
    };
    const command = pkg.scripts.lint
      .split("&&")
      .find((part) => part.trim().startsWith("turbo run lint:code"));
    expect(command?.split(/\s+/)).toContain("--log-order=stream");
  });
});
