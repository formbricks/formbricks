import { createId } from "@paralleldrive/cuid2";
import { describe, expect, test } from "vitest";
import {
  CONTACT_DIRECTORY_NAME_MAX_LENGTH,
  CONTACT_DIRECTORY_WORKSPACES_MAX,
} from "@/modules/ee/contacts/directories/lib/constants";
import {
  ZV3ContactDirectoryIdParams,
  ZV3ContactDirectoryListQuery,
  ZV3CreateContactDirectoryBody,
  ZV3PatchContactDirectoryBody,
} from "./schemas";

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

describe("ZV3CreateContactDirectoryBody", () => {
  const body = { organizationId, name: "Northwind EU", matchingKey: "email" };

  test("takes a name and a matching key, with workspaces optional", () => {
    expect(ZV3CreateContactDirectoryBody.parse(body)).toEqual(body);
    const workspaceIds = ["clws000000000000000000001"];
    expect(ZV3CreateContactDirectoryBody.parse({ ...body, workspaceIds }).workspaceIds).toEqual(workspaceIds);
    expect(ZV3CreateContactDirectoryBody.parse({ ...body, workspaceIds: [] }).workspaceIds).toEqual([]);
  });

  test("caps the name where the app does", () => {
    const longest = "n".repeat(CONTACT_DIRECTORY_NAME_MAX_LENGTH);
    expect(ZV3CreateContactDirectoryBody.safeParse({ ...body, name: longest }).success).toBe(true);
    expect(ZV3CreateContactDirectoryBody.safeParse({ ...body, name: `${longest}n` }).success).toBe(false);
  });

  test("caps the workspaces where the app does", () => {
    const ids = (count: number) => Array.from({ length: count }, () => createId());
    const at = { ...body, workspaceIds: ids(CONTACT_DIRECTORY_WORKSPACES_MAX) };
    expect(ZV3CreateContactDirectoryBody.safeParse(at).success).toBe(true);
    const over = { ...body, workspaceIds: ids(CONTACT_DIRECTORY_WORKSPACES_MAX + 1) };
    expect(ZV3CreateContactDirectoryBody.safeParse(over).success).toBe(false);
  });

  test.each([
    ["a blank name", { name: "   " }],
    ["a name with U+0000", { name: "North\u0000wind" }],
    ["an unknown matching key", { matchingKey: "phone" }],
    ["an unknown key", { isArchived: true }],
    ["a workspace id that isn't one", { workspaceIds: ["not-an-id"] }],
  ])("refuses %s", (_label, extra) => {
    expect(ZV3CreateContactDirectoryBody.safeParse({ ...body, ...extra }).success).toBe(false);
  });

  test.each(["organizationId", "name", "matchingKey"])("requires %s", (key) => {
    const { [key as keyof typeof body]: _omitted, ...rest } = body;
    expect(ZV3CreateContactDirectoryBody.safeParse(rest).success).toBe(false);
  });
});

describe("ZV3PatchContactDirectoryBody", () => {
  test("takes an empty body, a name, the read-only fields and a precondition", () => {
    expect(ZV3PatchContactDirectoryBody.parse({})).toEqual({});
    const full = {
      name: "Renamed",
      matchingKey: "userId",
      isArchived: false,
      expectedUpdatedAt: "2026-11-20T14:12:00.000Z",
    };
    expect(ZV3PatchContactDirectoryBody.parse(full)).toEqual(full);
  });

  test.each([
    ["a blank name", { name: "" }],
    ["a whitespace name", { name: " \t" }],
    ["a name with U+0000", { name: "\u0000" }],
    ["workspaces, which have their own endpoints", { workspaceIds: [] }],
    ["an unknown key", { organizationId }],
    ["a precondition that isn't a date-time", { expectedUpdatedAt: "yesterday" }],
  ])("refuses %s", (_label, body) => {
    expect(ZV3PatchContactDirectoryBody.safeParse(body).success).toBe(false);
  });
});
