#!/usr/bin/env node
import yaml from "js-yaml";
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Defined here, not imported: lint.yml runs this file alone from a `git archive` of the base ref.
/** Code-unit order, the same as the default `sort()` and independent of the machine's locale data. */
const compareCodeUnits = (a, b) => {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};

const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// Whether the job runs on a literal ubuntu-* runner label.
const runsOnUbuntu = (job) => {
  const labels = isMap(job["runs-on"]) ? job["runs-on"].labels : job["runs-on"];
  const runners = Array.isArray(labels) ? labels : [labels];
  return runners.some((runner) => typeof runner === "string" && /^ubuntu-/.test(runner));
};

// Whether the job's first step runs step-security/harden-runner unconditionally and fails on error.
const hardensRunnerFirst = (job) => {
  const first = job.steps?.[0];
  return (
    typeof first?.uses === "string" &&
    first.uses.startsWith("step-security/harden-runner@") &&
    (first.if === undefined || first.if === true) &&
    (first["continue-on-error"] === undefined || first["continue-on-error"] === false)
  );
};

// The workflow-level map must be explicit and read-only: every job inherits it, so a write scope
// there also reaches jobs added later.
const workflowPermissionErrors = (permissions) => {
  if (permissions === undefined) return [];
  if (!isMap(permissions)) {
    return ["Workflow permissions must be an explicit map; enumerate required scopes."];
  }
  return Object.entries(permissions)
    .filter(([, access]) => access === "write")
    .map(
      ([scope]) =>
        `Workflow permissions grant ${scope}: write to every job; grant write scopes on the jobs that use them.`
    );
};

// Dynamic runners and least-privilege choices still need review. This check covers the
// mechanical rules: explicit permission maps, write scopes only on jobs, and hardening first on
// literal ubuntu-* jobs.
// A workflow that is only called declares its map too: one left to inherit its caller's token has
// no ceiling of its own, and OpenSSF Scorecard scores the whole repository 0 for it.
export function checkWorkflow(source) {
  const workflow = yaml.load(source);
  if (!isMap(workflow) || !isMap(workflow.jobs)) {
    return ["Expected a workflow with a jobs map."];
  }

  const errors = [];
  errors.push(...workflowPermissionErrors(workflow.permissions));
  for (const [name, job] of Object.entries(workflow.jobs)) {
    if (!isMap(job)) {
      errors.push(`${name}: expected a job map.`);
      continue;
    }
    if (!isMap(job.permissions ?? workflow.permissions)) {
      errors.push(`${name}: declare an explicit permissions map on the job or workflow.`);
    }
    if (!runsOnUbuntu(job)) continue;
    if (!hardensRunnerFirst(job)) {
      errors.push(
        `${name}: the first step must run step-security/harden-runner unconditionally and fail on error.`
      );
    }
  }
  return errors;
}

const ACCESS = new Map([
  ["none", 0],
  ["read", 1],
  ["write", 2],
]);
const accessLevel = (access) => ACCESS.get(access) ?? 0;
// A scope the map leaves out is not granted.
const grantedAccess = (granted, scope) => (Object.hasOwn(granted, scope) ? granted[scope] : "none");
const LOCAL_WORKFLOW = /^\.\/\.github\/workflows\/([^/@]+)$/;

// The jobs of `workflow` that call a workflow in this repository, as [job name, job, called file].
const localCalls = (workflow) =>
  isMap(workflow) && isMap(workflow.jobs)
    ? Object.entries(workflow.jobs).flatMap(([name, job]) => {
        const called = isMap(job) && typeof job.uses === "string" && LOCAL_WORKFLOW.exec(job.uses)?.[1];
        return called ? [[name, job, called]] : [];
      })
    : [];

// The scopes the jobs of the called workflow ask for beyond what the calling job grants.
const missingGrants = (granted, target) =>
  Object.entries(target.jobs).flatMap(([calledName, calledJob]) => {
    const requested = isMap(calledJob) ? (calledJob.permissions ?? target.permissions) : null;
    if (!isMap(requested)) return [];
    return Object.entries(requested)
      .filter(([scope, access]) => accessLevel(access) > accessLevel(grantedAccess(granted, scope)))
      .map(
        ([scope, access]) =>
          `grants ${scope}: ${grantedAccess(granted, scope)}, but job ${calledName} asks for ${scope}: ${access}`
      );
  });

// A called workflow's job gets at most what the calling job grants, and GitHub refuses to start a
// run in which one asks for more. That shows only when the caller runs, at a release for most of
// them, so compare every local call here. `sources` maps a workflow's file name to its text.
export function checkCallerGrants(sources) {
  const workflows = new Map(Object.entries(sources).map(([file, source]) => [file, yaml.load(source)]));
  const errors = [];
  for (const [file, workflow] of workflows) {
    for (const [name, job, called] of localCalls(workflow)) {
      const target = workflows.get(called);
      const granted = job.permissions ?? workflow.permissions;
      if (!isMap(target) || !isMap(target.jobs)) {
        errors.push(`${file}: ${name}: calls ${called}, which is not a workflow in this repository.`);
      } else if (isMap(granted)) {
        // checkWorkflow reports a missing or shorthand map; only maps can be compared.
        errors.push(...missingGrants(granted, target).map((gap) => `${file}: ${name}: ${called}: ${gap}.`));
      }
    }
  }
  return errors;
}

// Node canonicalizes the entry module's path; argv can retain a symlink such as macOS /var.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]))).href) {
  const directory = fileURLToPath(new URL("../.github/workflows/", import.meta.url));
  const errors = [];
  const sources = {};
  for (const file of readdirSync(directory)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort(compareCodeUnits)) {
    try {
      const source = readFileSync(resolve(directory, file), "utf8");
      errors.push(...checkWorkflow(source).map((error) => `${file}: ${error}`));
      // Only a workflow that parsed joins the cross-file comparison.
      sources[file] = source;
    } catch (error) {
      errors.push(`${file}: ${error.message}`);
    }
  }
  errors.push(...checkCallerGrants(sources));
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("Workflow permission maps, caller grants and ubuntu-* runner hardening checks passed.");
  }
}
