import { describe, expect, test } from "vitest";
import { fromStoredValue, toStoredValue } from "@/lib/storage";

// The expiry swap behind `formbricks-js` (ADR 0067); the whole-file version with the real old JS Core is
// `src/both-scripts.test.ts`.

const REAL_EXPIRY = "2030-01-01T00:00:00.000Z";
const saved = JSON.stringify({
  workspaceId: "workspace-1",
  workspace: { expiresAt: REAL_EXPIRY, data: { surveys: [] } },
  user: { expiresAt: null },
});

describe("the saved workspace's expiry", () => {
  test("is stored as long past, and read back as it was", () => {
    const stored = JSON.parse(toStoredValue(saved)) as { workspace: { expiresAt: string } };

    expect(stored.workspace.expiresAt).toBe("1970-01-01T00:00:00.000Z");
    expect(JSON.parse(fromStoredValue(JSON.stringify(stored)))).toEqual(JSON.parse(saved));
  });

  test("is the old JS Core's when it saved since, and the web shell's field is dropped", () => {
    const stored = JSON.parse(toStoredValue(saved)) as { workspace: Record<string, unknown> };
    const refreshedByOldJsCore = {
      ...stored,
      workspace: { ...stored.workspace, expiresAt: "2031-01-01T00:00:00.000Z" },
    };

    expect(JSON.parse(fromStoredValue(JSON.stringify(refreshedByOldJsCore)))).toEqual({
      ...(JSON.parse(saved) as Record<string, unknown>),
      workspace: { expiresAt: "2031-01-01T00:00:00.000Z", data: { surveys: [] } },
    });
  });

  test("leaves data without a workspace, or that isn't JSON, as it is", () => {
    const errorState = JSON.stringify({ status: { value: "error", expiresAt: REAL_EXPIRY } });

    expect(toStoredValue(errorState)).toBe(errorState);
    expect(fromStoredValue(errorState)).toBe(errorState);
    expect(toStoredValue("not json")).toBe("not json");
    expect(JSON.parse(fromStoredValue(saved))).toEqual(JSON.parse(saved));
  });
});
