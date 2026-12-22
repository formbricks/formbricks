import { beforeEach, describe, expect, test, vi } from "vitest";
import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import type { TCustomCssInput, TCustomCssStored } from "@formbricks/types/custom-css";
import {
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  TooManyRequestsError,
} from "@formbricks/types/errors";
import { cache } from "@/lib/cache";
import { invalidateBrandKitCaches } from "@/modules/brand-kits/lib/kit-cache";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { processCustomCss } from "@/modules/custom-css/processor";
import { getCustomCssPlanAllowed } from "./access";
import {
  CustomCssInvalidError,
  CustomCssPlanRequiredError,
  classifyCustomCssChange,
  getWorkspaceCustomCssRecord,
  invalidateCustomCssCaches,
  isSameStoredCustomCss,
  previewCustomCss,
  readCustomCssPayloadSource,
  resolveCopiedSurveyCustomCss,
  resolveCustomCssWrite,
  resolveCustomCssWriteOrThrow,
  updateWorkspaceCustomCss,
} from "./service";

vi.mock("server-only", () => ({}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    workspace: { findUnique: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/cache", () => ({ cache: { del: vi.fn() } }));
vi.mock("@/modules/brand-kits/lib/kit-cache", () => ({ invalidateBrandKitCaches: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: vi.fn() }));

// The processor is W1's module; its contract is mocked here so this suite tests the save rules only.
vi.mock("@/modules/custom-css/processor", () => ({
  CUSTOM_CSS_PROCESSOR_VERSION: 7,
  processCustomCss: vi.fn(),
  normalizeCustomCssInput: (input: TCustomCssInput | null | undefined) => {
    if (!input) return null;
    const light = input.light?.trim() ? input.light : null;
    const dark = input.dark?.trim() ? input.dark : null;
    return light === null && dark === null ? null : { light, dark };
  },
}));

vi.mock("./access");

const stored = (light: string | null, dark: string | null, processorVersion = 7): TCustomCssStored => ({
  light: light === null ? null : { source: light, compiled: `@layer fb-survey{${light}}` },
  dark: dark === null ? null : { source: dark, compiled: `@layer fb-survey-dark{${dark}}` },
  processorVersion,
});

const processedOk = (input: TCustomCssInput) => ({
  ok: true as const,
  compiled: {
    light: input.light === null ? null : `COMPILED(${input.light})`,
    dark: input.dark === null ? null : `COMPILED_DARK(${input.dark})`,
  },
  warnings: [
    {
      code: "import_removed" as const,
      scope: "survey" as const,
      appearance: "light" as const,
      line: 1,
      column: 1,
      reason: "@import is not supported",
    },
  ],
  processorVersion: 7,
});

const syntaxError = {
  code: "syntax_error" as const,
  scope: "survey" as const,
  appearance: "light" as const,
  line: 2,
  column: 4,
  reason: "Unexpected token",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(applyRateLimit).mockReset();
  vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(true);
  vi.mocked(processCustomCss).mockImplementation(({ input }: { input: TCustomCssInput }) =>
    processedOk(input)
  );
  vi.mocked(cache.del).mockResolvedValue({ ok: true, data: undefined });
});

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

describe("updateWorkspaceCustomCss", () => {
  const tx = {
    $queryRaw: vi.fn(),
    brandKit: { update: vi.fn() },
  };
  /**
   * What the save reads before processing, and what it finds once the row is locked: the CSS of the
   * workspace's default kit (ADR-0067).
   */
  const givenStored = (value: TCustomCssStored | null, ...lockedReads: (TCustomCssStored | null)[]) => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
      defaultBrandKit: { customCss: value },
    } as never);
    const reads = lockedReads.length > 0 ? lockedReads : [value];
    tx.$queryRaw.mockReset();
    for (const read of reads) tx.$queryRaw.mockResolvedValueOnce([{ brandKitId: "kit_1", customCss: read }]);
    tx.$queryRaw.mockResolvedValue([{ brandKitId: "kit_1", customCss: reads[reads.length - 1] }]);
  };

  beforeEach(() => {
    vi.mocked(prisma.$transaction).mockImplementation(((fn: (client: typeof tx) => unknown) =>
      Promise.resolve(fn(tx))) as never);
  });

  test("an edit moves the replaced value into customCssPrevious atomically and invalidates every workspace its kit reaches", async () => {
    const existing = stored("old{}", null, 7);
    givenStored(existing);

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "new{}", dark: null },
    });

    expect(outcome).toMatchObject({ ok: true, changed: true });
    expect(prisma.workspace.findUnique).toHaveBeenCalledWith({
      where: { id: "ws_1", organizationId: "org_1" },
      select: { defaultBrandKit: { select: { customCss: true } } },
    });
    expect(tx.brandKit.update).toHaveBeenCalledWith({
      where: { id: "kit_1" },
      data: {
        customCss: {
          light: { source: "new{}", compiled: "COMPILED(new{})" },
          dark: null,
          processorVersion: 7,
        },
        customCssPrevious: existing,
      },
      select: { id: true },
    });
    // ENG-7670: the Workspace default kit may be shared, so every workspace using it is refreshed.
    expect(invalidateBrandKitCaches).toHaveBeenCalledWith("kit_1");
  });

  test("processes the CSS before taking the row lock", async () => {
    givenStored(stored("old{}", null));
    const order: string[] = [];
    vi.mocked(processCustomCss).mockImplementation(({ input }: { input: TCustomCssInput }) => {
      order.push("process");
      return processedOk(input);
    });
    vi.mocked(prisma.$transaction).mockImplementation(((fn: (client: typeof tx) => unknown) => {
      order.push("lock");
      return Promise.resolve(fn(tx));
    }) as never);

    await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "new{}", dark: null },
    });

    expect(order).toEqual(["process", "lock"]);
  });

  test("a concurrent change is re-resolved against the newer value, and that value becomes previous", async () => {
    const concurrent = stored("theirs{}", null);
    givenStored(stored("old{}", null), concurrent, concurrent);

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "new{}", dark: null },
    });

    // `replaced` is what the audit entry records as the old value: the locked read, not the first one.
    expect(outcome).toMatchObject({ ok: true, changed: true, replaced: concurrent });
    expect(processCustomCss).toHaveBeenCalledTimes(2);
    expect(tx.brandKit.update).toHaveBeenCalledTimes(1);
    expect(tx.brandKit.update.mock.calls[0][0].data.customCssPrevious).toEqual(concurrent);
  });

  test("a removal that a concurrent clear turned into an addition needs the plan again", async () => {
    givenStored(stored("a{}", "d{}"), null, null);
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "a{}", dark: null },
    });

    expect(outcome).toEqual({ ok: false, code: "plan_required" });
    expect(tx.brandKit.update).not.toHaveBeenCalled();
    expect(cache.del).not.toHaveBeenCalled();
  });

  test("a change in compiled version alone also counts as a concurrent change", async () => {
    givenStored(stored("old{}", null, 6), stored("old{}", null, 7), stored("old{}", null, 7));

    await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "new{}", dark: null },
    });

    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(tx.brandKit.update.mock.calls[0][0].data.customCssPrevious).toEqual(stored("old{}", null, 7));
  });

  test("after one retry, a third contender is settled under the lock", async () => {
    const latest = stored("latest{}", null);
    givenStored(stored("old{}", null), stored("second{}", null), latest, latest);

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "new{}", dark: null },
    });

    expect(outcome).toMatchObject({ ok: true, changed: true, replaced: latest });
    expect(prisma.$transaction).toHaveBeenCalledTimes(3);
    expect(processCustomCss).toHaveBeenCalledTimes(3);
    expect(tx.brandKit.update).toHaveBeenCalledTimes(1);
    expect(tx.brandKit.update.mock.calls[0][0].data.customCssPrevious).toEqual(latest);
  });

  test("an edit is charged to the principal once, even when a concurrent change makes it re-resolve", async () => {
    givenStored(stored("old{}", null), stored("second{}", null), stored("latest{}", null));

    await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "new{}", dark: null },
      principal: "user_1",
    });

    expect(processCustomCss).toHaveBeenCalledTimes(3);
    expect(applyRateLimit).toHaveBeenCalledTimes(1);
    expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3CustomCss, "user_1");
  });

  test.each([
    ["re-saving the same CSS", { light: "old{}", dark: "" }],
    ["clearing it", null],
  ])("%s is not charged, so it still works on a spent budget", async (_label, input) => {
    givenStored(stored("old{}", null));
    vi.mocked(applyRateLimit).mockRejectedValue(new TooManyRequestsError("Slow down", 30));

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input,
      principal: "user_1",
    });

    expect(outcome.ok).toBe(true);
    expect(applyRateLimit).not.toHaveBeenCalled();
  });

  test("an edit on a spent budget throws before anything is processed or written", async () => {
    givenStored(stored("old{}", null));
    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Slow down", 30));

    await expect(
      updateWorkspaceCustomCss({
        workspaceId: "ws_1",
        organizationId: "org_1",
        input: { light: "new{}", dark: null },
        principal: "user_1",
      })
    ).rejects.toBeInstanceOf(TooManyRequestsError);
    expect(processCustomCss).not.toHaveBeenCalled();
    expect(tx.brandKit.update).not.toHaveBeenCalled();
  });

  test("the first save keeps an older recoverable revision rather than overwriting it with nothing", async () => {
    givenStored(null);

    await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "new{}", dark: null },
    });

    expect(tx.brandKit.update.mock.calls[0][0].data).not.toHaveProperty("customCssPrevious");
  });

  test("clearing stores null and keeps what was cleared recoverable", async () => {
    const existing = stored("old{}", "dark{}");
    givenStored(existing);
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: null,
    });

    expect(outcome).toEqual({ ok: true, stored: null, warnings: [], changed: true, replaced: existing });
    const data = tx.brandKit.update.mock.calls[0][0].data;
    expect(data.customCssPrevious).toEqual(existing);
    expect(String(data.customCss)).toContain("DbNull");
  });

  test("restoring the previous revision is a normal save of its source", async () => {
    const current = stored("current{}", null);
    givenStored(current);

    await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "restored{}", dark: null },
    });

    expect(getCustomCssPlanAllowed).toHaveBeenCalledWith("org_1");
    expect(processCustomCss).toHaveBeenCalledWith({
      scope: "workspace",
      input: { light: "restored{}", dark: null },
    });
    expect(tx.brandKit.update.mock.calls[0][0].data.customCssPrevious).toEqual(current);
  });

  test("malformed CSS writes nothing and takes no lock, so the saved revision stays live", async () => {
    givenStored(stored("good{}", null));
    vi.mocked(processCustomCss).mockReturnValue({ ok: false, errors: [syntaxError] });

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "bad{", dark: null },
    });

    expect(outcome).toEqual({ ok: false, code: "invalid_css", errors: [syntaxError] });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.brandKit.update).not.toHaveBeenCalled();
    expect(cache.del).not.toHaveBeenCalled();
  });

  test("an unchanged save writes nothing and invalidates nothing", async () => {
    givenStored(stored("same{}", null));

    const outcome = await updateWorkspaceCustomCss({
      workspaceId: "ws_1",
      organizationId: "org_1",
      input: { light: "same{}", dark: "" },
    });

    expect(outcome).toMatchObject({ ok: true, changed: false });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.brandKit.update).not.toHaveBeenCalled();
    expect(cache.del).not.toHaveBeenCalled();
  });

  test("an unknown workspace, or one in another organization, is a ResourceNotFoundError", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue(null);

    await expect(
      updateWorkspaceCustomCss({ workspaceId: "ws_x", organizationId: "org_1", input: null })
    ).rejects.toBeInstanceOf(ResourceNotFoundError);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("a workspace that disappears before the lock is a ResourceNotFoundError", async () => {
    givenStored(stored("old{}", null));
    tx.$queryRaw.mockReset();
    tx.$queryRaw.mockResolvedValue([]);

    await expect(
      updateWorkspaceCustomCss({ workspaceId: "ws_1", organizationId: "org_1", input: null })
    ).rejects.toBeInstanceOf(ResourceNotFoundError);
    expect(tx.brandKit.update).not.toHaveBeenCalled();
  });
});

