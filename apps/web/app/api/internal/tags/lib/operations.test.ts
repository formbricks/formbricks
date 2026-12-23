import { beforeEach, describe, expect, test, vi } from "vitest";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { applyRateLimitOrRespond } from "@/app/api/v3/lib/operation-rate-limit";
import { getTag, getTagInWorkspace, getTagsByWorkspaceId } from "@/lib/tag/service";
import { getTagsOnResponsesCount } from "@/lib/tagOnResponse/service";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { deleteTag, mergeTags, updateTagName } from "@/modules/workspaces/settings/lib/tag";
import { deleteTagOperation, listTagsOperation, mergeTagsOperation, renameTagOperation } from "./operations";

vi.mock("server-only", () => ({}));

vi.mock("@/app/api/v3/lib/auth", () => ({ requireV3WorkspaceAccess: vi.fn() }));
vi.mock("@/app/api/v3/lib/operation-rate-limit", () => ({ applyRateLimitOrRespond: vi.fn() }));
vi.mock("@/lib/tag/service", () => ({
  getTag: vi.fn(),
  getTagInWorkspace: vi.fn(),
  getTagsByWorkspaceId: vi.fn(),
}));
vi.mock("@/lib/tagOnResponse/service", () => ({ getTagsOnResponsesCount: vi.fn() }));
// Tag counts only cover responses the caller may read (ENG-3282); enforcement off here.
vi.mock("@/app/api/v3/responses/lib/visibility", () => ({
  resolveV3ResponsesActorContext: () => Promise.resolve({ enforced: false, kind: "apiKey" }),
}));
vi.mock("@/modules/workspaces/settings/lib/tag", () => ({
  deleteTag: vi.fn(),
  mergeTags: vi.fn(),
  updateTagName: vi.fn(),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn() })) },
}));

const workspaceId = "clxx1234567890123456789012";
const organizationId = "clzz1234567890123456789012";
const tagId = "cltt1234567890123456789012";
const otherTagId = "cluu1234567890123456789012";

const tag = {
  id: tagId,
  name: "Bug report",
  workspaceId,
  createdAt: new Date("2026-04-21T10:00:00.000Z"),
  updatedAt: new Date("2026-04-21T10:00:00.000Z"),
};

const base = { authentication: null, requestId: "req_1", instance: "/api/internal/tags" };

const grantAccess = () =>
  vi.mocked(requireV3WorkspaceAccess).mockResolvedValue({ workspaceId, organizationId });

beforeEach(() => {
  vi.resetAllMocks();
  // Rename reads the workspace's counts to fill `count`, so every rename test needs this
  // resolved. Tests where the count itself is the subject override it.
  vi.mocked(getTagsOnResponsesCount).mockResolvedValue([]);
  vi.mocked(applyRateLimitOrRespond).mockResolvedValue(null);
});

describe("listTagsOperation", () => {
  test("joins each tag to its response count, defaulting to zero", async () => {
    grantAccess();
    vi.mocked(getTagsByWorkspaceId).mockResolvedValue([tag, { ...tag, id: otherTagId, name: "Churn" }]);
    vi.mocked(getTagsOnResponsesCount).mockResolvedValue([{ tagId, count: 7 }]);

    const response = await listTagsOperation({ ...base, workspaceId });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toHaveLength(2);
    expect(body.data[0]).toMatchObject({ id: tagId, name: "Bug report", count: 7 });
    // A tag nobody has applied still has to appear, with a zero rather than a missing count.
    expect(body.data[1]).toMatchObject({ id: otherTagId, count: 0 });
  });

  test("propagates the authorization failure instead of listing", async () => {
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(new Response(null, { status: 403 }));

    const response = await listTagsOperation({ ...base, workspaceId });

    expect(response.status).toBe(403);
    expect(getTagsByWorkspaceId).not.toHaveBeenCalled();
  });
});

