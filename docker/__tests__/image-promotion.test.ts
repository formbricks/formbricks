import { load } from "js-yaml";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, test } from "vitest";
import { buildIdentity } from "../../.github/actions/prepare-docker-image/build-identity.mjs";

type Step = {
  name?: string;
  id?: string;
  if?: string;
  run?: string;
  uses?: string;
  "continue-on-error"?: boolean;
  with?: Record<string, string>;
  env?: Record<string, string>;
};
const action = load(
  readFileSync(
    fileURLToPath(new URL("../../.github/actions/prepare-docker-image/action.yml", import.meta.url)),
    "utf8"
  )
) as { runs: { steps: Step[] } };
const steps = action.runs.steps;
const validation = load(
  readFileSync(
    fileURLToPath(new URL("../../.github/workflows/docker-build-validation.yml", import.meta.url)),
    "utf8"
  )
) as { jobs: { "validate-docker-build": Job } };

describe("PR builder isolation", () => {
  test.each([
    { event: "pull_request", fork: false, head: "formbricks/formbricks", blacksmith: true },
    { event: "pull_request", fork: false, head: "contributor/formbricks", blacksmith: false },
    { event: "pull_request", fork: true, head: "formbricks/formbricks", blacksmith: false },
    { event: "workflow_dispatch", fork: false, blacksmith: true },
    { event: "workflow_dispatch", fork: false, forceLocal: true, blacksmith: false },
    { event: "workflow_dispatch", fork: true, blacksmith: false },
    { event: "merge_group", fork: false, blacksmith: false },
    { event: "merge_group", fork: false, head: "contributor/formbricks", blacksmith: false },
  ])(
    "routes $event with fork=$fork and head=$head",
    ({ event, fork, head, forceLocal = false, blacksmith }) => {
      const job = validation.jobs["validate-docker-build"];
      const github = {
        event_name: event,
        repository: "formbricks/formbricks",
        event: {
          repository: { fork },
          ...(head ? { pull_request: { head: { repo: { full_name: head } } } } : {}),
        },
      };
      // These workflow expressions use boolean/string operators shared with JavaScript.
      // Execute the actual routing expressions so runner choice and builder setup stay aligned.
      const evaluate = (expression: string) =>
        runInNewContext(expression.slice(3, -2), { github, inputs: { force_local_builder: forceLocal } });
      expect(evaluate(job.env?.BLACKSMITH_BUILD ?? "")).toBe(blacksmith);
      expect(evaluate(job["runs-on"] ?? "")).toBe(
        blacksmith ? "blacksmith-16vcpu-ubuntu-2404" : "ubuntu-24.04"
      );
    }
  );
});

