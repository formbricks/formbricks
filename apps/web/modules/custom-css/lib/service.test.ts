import { processedOk, stored, syntaxError } from "./__mocks__/service-setup";
import { describe, expect, test, vi } from "vitest";
import { InvalidInputError, OperationNotAllowedError, TooManyRequestsError } from "@formbricks/types/errors";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { processCustomCss } from "@/modules/custom-css/processor";
import { getCustomCssPlanAllowed } from "./access";
import {
  CustomCssInvalidError,
  CustomCssPlanRequiredError,
  classifyCustomCssChange,
  previewCustomCss,
  readCustomCssPayloadSource,
  resolveCustomCssWrite,
  resolveCustomCssWriteOrThrow,
} from "./service";

describe("classifyCustomCssChange", () => {
  test("treats whitespace-only and null fields alike, comparing normalized source only", () => {
    expect(classifyCustomCssChange(null, { light: "  ", dark: null })).toBe("unchanged");
    expect(classifyCustomCssChange(stored("a{}", null), { light: "a{}", dark: "\n" })).toBe("unchanged");
  });

  test("clearing a field without adding anything is a removal", () => {
    expect(classifyCustomCssChange(stored("a{}", "b{}"), { light: null, dark: "b{}" })).toBe("removal");
    expect(classifyCustomCssChange(stored("a{}", "b{}"), null)).toBe("removal");
  });

  test("adding or editing either field is an edit", () => {
    expect(classifyCustomCssChange(null, { light: "a{}", dark: null })).toBe("edit");
    expect(classifyCustomCssChange(stored("a{}", null), { light: "a{ }", dark: null })).toBe("edit");
    expect(classifyCustomCssChange(stored("a{}", "b{}"), { light: null, dark: "c{}" })).toBe("edit");
  });
});

describe("resolveCustomCssWrite", () => {
  test("unchanged source needs no plan and no processing, even on a downgraded organization", async () => {
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);
    const existing = stored("a{}", null);

    const outcome = await resolveCustomCssWrite({
      scope: "survey",
      organizationId: "org_1",
      existing,
      input: { light: "a{}", dark: null },
    });

    expect(outcome).toEqual({ ok: true, stored: existing, warnings: [], changed: false });
    expect(getCustomCssPlanAllowed).not.toHaveBeenCalled();
    expect(processCustomCss).not.toHaveBeenCalled();
  });

  test("does not even resolve the organization when nothing changed", async () => {
    const organizationId = vi.fn().mockResolvedValue("org_1");

    await resolveCustomCssWrite({ scope: "survey", organizationId, existing: null, input: null });

    expect(organizationId).not.toHaveBeenCalled();
  });

  test("removal is allowed without the plan and keeps the remaining field's output and version", async () => {
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

    const clearLight = await resolveCustomCssWrite({
      scope: "survey",
      organizationId: "org_1",
      existing: stored("a{}", "b{}", 3),
      input: { light: null, dark: "b{}" },
    });
    expect(clearLight).toEqual({
      ok: true,
      stored: { light: null, dark: stored("a{}", "b{}", 3).dark, processorVersion: 3 },
      warnings: [],
      changed: true,
    });

    const clearAll = await resolveCustomCssWrite({
      scope: "survey",
      organizationId: "org_1",
      existing: stored("a{}", "b{}"),
      input: null,
    });
    expect(clearAll).toEqual({ ok: true, stored: null, warnings: [], changed: true });

    expect(getCustomCssPlanAllowed).not.toHaveBeenCalled();
    expect(processCustomCss).not.toHaveBeenCalled();
  });

  test("an addition without the plan is refused before any processing", async () => {
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

    const outcome = await resolveCustomCssWrite({
      scope: "workspace",
      organizationId: "org_1",
      existing: null,
      input: { light: "a{}", dark: null },
    });

    expect(outcome).toEqual({ ok: false, code: "plan_required" });
    expect(getCustomCssPlanAllowed).toHaveBeenCalledWith("org_1");
    expect(processCustomCss).not.toHaveBeenCalled();
  });

  test("a downgraded organization cannot edit, even while clearing the other field", async () => {
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

    const outcome = await resolveCustomCssWrite({
      scope: "survey",
      organizationId: "org_1",
      existing: stored("a{}", "b{}"),
      input: { light: "a{color:red}", dark: null },
    });

    expect(outcome).toEqual({ ok: false, code: "plan_required" });
  });

  test("an edit stores the processor's output and version with the typed source", async () => {
    const outcome = await resolveCustomCssWrite({
      scope: "survey",
      organizationId: () => Promise.resolve("org_lazy"),
      existing: stored("a{}", null, 1),
      input: { light: "  a{color:red}  ", dark: "" },
    });

    expect(getCustomCssPlanAllowed).toHaveBeenCalledWith("org_lazy");
    expect(processCustomCss).toHaveBeenCalledWith({
      scope: "survey",
      input: { light: "  a{color:red}  ", dark: null },
    });
    expect(outcome).toEqual({
      ok: true,
      stored: {
        light: { source: "  a{color:red}  ", compiled: "COMPILED(  a{color:red}  )" },
        dark: null,
        processorVersion: 7,
      },
      warnings: processedOk({ light: "", dark: null }).warnings,
      changed: true,
    });
  });

  test("invalid CSS returns the processor's errors and nothing to store", async () => {
    vi.mocked(processCustomCss).mockReturnValue({ ok: false, errors: [syntaxError] });

    const outcome = await resolveCustomCssWrite({
      scope: "survey",
      organizationId: "org_1",
      existing: stored("a{}", null),
      input: { light: "a{", dark: null },
    });

    expect(outcome).toEqual({ ok: false, code: "invalid_css", errors: [syntaxError] });
  });

  test("a processor that throws is a processing failure, not a 500", async () => {
    vi.mocked(processCustomCss).mockImplementation(() => {
      throw new Error("boom");
    });

    const outcome = await resolveCustomCssWrite({
      scope: "survey",
      organizationId: "org_1",
      existing: null,
      input: { light: "a{}", dark: null },
    });

    expect(outcome).toMatchObject({
      ok: false,
      code: "invalid_css",
      errors: [{ code: "processing_failed" }],
    });
  });
});