describe("renameTagOperation", () => {
  test("renames a tag the caller may write to", async () => {
    vi.mocked(getTag).mockResolvedValue(tag);
    grantAccess();
    vi.mocked(updateTagName).mockResolvedValue({ ok: true, data: { ...tag, name: "Renamed" } });

    const response = await renameTagOperation({ ...base, tagId, name: "Renamed" });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toMatchObject({ id: tagId, name: "Renamed" });
    expect(updateTagName).toHaveBeenCalledWith(tagId, "Renamed");
  });

  test("authorizes against the tag's own workspace, never a caller-supplied one", async () => {
    vi.mocked(getTag).mockResolvedValue(tag);
    grantAccess();
    vi.mocked(updateTagName).mockResolvedValue({ ok: true, data: tag });

    await renameTagOperation({ ...base, tagId, name: "Renamed" });

    expect(requireV3WorkspaceAccess).toHaveBeenCalledWith(
      null,
      workspaceId,
      "readWrite",
      "req_1",
      "/api/internal/tags"
    );
  });

  test("403s an unknown tag, so tag ids cannot be probed for existence", async () => {
    vi.mocked(getTag).mockResolvedValue(null);

    const response = await renameTagOperation({ ...base, tagId, name: "Renamed" });

    expect(response.status).toBe(403);
    expect(requireV3WorkspaceAccess).not.toHaveBeenCalled();
    expect(updateTagName).not.toHaveBeenCalled();
  });

  test("surfaces a duplicate name as 422 rather than a server fault", async () => {
    vi.mocked(getTag).mockResolvedValue(tag);
    grantAccess();
    vi.mocked(updateTagName).mockResolvedValue({
      ok: false,
      error: { code: "tag_name_already_exists" },
    } as unknown as Awaited<ReturnType<typeof updateTagName>>);

    const response = await renameTagOperation({ ...base, tagId, name: "Bug report" });

    expect(response.status).toBe(422);
  });

  test("reports the tag's real response count, not a hardcoded zero", async () => {
    vi.mocked(getTag).mockResolvedValue(tag);
    grantAccess();
    vi.mocked(updateTagName).mockResolvedValue({ ok: true, data: { ...tag, name: "Renamed" } });
    vi.mocked(getTagsOnResponsesCount).mockResolvedValue([{ tagId, count: 4 }]);

    const response = await renameTagOperation({ ...base, tagId, name: "Renamed" });
    const body = await response.json();

    // `count` is part of every tag the settings page shows; answering 0 for a tag in use is false data.
    expect(body.data).toMatchObject({ id: tagId, name: "Renamed", count: 4 });
    expect(getTagsOnResponsesCount).toHaveBeenCalledWith(workspaceId, {});
  });

  test("falls back to zero when the renamed tag is on no responses", async () => {
    vi.mocked(getTag).mockResolvedValue(tag);
    grantAccess();
    vi.mocked(updateTagName).mockResolvedValue({ ok: true, data: tag });
    vi.mocked(getTagsOnResponsesCount).mockResolvedValue([{ tagId: otherTagId, count: 9 }]);

    const body = await (await renameTagOperation({ ...base, tagId, name: "Renamed" })).json();

    expect(body.data.count).toBe(0);
  });

  test("records the before and after objects for the audit log", async () => {
    vi.mocked(getTag).mockResolvedValue(tag);
    grantAccess();
    const renamed = { ...tag, name: "Renamed" };
    vi.mocked(updateTagName).mockResolvedValue({ ok: true, data: renamed });
    const auditLog = {} as Parameters<typeof renameTagOperation>[0]["auditLog"];

    await renameTagOperation({ ...base, tagId, name: "Renamed", auditLog });

    expect(auditLog).toMatchObject({ organizationId, targetId: tagId, oldObject: tag, newObject: renamed });
  });
});

describe("deleteTagOperation", () => {
  test("deletes and reports the removed id", async () => {
    vi.mocked(getTag).mockResolvedValue(tag);
    grantAccess();
    vi.mocked(deleteTag).mockResolvedValue({ ok: true, data: tag });

    const response = await deleteTagOperation({ ...base, tagId });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ id: tagId });
  });

  test("does not delete when authorization fails", async () => {
    vi.mocked(getTag).mockResolvedValue(tag);
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(new Response(null, { status: 403 }));

    const response = await deleteTagOperation({ ...base, tagId });

    expect(response.status).toBe(403);
    expect(deleteTag).not.toHaveBeenCalled();
  });

  test("records the removed tag for the audit log", async () => {
    vi.mocked(getTag).mockResolvedValue(tag);
    grantAccess();
    vi.mocked(deleteTag).mockResolvedValue({ ok: true, data: tag });
    const auditLog = {} as Parameters<typeof deleteTagOperation>[0]["auditLog"];

    await deleteTagOperation({ ...base, tagId, auditLog });

    // A delete has no "after", so the removed row is the whole record of what happened.
    expect(auditLog).toMatchObject({ organizationId, targetId: tagId, oldObject: tag });
  });

  test("reports a failed delete as a server fault, not a success", async () => {
    vi.mocked(getTag).mockResolvedValue(tag);
    grantAccess();
    vi.mocked(deleteTag).mockResolvedValue({ ok: false, error: { code: "unexpected" } } as unknown as Awaited<
      ReturnType<typeof deleteTag>
    >);

    const response = await deleteTagOperation({ ...base, tagId });

    expect(response.status).toBe(500);
  });
});

