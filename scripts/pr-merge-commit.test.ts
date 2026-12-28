import yaml from "js-yaml";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, test } from "vitest";
import { fixture, repository } from "./ci-infrastructure-fixtures";

type Step = { name?: string; uses?: string; run?: string; with?: Record<string, unknown> };
type Workflow = { jobs: Record<string, { uses?: string; steps?: Step[] }> };

const load = (path: string) => yaml.load(readFileSync(join(repository, path), "utf8"));
const loadWorkflow = (path: string) => load(path) as Workflow;
const loadAction = (path: string) => load(path) as { runs: { steps: Step[] } };

/** Every actions/checkout step a workflow runs, through the local workflows and actions it calls. */
const checkouts = (path: string): { path: string; step: Step }[] => {
  const fromSteps = (source: string, steps: Step[] = []): { path: string; step: Step }[] =>
    steps.flatMap((step) => {
      if (step.uses?.startsWith("actions/checkout@")) return [{ path: source, step }];
      if (!step.uses?.startsWith("./")) return [];
      const action = join(step.uses, "action.yml");
      return fromSteps(action, loadAction(action).runs.steps);
    });
  return Object.values(loadWorkflow(path).jobs).flatMap((job) =>
    job.uses?.startsWith("./") ? checkouts(join(job.uses)) : fromSteps(path, job.steps)
  );
};

describe("the PR workflow checks one commit", () => {
  // Without `ref`, actions/checkout takes the event's commit: on a pull request its merge with the base
  // branch. One job on another commit would miss a break on `main`, or hand Sonar coverage whose line
  // numbers do not match the sources it scans.
  test("every job checks out the event's commit", () => {
    const found = checkouts(".github/workflows/pr.yml");
    const paths = found.map(({ path }) => path);
    for (const name of ["pr", "lint", "typecheck", "test", "integration-tests"]) {
      expect(paths).toContain(`.github/workflows/${name}.yml`);
    }
    expect(found.filter(({ step }) => step.with?.ref !== undefined)).toEqual([]);
  });

  test("Sonar files a pull request's analysis under the PR head, not the merge commit it scans", () => {
    const scan = loadAction(".github/actions/sonarqube-scan/action.yml").runs.steps;
    const step = scan.find(({ uses }) => uses?.startsWith("SonarSource/sonarqube-scan-action@"));
    const expressions = [...String(step?.with?.args).matchAll(/\$\{\{(.+?)\}\}/g)].map(([, body]) => body);
    const expression = expressions.find((body) => body.includes("sonar.scm.revision")) ?? "undefined";
    // `&&` and `||` mean the same in JavaScript; `format` is the one function the expression calls.
    const revision = (event: object) =>
      runInNewContext(expression, {
        github: { event },
        format: (template: string, value: string) => template.replace("{0}", value),
      });

    expect(revision({ pull_request: { head: { sha: "abc123" } } })).toBe("-Dsonar.scm.revision=abc123");
    // A push has no pull request, where Actions reads a missing property as empty instead of throwing.
    expect(revision({ pull_request: { head: {} } })).toBe("");
  });
});

// The step reads its file lists with `mapfile -d`, which needs Bash 4.4. CI has it; stock macOS ships 3.2.
const hasMapfileDelimiter = spawnSync("bash", ["-c", "mapfile -d '' files < /dev/null"]).status === 0;

describe("the migration lint step", () => {
  const migration = (name: string) => `packages/database/migration/${name}/migration.sql`;

  test("lints the PR's own migrations, not those its base branch gained since the PR was updated", (context) => {
    context.skip(!hasMapfileDelimiter && !process.env.CI, "needs Bash 4.4 or newer on the PATH");
    const { directory, env, command } = fixture();
    // Undo the fixture's narrow PATH for git, and record what would be linted.
    const path = `${env.PATH}:${process.env.PATH}`;
    command("pnpm", `printf '%s\\n' "$@" > "$FIXTURE/linted"`);
    const work = join(directory, "work");
    mkdirSync(work);
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        // prettier-ignore
        ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "user.name=CI test", "-c", "user.email=ci-test@example.com", ...args],
        { cwd: work, encoding: "utf8", stdio: "pipe" }
      ).trim();
    const commit = (file: string) => {
      mkdirSync(dirname(join(work, file)), { recursive: true });
      writeFileSync(join(work, file), "SELECT 1;\n");
      git("add", ".");
      git("commit", "--quiet", "-m", file);
      return git("rev-parse", "HEAD");
    };

    git("init", "--quiet", "--initial-branch=main");
    git("remote", "add", "origin", work);
    commit("README.md");
    git("checkout", "--quiet", "-b", "epic");
    const staleBase = commit(migration("epic_before"));
    git("checkout", "--quiet", "-b", "feature");
    commit(migration("feature"));
    git("checkout", "--quiet", "epic");
    commit(migration("epic_after"));
    git("merge", "--quiet", "--no-ff", "-m", "Merge feature into epic", "feature");

    const step = loadWorkflow(".github/workflows/lint.yml").jobs.build.steps?.find(
      ({ name }) => name === "Lint changed database migrations"
    ) as Step & { env: Record<string, string> };
    // A pull request's event carries `base.sha`, which can be older than the base the merge used.
    const expression = /^\$\{\{(.+)\}\}$/.exec(step.env.BASE_SHA)?.[1] ?? "undefined";
    const baseSha: unknown = runInNewContext(expression, {
      github: {
        base_ref: "epic",
        event: { merge_group: {}, pull_request: { base: { ref: "epic", sha: staleBase } } },
      },
    });
    const result = spawnSync("bash", ["-c", step.run ?? "exit 1"], {
      cwd: work,
      env: { ...env, PATH: path, GITHUB_WORKSPACE: work, BASE_SHA: String(baseSha) },
      encoding: "utf8",
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const linted = readFileSync(join(directory, "linted"), "utf8").trim().split("\n");
    expect(linted.filter((argument) => argument.endsWith(".sql"))).toEqual([
      join(work, migration("feature")),
    ]);
  });
});