describe("isSameStoredCustomCss", () => {
  test("compares normalized source and processor version, never compiled output", () => {
    const a = stored("a{}", null, 7);
    expect(isSameStoredCustomCss(a, { ...a, light: { source: "a{}", compiled: "other" } })).toBe(true);
    expect(isSameStoredCustomCss(a, stored("a{}", " ", 7))).toBe(true);
    expect(isSameStoredCustomCss(a, stored("a{}", null, 8))).toBe(false);
    expect(isSameStoredCustomCss(a, stored("b{}", null, 7))).toBe(false);
    expect(isSameStoredCustomCss(null, null)).toBe(true);
    expect(isSameStoredCustomCss(a, null)).toBe(false);
  });
});

describe("getWorkspaceCustomCssRecord", () => {
  test("returns current and previous, treating a corrupt stored value as absent", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
      defaultBrandKit: {
        customCss: stored("a{}", null),
        customCssPrevious: { light: "not the stored shape" },
      },
    } as never);

    await expect(getWorkspaceCustomCssRecord("ws_1")).resolves.toEqual({
      customCss: stored("a{}", null),
      previous: null,
    });
  });

  test("throws for an unknown workspace", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue(null);
    await expect(getWorkspaceCustomCssRecord("ws_x")).rejects.toBeInstanceOf(ResourceNotFoundError);
  });
});