describe("mergeTagsOperation", () => {
  test("merges two tags in the same workspace", async () => {
    vi.mocked(getTag).mockResolvedValue(tag);
    vi.mocked(getTagInWorkspace).mockResolvedValue({ ...tag, id: otherTagId, name: "Churn" });
    grantAccess();
    vi.mocked(mergeTags).mockResolvedValue({ ok: true, data: tag });

    const response = await mergeTagsOperation({ ...base, tagId, newTagId: otherTagId });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ id: otherTagId });
    // The target is only ever looked up inside the source tag's workspace.
    expect(getTagInWorkspace).toHaveBeenCalledWith(otherTagId, tag.workspaceId);
    expect(mergeTags).toHaveBeenCalledWith(tagId, otherTagId);
  });

  // ENG-2858: a target in another workspace and a made-up one get the same answer, so the merge can't
  // be used to learn whether a tag id exists elsewhere.
  test("answers a target in another workspace exactly like one that does not exist", async () => {
    vi.mocked(getTag).mockResolvedValue(tag);
    vi.mocked(getTagInWorkspace).mockResolvedValue(null);
    grantAccess();

    const response = await mergeTagsOperation({ ...base, tagId, newTagId: otherTagId });
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body).toMatchObject({
      code: "forbidden",
      detail: "You are not authorized to access this resource",
    });
    expect(getTag).not.toHaveBeenCalledWith(otherTagId);
    expect(mergeTags).not.toHaveBeenCalled();
  });

  test("rejects a self-merge as a client error rather than a server fault", async () => {
    vi.mocked(getTag).mockResolvedValue(tag);
    grantAccess();

    const response = await mergeTagsOperation({ ...base, tagId, newTagId: tagId });

    // `mergeTags` would reject this itself, but that path maps to 500 — the caller's bad input must not
    // be reported as our failure.
    expect(response.status).toBe(400);
    expect(mergeTags).not.toHaveBeenCalled();
  });

  test("does not merge when authorization fails, and never loads the target", async () => {
    vi.mocked(getTag).mockResolvedValue(tag);
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(new Response(null, { status: 403 }));

    const response = await mergeTagsOperation({ ...base, tagId, newTagId: otherTagId });

    expect(response.status).toBe(403);
    // Bailing before the second lookup is what stops a rejected caller probing the target's existence.
    expect(getTag).toHaveBeenCalledTimes(1);
    expect(mergeTags).not.toHaveBeenCalled();
  });

  test("records both tag ids and the source row for the audit log", async () => {
    const target = { ...tag, id: otherTagId, name: "Churn" };
    vi.mocked(getTag).mockResolvedValue(tag);
    vi.mocked(getTagInWorkspace).mockResolvedValue(target);
    grantAccess();
    vi.mocked(mergeTags).mockResolvedValue({ ok: true, data: target });
    const auditLog = {} as Parameters<typeof mergeTagsOperation>[0]["auditLog"];

    await mergeTagsOperation({ ...base, tagId, newTagId: otherTagId, auditLog });

    // A merge touches two rows, so the target id belongs in the audit trail alongside the source.
    expect(auditLog).toMatchObject({
      organizationId,
      targetId: `${tagId}-${otherTagId}`,
      oldObject: tag,
      newObject: target,
    });
  });

  test("reports a failed merge as a server fault, not a success", async () => {
    vi.mocked(getTag).mockResolvedValue(tag);
    vi.mocked(getTagInWorkspace).mockResolvedValue({ ...tag, id: otherTagId });
    grantAccess();
    vi.mocked(mergeTags).mockResolvedValue({ ok: false, error: { code: "unexpected" } } as unknown as Awaited<
      ReturnType<typeof mergeTags>
    >);

    const response = await mergeTagsOperation({ ...base, tagId, newTagId: otherTagId });

    expect(response.status).toBe(500);
  });
});

/**
 * Under `/api/internal` the wrapper's default bucket is the looser internal one, so every tag write charges
 * the workspace's state-mutation budget itself, as create does and the server actions did (ENG-2533).
 */
describe("tag writes charge the workspace's state-mutation budget", () => {
  const limited = new Response(null, { status: 429 });

  const writes = [
    {
      name: "rename",
      run: () => renameTagOperation({ ...base, tagId, name: "Renamed" }),
      write: updateTagName,
    },
    { name: "delete", run: () => deleteTagOperation({ ...base, tagId }), write: deleteTag },
    {
      name: "merge",
      run: () => mergeTagsOperation({ ...base, tagId, newTagId: otherTagId }),
      write: mergeTags,
    },
  ];

  test.each(writes)(
    "$name answers the 429 and writes nothing once the budget is spent",
    async ({ run, write }) => {
      vi.mocked(getTag).mockResolvedValue(tag);
      vi.mocked(getTagInWorkspace).mockResolvedValue({ ...tag, id: otherTagId });
      grantAccess();
      vi.mocked(applyRateLimitOrRespond).mockResolvedValue(limited);

      const response = await run();

      expect(response).toBe(limited);
      expect(applyRateLimitOrRespond).toHaveBeenCalledWith(
        rateLimitConfigs.actions.stateMutation,
        workspaceId,
        {
          requestId: "req_1",
          instance: "/api/internal/tags",
        }
      );
      expect(write).not.toHaveBeenCalled();
    }
  );

  test("an unauthorized write is refused before it spends from the budget", async () => {
    vi.mocked(getTag).mockResolvedValue(null);

    await renameTagOperation({ ...base, tagId, name: "Renamed" });

    expect(applyRateLimitOrRespond).not.toHaveBeenCalled();
  });
});
