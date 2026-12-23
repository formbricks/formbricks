import { assert, describe, expect, test } from "vitest";
import { ZWorkflowConditionValue } from "@formbricks/workflows";
import { WorkflowNotExecutableError } from "@formbricks/workflows/server";
import {
  BoundedInvalidParams,
  V3_INVALID_PARAMS_MAX,
  V3_INVALID_PARAM_NAME_MAX_CHARS,
  V3_INVALID_PARAM_REASON_MAX_CHARS,
  capInvalidParams,
  clipInvalidParam,
  referenceDetailOf,
} from "./invalid-params";

describe("capInvalidParams", () => {
  const params = (count: number) =>
    Array.from({ length: count }, (_unused, index) => ({ name: `f.${index}`, reason: "bad" }));

  test("workflow enable reports expanded issues within the same v3 limit", () => {
    const parsed = ZWorkflowConditionValue.safeParse({
      choiceIds: Array.from({ length: V3_INVALID_PARAMS_MAX + 1 }, () => 42),
    });
    assert.isFalse(parsed.success);

    const error = WorkflowNotExecutableError.fromZodError(parsed.error);
    expect(error.status).toBe(422);
    expect(error.invalidParams).toHaveLength(V3_INVALID_PARAMS_MAX);
    expect(error.invalidParams?.at(-1)?.reason).toContain("2 further problems");
  });

  test("returns a list within the limit untouched", () => {
    const list = params(V3_INVALID_PARAMS_MAX);
    expect(capInvalidParams(list, "survey", "survey")).toBe(list);
  });

  test("cuts a longer list to 50 entries, the last one counting the rest", () => {
    const capped = capInvalidParams(params(70), "survey", "survey");

    expect(capped).toHaveLength(V3_INVALID_PARAMS_MAX);
    expect(capped[V3_INVALID_PARAMS_MAX - 2]).toEqual({ name: "f.48", reason: "bad" });
    expect(capped.at(-1)).toEqual({
      name: "survey",
      reason: "21 further problems with this survey were not reported; fix the ones above and retry",
    });
  });
});

describe("BoundedInvalidParams", () => {
  test("keeps the first entries, counts the rest without building them, and says how many", () => {
    const params = new BoundedInvalidParams();
    let built = 0;

    for (let index = 0; index < V3_INVALID_PARAMS_MAX + 10; index += 1) {
      params.push(() => {
        built += 1;
        return { name: `field.${index}`, reason: "bad" };
      });
    }

    const report = params.report("body", "request");

    expect(built).toBe(V3_INVALID_PARAMS_MAX);
    // The limit is the whole reply: 49 details and the summary make 50, never 51.
    expect(report).toHaveLength(V3_INVALID_PARAMS_MAX);
    expect(report[0]).toEqual({ name: "field.0", reason: "bad" });
    expect(report.at(-1)).toEqual({
      name: "body",
      reason: "11 further problems with this request were not reported; fix the ones above and retry",
    });
  });

  test("reports all 50 when exactly 50 were pushed", () => {
    const params = new BoundedInvalidParams();
    for (let index = 0; index < V3_INVALID_PARAMS_MAX; index += 1) {
      params.push(() => ({ name: `field.${index}`, reason: "bad" }));
    }

    const report = params.report("body", "request");

    expect(report).toHaveLength(V3_INVALID_PARAMS_MAX);
    expect(report.at(-1)).toEqual({ name: "field.49", reason: "bad" });
  });

  test("reports exactly what was pushed while under the cap", () => {
    const params = new BoundedInvalidParams();
    expect(params.empty).toBe(true);

    params.push(() => ({ name: "a", reason: "bad" }));

    expect(params.empty).toBe(false);
    expect(params.report("order", "order")).toEqual([{ name: "a", reason: "bad" }]);
  });
});

// ENG-4100: a name or reason can carry caller text, such as an unknown key, and used to come back in
// full twice per param.
describe("clipInvalidParam", () => {
  test("clips a name and reason past their limits", () => {
    const key = "k".repeat(1_500_000);

    const clipped = clipInvalidParam({ name: `blocks.0.${key}`, reason: `Unsupported field '${key}'` });

    expect(clipped.name).toHaveLength(V3_INVALID_PARAM_NAME_MAX_CHARS + 1);
    expect(clipped.reason).toHaveLength(V3_INVALID_PARAM_REASON_MAX_CHARS + 1);
    expect(clipped.name.endsWith("…")).toBe(true);
  });

  test("clips an identifier and a missing id past their limits too", () => {
    const key = "k".repeat(200_000);

    const clipped = clipInvalidParam({
      name: "blocks.0.elements.0.optionsCopiedFrom",
      reason: `Copied options: copies from "${key}", which does not exist`,
      code: "dangling_reference",
      identifier: key,
      missingId: key,
    });

    expect(clipped.reason).toHaveLength(V3_INVALID_PARAM_REASON_MAX_CHARS + 1);
    expect(clipped.identifier).toHaveLength(V3_INVALID_PARAM_NAME_MAX_CHARS + 1);
    expect(clipped.missingId).toHaveLength(V3_INVALID_PARAM_NAME_MAX_CHARS + 1);
  });

  test("returns a param within the limits as it is", () => {
    const param = { name: "blocks.0.id", reason: "bad", code: "unsupported_field" as const };

    expect(clipInvalidParam(param)).toBe(param);
  });

  test("applies to every param a bounded list keeps, and to a capped list", () => {
    const long = { name: "n".repeat(5000), reason: "r".repeat(5000) };
    const bounded = new BoundedInvalidParams();
    bounded.push(() => long);

    for (const param of [
      ...bounded.report("body", "request"),
      ...capInvalidParams([long], "body", "request"),
    ]) {
      expect(param.name.length).toBeLessThanOrEqual(V3_INVALID_PARAM_NAME_MAX_CHARS + 1);
      expect(param.reason.length).toBeLessThanOrEqual(V3_INVALID_PARAM_REASON_MAX_CHARS + 1);
    }
  });
});

describe("referenceDetailOf", () => {
  test("reads the reference a refusal names", () => {
    expect(
      referenceDetailOf({
        code: "dangling_reference",
        identifier: "q1",
        referenceType: "element",
        missingId: "q9",
      })
    ).toEqual({ identifier: "q1", referenceType: "element", missingId: "q9" });
  });

  test("leaves out what a custom issue does not carry, or carries as anything but a string", () => {
    expect(referenceDetailOf({})).toEqual({});
    expect(referenceDetailOf({ identifier: 1, referenceType: { a: 1 }, missingId: null })).toEqual({});
  });
});