describe("resolveCopiedSurveyCustomCss", () => {
  test("a survey without CSS copies without CSS", async () => {
    await expect(
      resolveCopiedSurveyCustomCss({ source: null, destinationOrganizationId: "org_1" })
    ).resolves.toEqual({ customCss: null });
    expect(processCustomCss).not.toHaveBeenCalled();
  });

  test("reprocesses the source for the destination rather than copying compiled output", async () => {
    const result = await resolveCopiedSurveyCustomCss({
      source: stored("a{}", null, 1),
      destinationOrganizationId: "org_dest",
    });

    expect(getCustomCssPlanAllowed).toHaveBeenCalledWith("org_dest");
    expect(result).toEqual({
      customCss: { light: { source: "a{}", compiled: "COMPILED(a{})" }, dark: null, processorVersion: 7 },
    });
  });

  test("charges the copier's budget, and a spent budget refuses the copy rather than dropping its CSS", async () => {
    const copy = () =>
      resolveCopiedSurveyCustomCss({
        source: stored("a{}", null),
        destinationOrganizationId: "org_dest",
        principal: "user_1",
      });

    await copy();
    expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3CustomCss, "user_1");

    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Slow down"));
    await expect(copy()).rejects.toBeInstanceOf(TooManyRequestsError);
  });

  test("a destination without the plan gets no CSS and a notice", async () => {
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

    await expect(
      resolveCopiedSurveyCustomCss({ source: stored("a{}", null), destinationOrganizationId: "org_dest" })
    ).resolves.toEqual({ customCss: null, notice: "plan_required" });
  });

  test("source that no longer passes the processor is dropped with a notice", async () => {
    vi.mocked(processCustomCss).mockReturnValue({ ok: false, errors: [syntaxError] });

    await expect(
      resolveCopiedSurveyCustomCss({ source: stored("a{", null), destinationOrganizationId: "org_dest" })
    ).resolves.toEqual({ customCss: null, notice: "invalid_css" });
  });
});

describe("invalidateCustomCssCaches", () => {
  test("drops the environment state and the Targeting list, which both carry the workspace CSS", async () => {
    await invalidateCustomCssCaches("ws-1");

    expect(cache.del).toHaveBeenCalledWith([
      createCacheKey.workspace.state("ws-1"),
      createCacheKey.workspace.targeting("ws-1"),
    ]);
  });
});
