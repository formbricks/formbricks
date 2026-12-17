import { describe, expect, test } from "vitest";
import { ZMergeTagBody, ZRenameTagBody, ZTagIdParams, ZTagListQuery } from "./schemas";

describe("ZRenameTagBody", () => {
  test("trims the name, so a padded rename does not store its whitespace", () => {
    expect(ZRenameTagBody.parse({ name: "  Bug report  " })).toEqual({ name: "Bug report" });
  });

  test("rejects a name that is empty once trimmed", () => {
    // The old server action took a bare string and relied on the component trimming first, so a
    // whitespace-only rename could store an unnamed tag. Rejecting here makes that a 422.
    expect(ZRenameTagBody.safeParse({ name: "   " }).success).toBe(false);
    expect(ZRenameTagBody.safeParse({ name: "" }).success).toBe(false);
  });

  test("rejects a name past 255 characters but accepts one exactly at the limit", () => {
    expect(ZRenameTagBody.safeParse({ name: "a".repeat(255) }).success).toBe(true);
    expect(ZRenameTagBody.safeParse({ name: "a".repeat(256) }).success).toBe(false);
  });

  test("rejects unknown keys rather than ignoring them", () => {
    expect(ZRenameTagBody.safeParse({ name: "Bug report", workspaceId: "cl000" }).success).toBe(false);
  });
});

describe("id schemas", () => {
  const id = "clxx1234567890123456789012";

  test("accept a well-formed id", () => {
    expect(ZTagIdParams.parse({ tagId: id })).toEqual({ tagId: id });
    expect(ZTagListQuery.parse({ workspaceId: id })).toEqual({ workspaceId: id });
    expect(ZMergeTagBody.parse({ newTagId: id })).toEqual({ newTagId: id });
  });

  test("reject an id that is not a cuid", () => {
    expect(ZTagIdParams.safeParse({ tagId: "not a cuid" }).success).toBe(false);
    expect(ZTagListQuery.safeParse({ workspaceId: "" }).success).toBe(false);
    expect(ZMergeTagBody.safeParse({ newTagId: "tag_ABC" }).success).toBe(false);
  });

  test("the merge body carries only the target id, so the workspace cannot be supplied by the caller", () => {
    expect(ZMergeTagBody.safeParse({ newTagId: id, workspaceId: id }).success).toBe(false);
  });
});