describe("image startup validation", () => {
  test.each([true, false])(
    "cleans up and only starts the browser after health succeeds (healthy=%s)",
    (healthy) => {
      const directory = mkdtempSync(join(tmpdir(), "image-workflow-"));
      const trace = join(directory, "calls");
      try {
        const script = validation.jobs["validate-docker-build"].steps.find(
          (step) => step.name === "Test Docker Image with Health Check"
        )?.run;
        expect(script).toBeTruthy();
        // Execute the actual workflow shell with disposable boundaries; timeout polling never sleeps.
        const boundaries = String.raw`
        docker() {
          printf '%s\n' "$1" >> "$TRACE"
          case "$1" in
            inspect) echo true ;;
            logs) printf '%s\n' 'Environment variables validated successfully' 'Running database migrations' 'Running SAML database setup' ;;
          esac
        }
        curl() { test "$SMOKE_HEALTHY" = true; }
        sleep() { :; }
        psql() { printf 'fixture\n' >> "$TRACE"; }
        node() { printf 'browser\n' >> "$TRACE"; }
      `;
        const result = spawnSync("/bin/bash", ["-c", boundaries + script], {
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            GITHUB_SHA: "fixture",
            DUMMY_ENCRYPTION_KEY: "fixture",
            TRACE: trace,
            SMOKE_HEALTHY: String(healthy),
          },
        });
        const calls = readFileSync(trace, "utf8").trim().split("\n");
        expect(result.status).toBe(healthy ? 0 : 1);
        expect(calls.filter((call) => call === "rm")).toHaveLength(1);
        expect(calls.at(-1)).toBe("rm");
        if (healthy) {
          expect(calls.slice(-3)).toEqual(["fixture", "browser", "rm"]);
        } else {
          expect(result.stdout).toContain("Health check failed");
          expect(calls).not.toContain("fixture");
          expect(calls).not.toContain("browser");
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );
});

type Job = {
  permissions?: Record<string, string>;
  needs?: string | string[];
  if?: string;
  "runs-on"?: string;
  env?: Record<string, string>;
  outputs?: Record<string, string>;
  strategy?: { matrix: { include: { platform: string; runner: string }[] } };
  steps: Step[];
};
const workflow = (name: string) =>
  load(
    readFileSync(fileURLToPath(new URL(`../../.github/workflows/${name}.yml`, import.meta.url)), "utf8")
  ) as {
    jobs: Record<string, Job>;
    permissions?: Record<string, string>;
    env?: Record<string, string>;
    on?: { workflow_dispatch?: { inputs?: Record<string, { default?: boolean }> } };
  };
const composite = (name: string) =>
  load(
    readFileSync(fileURLToPath(new URL(`../../.github/actions/${name}/action.yml`, import.meta.url)), "utf8")
  ) as {
    outputs?: Record<string, { value: string }>;
    runs: { steps: Step[] };
  };
// The cloud and community candidates are built by the same composite actions from two workflows, so
// each workflow's jobs ask only for their own registry's token scope.
const candidateWorkflows = [
  { name: "build-and-push-ecr", registry: "ecr", scope: "id-token" },
  { name: "build-docker-candidate", registry: "ghcr", scope: "packages" },
];
const candidateStage = (name: string, stage: "build" | "merge") =>
  workflow(name).jobs[stage].steps.find((step) => step.uses?.endsWith(`/${stage}-candidate-image`));

describe("release promotion boundary", () => {
  test("logs in and tags the deployment-check image in GHCR using the declared environment", () => {
    const release = workflow("release-docker-github");
    const job = release.jobs["deployment-check"];
    const tags = job.steps.find((step) => step.id === "tags")!;
    const login = job.steps.find((step) => step.uses?.startsWith("docker/login-action@"))!;
    const context = {
      github: { repository_owner: "Formbricks" },
      needs: { build: { outputs: { IMAGE_TAG: "6.1.2" } } },
      inputs: { MAKE_LATEST: true, IS_PRERELEASE: false },
    };
    const evaluate = (value: string, env: Record<string, string>) =>
      value.startsWith("${{") ? String(runInNewContext(value.slice(3, -2), { ...context, env })) : value;
    const inheritedEnv = { ...release.env, ...job.env };
    const tagEnv = Object.fromEntries(
      Object.entries(tags.env ?? {}).map(([key, value]) => [key, evaluate(value, inheritedEnv)])
    );
    const directory = mkdtempSync(join(tmpdir(), "deployment-check-tags-"));
    const output = join(directory, "output");
    try {
      const result = spawnSync("/bin/bash", ["-c", tags.run!], {
        encoding: "utf8",
        env: { PATH: process.env.PATH, ...inheritedEnv, ...tagEnv, GITHUB_OUTPUT: output },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(output, "utf8")).toBe(
        "tags<<EOF\nghcr.io/formbricks/deployment-check:6.1.2\nghcr.io/formbricks/deployment-check:latest\nEOF\n"
      );
      expect(evaluate(login.with!.registry, { ...inheritedEnv, ...login.env })).toBe("ghcr.io");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("keeps the Blacksmith trial opt-in and outside the publishing path", () => {
    const experimental = workflow("release-docker-github-experimental");
    expect(experimental.on?.workflow_dispatch?.inputs?.blacksmith_trial.default).toBe(false);
    expect(experimental.jobs["blacksmith-trial"].if).toBe("inputs.blacksmith_trial");
    expect(experimental.jobs["build-community-testing"].if).toBe("${{ !inputs.blacksmith_trial }}");
    expect(experimental.jobs.validate.needs).toBe("build-community-testing");
    expect(experimental.jobs.promote.needs).toContain("build-community-testing");

    const trial = workflow("blacksmith-docker-trial");
    expect(trial.permissions).toEqual({ contents: "read" });
    const build = trial.jobs.build.steps.find((step) => step.id === "build");
    expect(build?.with?.push).toBe(false);
    expect(build?.with?.load).toBe(true);
  });

  test("pushes run-specific tags until validation", () => {
    const build = composite("build-candidate-image").runs.steps.find(
      (step) => step.name === "Build native candidate"
    );
    expect(build?.with?.tags).toBe(
      "${{ inputs.candidate_repository }}:${{ inputs.candidate_tag }}-${{ inputs.arch }}"
    );
    expect(build?.with?.push).toBe(true);
    expect(steps.some((step) => step.uses?.includes("build-push-action"))).toBe(false);
  });

  test.each(candidateWorkflows)(
    "$name builds and merges in the release repository the preparation selected",
    ({ name }) => {
      const { jobs } = workflow(name);
      for (const stage of ["build", "merge"] as const) {
        expect(candidateStage(name, stage)?.with?.candidate_repository).toBe(
          "${{ needs.prepare.outputs.candidate_repository }}"
        );
      }
      expect(candidateStage(name, "build")?.with?.arch).toBe("${{ matrix.arch }}");
      expect(jobs.merge.needs).toContain("build");
      expect(jobs.prepare.outputs?.candidate_repository).toBe(
        "${{ steps.prepare.outputs.candidate_repository }}"
      );
    }
  );

  test.each(candidateWorkflows)(
    "$name: rerunning a failed architecture retains the original preparation's candidate tags",
    ({ name }) => {
      const { jobs } = workflow(name);
      for (const stage of ["build", "merge"] as const) {
        expect(candidateStage(name, stage)?.with?.candidate_tag).toBe(
          "${{ needs.prepare.outputs.candidate_tag }}"
        );
      }
      expect(jobs.prepare.outputs?.candidate_tag).toBe("${{ steps.prepare.outputs.candidate_tag }}");
      expect(composite("prepare-docker-image").outputs?.candidate_tag.value).toBe(
        "${{ steps.candidate-location.outputs.tag }}"
      );
    }
  );

  test.each(["build-and-push-ecr", "release-docker-github", "release-docker-github-experimental"])(
    "%s gates promotion on both native architectures testing the same digest",
    (name) => {
      const { jobs } = workflow(name);
      const validation = jobs.validate;
      const promotion = jobs.promote;
      expect(validation.strategy?.matrix.include).toEqual([
        { platform: "linux/amd64", runner: "ubuntu-24.04" },
        { platform: "linux/arm64", runner: "ubuntu-24.04-arm" },
      ]);
      expect(validation["runs-on"]).toBe("${{ matrix.runner }}");
      expect(promotion.needs).toContain("validate");
      for (const need of [validation.needs].flat()) expect(promotion.needs).toContain(need);
      expect(promotion.if).toBeUndefined();
      const smoke = validation.steps.find((step) => step.uses?.endsWith("/test-release-image"));
      const promote = promotion.steps.find((step) => step.uses?.endsWith("/promote-verified-image"));
      expect(smoke?.with?.image_ref).toBe(promote?.with?.image_ref);
      expect(smoke?.with?.image_ref).toContain("outputs.IMAGE_REF");
      expect(smoke?.with?.aws_role_arn).toBe(promote?.with?.aws_role_arn);
      expect(smoke?.with?.platform).toBe("${{ matrix.platform }}");
      expect(smoke?.["continue-on-error"]).not.toBe(true);
    }
  );

  test.each(["success", "source changed", "destination changed", "wrong repository", "no release tags"])(
    "binds publication to the validated digest (%s)",
    (scenario) => {
      const directory = mkdtempSync(join(tmpdir(), "image-promotion-"));
      const trace = join(directory, "copies");
      try {
        const script = composite("promote-verified-image").runs.steps.find((step) =>
          step.run?.includes("skopeo copy")
        )?.run;
        const boundaries = String.raw`
          docker() {
            for arg in "$@"; do last_arg="$arg"; done
            if [[ "$last_arg" == registry.example/app@* ]]; then
              printf '{"digest":"%s"}\n' "$SOURCE_DIGEST"
            else
              printf '{"digest":"%s"}\n' "$DESTINATION_DIGEST"
            fi
          }
          skopeo() { printf '%s\n' "$*" >> "$TRACE"; }
        `;
        const digest = `sha256:${"ab".repeat(32)}`;
        const result = spawnSync("/bin/bash", ["-c", boundaries + script], {
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            HOME: directory,
            TRACE: trace,
            IMAGE: `registry.example/app@${digest}`,
            RELEASE_TAGS:
              scenario === "no release tags"
                ? ""
                : scenario === "wrong repository"
                  ? "registry.example/app:6.1.0\nregistry.example/other:latest"
                  : "registry.example/app:6.1.0",
            SOURCE_DIGEST: scenario === "source changed" ? "sha256:wrong" : digest,
            DESTINATION_DIGEST: scenario === "destination changed" ? "sha256:wrong" : digest,
          },
        });
        expect(result.status).toBe(scenario === "success" ? 0 : 1);
        if (
          scenario === "source changed" ||
          scenario === "wrong repository" ||
          scenario === "no release tags"
        ) {
          expect(existsSync(trace)).toBe(false);
        } else {
          expect(readFileSync(trace, "utf8").trim()).toBe(
            `copy --all --preserve-digests --authfile ${directory}/.docker/config.json docker://registry.example/app@${digest} docker://registry.example/app:6.1.0`
          );
        }
        if (scenario !== "success") expect(result.stderr).toContain("resume with the verified digest");
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );

  test("keeps explicit repair cache bypass", () => {
    const build = composite("build-candidate-image").runs.steps.find(
      (step) => step.name === "Build native candidate"
    );
    // A composite action's inputs are strings.
    expect(build?.with?.["no-cache-filters"]).toBe(
      "${{ inputs.rebuild_application == 'true' && 'installer,runner' || '' }}"
    );
    expect(candidateStage("build-and-push-ecr", "build")?.with?.rebuild_application).toBe(
      "${{ inputs.rebuild_application }}"
    );
  });

  test.each([
    ["registry.example:5000/app:6.1.0\nregistry.example:5000/app:production", "registry.example:5000/app"],
    [
      "ghcr.io/formbricks/formbricks:6.1.0\nghcr.io/formbricks/formbricks:latest",
      "ghcr.io/formbricks/formbricks",
    ],
    ["ghcr.io/formbricks/formbricks-experimental:6.1.0-test", "ghcr.io/formbricks/formbricks-experimental"],
    ["", null],
    ["registry.example/app", null],
  ])("derives the candidate repository from intended release tags: %s", (tags, repository) => {
    const directory = mkdtempSync(join(tmpdir(), "candidate-repository-"));
    const output = join(directory, "output");
    try {
      const script = steps.find((step) => step.id === "candidate-location")?.run;
      expect(script).toBeTruthy();
      const result = spawnSync("/bin/bash", ["-c", script!], {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          RELEASE_TAGS: tags!,
          CANDIDATE_TAG: "blacksmith-candidate-ghcr-123-1",
          GITHUB_OUTPUT: output,
        },
      });
      expect(result.status).toBe(repository ? 0 : 1);
      if (repository)
        expect(readFileSync(output, "utf8")).toBe(
          `repository=${repository}\ntag=blacksmith-candidate-ghcr-123-1\n`
        );
      else expect(existsSync(output)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test.each(candidateWorkflows)(
    "$name builds and merges with only its own registry's write scope",
    ({ name, registry, scope }) => {
      const { jobs, permissions } = workflow(name);
      expect(permissions).toEqual({ contents: "read" });
      expect(jobs.prepare.permissions).toEqual({ contents: "read" });
      for (const stage of ["build", "merge"] as const) {
        expect(jobs[stage].permissions).toEqual({ contents: "read", [scope]: "write" });
        expect(candidateStage(name, stage)?.with?.registry_type).toBe(registry);
      }
    }
  );

  test("authenticates each stage against the selected registry with caller-scoped permissions", () => {
    for (const name of [
      "build-candidate-image",
      "merge-candidate-image",
      "test-release-image",
      "promote-verified-image",
    ]) {
      const logins = composite(name).runs.steps.filter((step) =>
        step.uses?.endsWith("/image-registry-login")
      );
      expect(logins).toHaveLength(1);
      expect(logins[0].with?.registry_type).toBe("${{ inputs.registry_type }}");
    }
    for (const name of ["release-docker-github", "release-docker-github-experimental"]) {
      const jobs = workflow(name).jobs;
      expect((jobs.build ?? jobs["build-community-testing"]).permissions).toEqual({
        contents: "read",
        packages: "write",
      });
      expect(jobs.validate.permissions).toEqual({ contents: "read", packages: "read" });
      const smoke = jobs.validate.steps.find((step) => step.uses?.endsWith("/test-release-image"));
      expect(smoke?.with?.aws_role_arn).toBeUndefined();
    }
  });
});

const buildEnv = {
  GITHUB_SHA: "revision-one",
  REGISTRY_TYPE: "ecr",
  BUILD_VERSION: "6.1.0",
  SENTRY_AUTH_TOKEN: "token-one",
  POSTHOG_KEY: "public-ingestion-key",
  GITHUB_RUN_ID: "1",
  GITHUB_RUN_ATTEMPT: "1",
};

describe("cacheable deployment identity", () => {
  test("reruns and credential rotations reuse the same build profile", () => {
    expect(
      buildIdentity({
        ...buildEnv,
        GITHUB_RUN_ID: "2",
        GITHUB_RUN_ATTEMPT: "3",
        SENTRY_AUTH_TOKEN: "token-two",
      })
    ).toBe(buildIdentity(buildEnv));
  });
  test.each([
    { GITHUB_SHA: "revision-two" },
    { REGISTRY_TYPE: "ghcr" },
    { BUILD_VERSION: "6.1.1" },
    { SENTRY_AUTH_TOKEN: "" },
    { POSTHOG_KEY: "different-key" },
  ])("changed build inputs invalidate the cache (%j)", (change) => {
    expect(buildIdentity({ ...buildEnv, ...change })).not.toBe(buildIdentity(buildEnv));
  });
  test("explicit repairs get a distinct identity on each attempt", () => {
    const repair = { ...buildEnv, REBUILD_APPLICATION: "true" };
    expect(buildIdentity(repair)).not.toBe(buildIdentity(buildEnv));
    expect(buildIdentity({ ...repair, GITHUB_RUN_ATTEMPT: "2" })).not.toBe(buildIdentity(repair));
  });
});