describe("resolveCustomCssWrite custom CSS budget", () => {
  const edit = { scope: "survey" as const, organizationId: "org_1", existing: null, principal: "user_1" };

  test("an edit spends one unit of the principal's budget, before the processor runs", async () => {
    await resolveCustomCssWrite({ ...edit, input: { light: "a{}", dark: null } });

    expect(applyRateLimit).toHaveBeenCalledTimes(1);
    expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3CustomCss, "user_1");
    expect(vi.mocked(applyRateLimit).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(processCustomCss).mock.invocationCallOrder[0]
    );
  });

  test("a spent budget refuses the write without processing", async () => {
    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Slow down", 30));

    await expect(
      resolveCustomCssWriteOrThrow({ ...edit, input: { light: "a{}", dark: null } })
    ).rejects.toBeInstanceOf(TooManyRequestsError);
    expect(processCustomCss).not.toHaveBeenCalled();
  });

  test("unchanged source, removals and plan refusals process nothing, so they spend nothing", async () => {
    const existing = stored("a{}", "b{}");

    await resolveCustomCssWrite({ ...edit, existing, input: { light: "a{}", dark: "b{}" } });
    await resolveCustomCssWrite({ ...edit, existing, input: { light: null, dark: "b{}" } });
    await resolveCustomCssWrite({ ...edit, existing, input: null });
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValueOnce(false);
    await resolveCustomCssWrite({ ...edit, input: { light: "a{}", dark: null } });

    expect(applyRateLimit).not.toHaveBeenCalled();
  });

  test("a caller without a principal is not charged here: the workspace save charges per request", async () => {
    await resolveCustomCssWrite({ ...edit, principal: undefined, input: { light: "a{}", dark: null } });

    expect(processCustomCss).toHaveBeenCalled();
    expect(applyRateLimit).not.toHaveBeenCalled();
  });
});

describe("resolveCustomCssWriteOrThrow", () => {
  test("throws typed errors that internal callers surface as 403 / 400", async () => {
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValueOnce(false);
    const args = {
      scope: "survey" as const,
      organizationId: "org_1",
      existing: null,
      input: { light: "a{}", dark: null },
    };

    const planError = await resolveCustomCssWriteOrThrow(args).catch((error: unknown) => error);
    expect(planError).toBeInstanceOf(CustomCssPlanRequiredError);
    expect(planError).toBeInstanceOf(OperationNotAllowedError);
    expect(planError).toMatchObject({
      message: expect.stringContaining("Adding or editing custom CSS requires Formbricks Pro."),
    });

    vi.mocked(processCustomCss).mockReturnValueOnce({ ok: false, errors: [syntaxError] });
    const cssError = await resolveCustomCssWriteOrThrow(args).catch((error: unknown) => error);
    expect(cssError).toBeInstanceOf(CustomCssInvalidError);
    expect(cssError).toBeInstanceOf(InvalidInputError);
    expect((cssError as CustomCssInvalidError).errors).toEqual([syntaxError]);
    expect((cssError as Error).message).toContain("light CSS, line 2:4");
  });
});

describe("readCustomCssPayloadSource", () => {
  test("an absent key means unchanged and null means clear", () => {
    expect(readCustomCssPayloadSource(undefined)).toBeUndefined();
    expect(readCustomCssPayloadSource(null)).toBeNull();
  });

  test("reads only source and ignores caller-supplied compiled output and version", () => {
    expect(
      readCustomCssPayloadSource({
        light: { source: "a{}", compiled: "#fbjs{position:fixed}" },
        dark: null,
        processorVersion: 999,
      })
    ).toEqual({ light: "a{}", dark: null });
  });

  test("refuses a malformed or oversized value", () => {
    expect(() => readCustomCssPayloadSource({ light: "a{}", dark: null })).toThrow(InvalidInputError);
    expect(() => readCustomCssPayloadSource({ light: { source: "a".repeat(100_001) }, dark: null })).toThrow(
      InvalidInputError
    );
  });
});

describe("previewCustomCss", () => {
  test("processes without a plan check, and empty input compiles to nothing", () => {
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

    expect(previewCustomCss("workspace", { light: " ", dark: null })).toEqual({
      ok: true,
      compiled: { light: null, dark: null },
      warnings: [],
    });
    expect(previewCustomCss("workspace", { light: "a{}", dark: null })).toMatchObject({
      ok: true,
      compiled: { light: "COMPILED(a{})", dark: null },
    });
    expect(getCustomCssPlanAllowed).not.toHaveBeenCalled();
  });
});
