import yaml from "js-yaml";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

/**
 * ENG-2620. The contract job's `response_headers_conformance` check is what turns the required headers
 * in the v3 spec (guarded by packages/api-v3-schemas/src/response-headers.contract.test.ts) into a
 * failing PR when a route stops sending one.
 */
test("the v3 contract job runs the response header check", () => {
  const workflow = yaml.load(
    readFileSync(new URL("../.github/workflows/api-v3-contract-tests.yml", import.meta.url), "utf8")
  ) as { jobs: Record<string, { steps: { name?: string; run?: string }[] }> };
  const step = workflow.jobs["contract-tests"].steps.find(
    (candidate) => candidate.name === "Run v3 contract tests"
  );
  const checks = /--checks\s+(\S+)/.exec(step?.run ?? "")?.[1].split(",");

  expect(checks).toEqual(
    expect.arrayContaining([
      "not_a_server_error",
      "status_code_conformance",
      "content_type_conformance",
      "response_schema_conformance",
      "response_headers_conformance",
    ])
  );
});
