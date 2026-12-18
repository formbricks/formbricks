import { describe, expect, test } from "vitest";
import { checkCallerGrants, checkWorkflow } from "./check-workflows.mjs";

const hardenedJob = `
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: step-security/harden-runner@pinned-sha
      - run: pnpm lint
`;

describe("workflow conventions", () => {
  test("accepts explicit workflow or job permissions and a hardened runner", () => {
    expect(checkWorkflow(hardenedJob)).toEqual([]);
    expect(checkWorkflow(hardenedJob.replace("    runs-on:", "    permissions: {}\n    runs-on:"))).toEqual(
      []
    );
  });

  test("rejects missing permissions and broad permission shorthand", () => {
    expect(checkWorkflow(hardenedJob.replace("permissions:\n  contents: read\n", ""))).toEqual([
      expect.stringContaining("declare an explicit permissions map"),
    ]);
    expect(
      checkWorkflow(hardenedJob.replace("permissions:\n  contents: read", "permissions: write-all"))
    ).toContain("Workflow permissions must be an explicit map; enumerate required scopes.");
  });

  test.each([
    "workflow_call",
    "[workflow_call]",
    "\n  workflow_call:",
    "[workflow_call, push]",
    "\n  workflow_call:\n  workflow_dispatch:",
  ])("requires explicit permissions in a reusable workflow, however it is triggered: %s", (trigger) => {
    const workflow = `on: ${trigger}\n${hardenedJob.replace("permissions:\n  contents: read\n", "")}`;
    expect(checkWorkflow(workflow)).toEqual([expect.stringContaining("declare an explicit permissions map")]);
    expect(checkWorkflow(`on: ${trigger}\n${hardenedJob}`)).toEqual([]);
  });

  test.each(["permissions: write-all\n", "jobs:\n  check:\n    permissions: write-all\n"])(
    "rejects explicit broad permissions in reusable workflows: %s",
    (permissions) => {
      const workflow = hardenedJob.replace("permissions:\n  contents: read\n", "");
      const source = permissions.startsWith("jobs:")
        ? workflow.replace("jobs:\n  check:\n", permissions)
        : permissions + workflow;
      expect(checkWorkflow(`on: workflow_call\n${source}`)).toContainEqual(
        expect.stringContaining("explicit permissions map")
      );
    }
  );

  test.each(["pull-requests", "id-token"])(
    "rejects a write scope granted to every job at workflow level: %s",
    (scope) => {
      const workflow = hardenedJob.replace("  contents: read\n", `  contents: read\n  ${scope}: write\n`);
      expect(checkWorkflow(workflow)).toEqual([
        `Workflow permissions grant ${scope}: write to every job; grant write scopes on the jobs that use them.`,
      ]);
    }
  );

  test("accepts a write scope granted on the job that uses it", () => {
    const workflow = hardenedJob
      .replace("permissions:\n  contents: read\n", "permissions: {}\n")
      .replace("    runs-on:", "    permissions:\n      pull-requests: write\n    runs-on:");
    expect(checkWorkflow(workflow)).toEqual([]);
  });

  test("rejects hardening after code execution", () => {
    const workflow = hardenedJob.replace(
      "      - uses: step-security/harden-runner@pinned-sha",
      "      - uses: actions/checkout@pinned-sha\n      - uses: step-security/harden-runner@pinned-sha"
    );
    expect(checkWorkflow(workflow)).toEqual([expect.stringContaining("first step")]);
  });

  test.each(["ubuntu-24.04", "ubuntu-24.04-arm"])("requires hardening on pinned runners: %s", (runner) => {
    const workflow = hardenedJob.replace("ubuntu-latest", runner);
    expect(checkWorkflow(workflow)).toEqual([]);
    expect(
      checkWorkflow(workflow.replace("      - uses: step-security/harden-runner@pinned-sha\n", ""))
    ).toEqual([expect.stringContaining("first step")]);
  });

  test.each(["if: false", "continue-on-error: true"])("rejects bypassed hardening: %s", (bypass) => {
    const workflow = hardenedJob.replace(
      "      - run: pnpm lint",
      `        ${bypass}\n      - run: pnpm lint`
    );
    expect(checkWorkflow(workflow)).toEqual([expect.stringContaining("unconditionally and fail on error")]);
  });

  test("checks runner label arrays", () => {
    expect(
      checkWorkflow(
        hardenedJob
          .replace("runs-on: ubuntu-latest", "runs-on: [ubuntu-latest]")
          .replace("      - uses: step-security/harden-runner@pinned-sha\n", "")
      )
    ).toEqual([expect.stringContaining("first step")]);
  });

  test.each(["ubuntu-latest", "[ubuntu-latest]"])("checks labels in runner group mappings: %s", (labels) => {
    const workflow = hardenedJob
      .replace("runs-on: ubuntu-latest", `runs-on:\n      group: hosted-runners\n      labels: ${labels}`)
      .replace("      - uses: step-security/harden-runner@pinned-sha\n", "");
    expect(checkWorkflow(workflow)).toEqual([expect.stringContaining("first step")]);
  });

  test("allows reusable jobs and other runners without imposing ubuntu hardening", () => {
    expect(
      checkWorkflow("permissions: {}\njobs:\n  test:\n    uses: ./.github/workflows/test.yml\n")
    ).toEqual([]);
    expect(
      checkWorkflow(
        hardenedJob
          .replace("ubuntu-latest", "macos-latest")
          .replace("      - uses: step-security/harden-runner@pinned-sha\n", "")
      )
    ).toEqual([]);
  });

  test("rejects documents without jobs", () => {
    expect(checkWorkflow("name: Broken")).toEqual(["Expected a workflow with a jobs map."]);
  });
});

describe("caller grants", () => {
  const caller = (permissions: string) => `
permissions:
  contents: read
jobs:
  build:
    uses: ./.github/workflows/called.yml
${permissions}`;
  const called = `
on: workflow_call
permissions:
  contents: read
jobs:
  prepare:
    runs-on: ubuntu-latest
  push:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
`;

  test("accepts a caller that grants every scope the called jobs ask for", () => {
    const granted = "    permissions:\n      contents: read\n      packages: write\n      id-token: write\n";
    expect(checkCallerGrants({ "caller.yml": caller(granted), "called.yml": called })).toEqual([]);
  });

  test.each([
    ["a missing scope", "    permissions:\n      contents: read\n", "packages: none"],
    [
      "a scope granted read-only",
      "    permissions:\n      contents: read\n      packages: read\n",
      "packages: read",
    ],
    ["the workflow's own map, when the calling job has none", "", "packages: none"],
  ])("rejects %s", (_, permissions, granted) => {
    expect(checkCallerGrants({ "caller.yml": caller(permissions), "called.yml": called })).toEqual([
      `caller.yml: build: called.yml: grants ${granted}, but job push asks for packages: write.`,
    ]);
  });

  test("compares a called job without a map against the called workflow's map", () => {
    expect(
      checkCallerGrants({ "caller.yml": caller("    permissions: {}\n"), "called.yml": called })
    ).toContainEqual(
      "caller.yml: build: called.yml: grants contents: none, but job prepare asks for contents: read."
    );
  });

  test("rejects a call to a workflow that does not exist, and ignores remote ones", () => {
    expect(checkCallerGrants({ "caller.yml": caller("") })).toEqual([
      "caller.yml: build: calls called.yml, which is not a workflow in this repository.",
    ]);
    expect(
      checkCallerGrants({
        "caller.yml": caller("").replace(
          "./.github/workflows/called.yml",
          "org/repo/.github/workflows/called.yml@sha"
        ),
      })
    ).toEqual([]);
  });
});
