import { load } from "js-yaml";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// The candidate build and merge steps are composite actions shared by the cloud (ECR) and community
// (GHCR) workflows. An input a workflow misspells, or one the action reads without declaring, is an
// empty string at run time rather than an error, so the wiring is pinned here.
type Step = { id?: string; uses?: string; run?: string; with?: Record<string, string> };
type Action = {
  inputs: Record<string, { required?: boolean }>;
  outputs?: Record<string, { value: string }>;
  runs: { steps: Step[] };
};
type Workflow = { jobs: Record<string, { outputs?: Record<string, string>; steps: Step[] }> };

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../.github/${path}`, import.meta.url)), "utf8");
const action = (stage: string) => load(read(`actions/${stage}-candidate-image/action.yml`)) as Action;
const stageStep = (workflow: string, stage: string) => {
  const { jobs } = load(read(`workflows/${workflow}.yml`)) as Workflow;
  return jobs[stage].steps.find((step) => step.uses === `./.github/actions/${stage}-candidate-image`);
};
const mergeOutputs = (workflow: string) =>
  (load(read(`workflows/${workflow}.yml`)) as Workflow).jobs.merge.outputs;

const stages = ["build", "merge"];
const calls = ["build-and-push-ecr", "build-docker-candidate"].flatMap((workflow) =>
  stages.map((stage) => ({ workflow, stage }))
);
// Build secret id (also the action's input name) and the repository secret each workflow passes.
const buildSecrets = {
  database_url: "DUMMY_DATABASE_URL",
  encryption_key: "DUMMY_ENCRYPTION_KEY",
  redis_url: "DUMMY_REDIS_URL",
  hub_api_url: "DUMMY_HUB_API_URL",
  hub_api_key: "DUMMY_HUB_API_KEY",
  cubejs_api_url: "DUMMY_CUBEJS_API_URL",
  cubejs_api_secret: "DUMMY_CUBEJS_API_SECRET",
  sentry_auth_token: "SENTRY_AUTH_TOKEN",
  posthog_key: "POSTHOG_KEY",
};
const passedSecrets = (omit: string[] = []) =>
  Object.fromEntries(
    Object.entries(buildSecrets)
      .filter(([input]) => !omit.includes(input))
      .map(([input, secret]) => [input, `\${{ secrets.${secret} }}`])
  );

describe("candidate composite actions", () => {
  test.each(stages)("%s-candidate-image reads exactly the inputs it declares", (stage) => {
    const source = read(`actions/${stage}-candidate-image/action.yml`);
    const readInputs = new Set([...source.matchAll(/\binputs\.([A-Za-z_]+)/g)].map((match) => match[1]));
    expect([...readInputs].sort()).toEqual(Object.keys(action(stage).inputs).sort());
  });

  test.each(calls)("$workflow passes $stage only declared inputs, and every required one", (call) => {
    const { inputs } = action(call.stage);
    const passed = Object.keys(stageStep(call.workflow, call.stage)?.with ?? {});
    expect(passed).not.toHaveLength(0);
    for (const name of passed) expect(Object.keys(inputs)).toContain(name);
    for (const [name, input] of Object.entries(inputs)) if (input.required) expect(passed).toContain(name);
  });

  test("hands every build secret to the image build, and the PostHog key to cloud builds only", () => {
    const build = action("build").runs.steps.find((step) => step.id === "build");
    expect(build?.with?.secrets.trim().split("\n")).toEqual(
      Object.keys(buildSecrets).map((id) => `${id}=\${{ inputs.${id} }}`)
    );
    expect(stageStep("build-and-push-ecr", "build")?.with).toMatchObject(passedSecrets());
    const community = stageStep("build-docker-candidate", "build")?.with;
    expect(community).toMatchObject(passedSecrets(["posthog_key"]));
    expect(community).not.toHaveProperty("posthog_key");
  });

  test("builds the prepared identity for the workflow's own registry", () => {
    const build = action("build").runs.steps.find((step) => step.id === "build");
    expect(build?.with?.["build-args"].trim().split("\n")).toEqual([
      "FORMBRICKS_DEPLOYMENT_ID=${{ inputs.build_identity }}",
      "FORMBRICKS_BUILD_VARIANT=${{ inputs.registry_type }}",
    ]);
    for (const workflow of ["build-and-push-ecr", "build-docker-candidate"]) {
      expect(stageStep(workflow, "build")?.with?.build_identity).toBe(
        "${{ needs.prepare.outputs.identity }}"
      );
    }
  });

  test("authenticates before pushing", () => {
    for (const stage of stages) {
      const { steps } = action(stage).runs;
      const login = steps.findIndex((step) => step.uses === "./.github/actions/image-registry-login");
      const push = steps.findIndex((step) => step.id === stage);
      expect(login).toBeGreaterThanOrEqual(0);
      expect(push).toBeGreaterThan(login);
    }
  });

  test("reports the merged candidate's digest to validation and promotion", () => {
    const merge = action("merge");
    const assemble = merge.runs.steps.find((step) => step.id === "merge");
    for (const output of ["image", "digest"]) {
      expect(merge.outputs?.[output].value).toBe(`\${{ steps.merge.outputs.${output} }}`);
      expect(assemble?.run).toContain(`echo "${output}=`);
    }
    for (const workflow of ["build-and-push-ecr", "build-docker-candidate"]) {
      expect(stageStep(workflow, "merge")?.id).toBe("merge");
    }
    expect(mergeOutputs("build-and-push-ecr")).toEqual({ IMAGE_REF: "${{ steps.merge.outputs.image }}" });
    expect(mergeOutputs("build-docker-candidate")).toEqual({
      image: "${{ steps.merge.outputs.image }}",
      digest: "${{ steps.merge.outputs.digest }}",
    });
  });
});
