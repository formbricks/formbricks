import { describe, expect, test } from "vitest";
import { ZV3ContactDirectoryIdParams, ZV3ContactDirectoryListQuery } from "./schemas";

const organizationId = "clorg00000000000000000001";

describe("ZV3ContactDirectoryListQuery", () => {
  test("coerces limit from the query string and defaults it to 50", () => {
    expect(ZV3ContactDirectoryListQuery.parse({ organizationId })).toEqual({ organizationId, limit: 50 });
    expect(ZV3ContactDirectoryListQuery.parse({ organizationId, limit: "250" }).limit).toBe(250);
  });

  test.each([
    ["a limit over 250", { limit: "251" }],
    ["a limit of 0", { limit: "0" }],
    ["an empty cursor", { cursor: "" }],
    ["an unknown key", { workspaceId: "clws000000000000000000001" }],
  ])("refuses %s", (_label, extra) => {
    expect(ZV3ContactDirectoryListQuery.safeParse({ organizationId, ...extra }).success).toBe(false);
  });

  test("requires organizationId", () => {
    expect(ZV3ContactDirectoryListQuery.safeParse({}).success).toBe(false);
  });
});

describe("ZV3ContactDirectoryIdParams", () => {
  test("refuses an unknown path key", () => {
    expect(
      ZV3ContactDirectoryIdParams.safeParse({ contactDirectoryId: "clcd000000000000000000001", x: "y" })
        .success
    ).toBe(false);
  });
});
