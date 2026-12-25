import {
  CREATED_AT,
  FIELD_ID,
  ORG_ID,
  OTHER_WORKSPACE_ID,
  USAGE_ITEMS,
  USER_ID,
  VISIBLE_SURVEY_WHERE,
  WORKSPACE_ID,
  base,
  create,
  fieldProps,
  lastAudit,
  mocks,
  noProps,
  promote,
  remove,
  request,
  row,
  update,
} from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import { EMBEDDED_DATA_KEY_MAX_LENGTH } from "@formbricks/types/embedded-data";
import { AuthorizationError } from "@formbricks/types/errors";
import { readJson } from "@/app/api/v3/lib/test-utils";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { GET as USAGE } from "./[embeddedDataId]/usage/route";
import { GET as LIST } from "./route";

const resource = (overrides: Record<string, unknown> = {}) => ({
  id: FIELD_ID,
  key: "plan_tier",
  name: "Plan tier",
  description: null,
  source: "ingested",
  dataType: "string",
  defaultValue: null,
  locked: false,
  createdAt: CREATED_AT.toISOString(),
  updatedAt: CREATED_AT.toISOString(),
  ...overrides,
});

const list = (workspaceId = WORKSPACE_ID) =>
  LIST(request("GET", `${base}?workspaceId=${workspaceId}`), noProps);
const usage = (id = FIELD_ID) => USAGE(request("GET", `${base}/${id}/usage`), fieldProps(id));

const actor = { type: "user", id: USER_ID };

describe("reads", () => {
  test("lists the library behind workspace.read, with ISO dates and no workspace or survey ids", async () => {
    const response = await list();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual([{ ...resource(), surveyCount: 2 }]);
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "workspace.read", {
      type: "workspace",
      id: WORKSPACE_ID,
    });
    // Reads spend only the wrapper's request budget, never the per-workspace write budget.
    expect(mocks.applyRateLimit).not.toHaveBeenCalledWith(
      rateLimitConfigs.actions.stateMutation,
      expect.anything()
    );
  });

  test("refuses a workspace the caller can't read with 403", async () => {
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));
    expect((await list()).status).toBe(403);
    expect(mocks.library.getSharedEmbeddedData).not.toHaveBeenCalled();
  });

  test("answers 400 for an unknown query parameter, reading nothing", async () => {
    const response = await LIST(request("GET", `${base}?workspaceId=${WORKSPACE_ID}&surveyId=x`), noProps);
    expect(response.status).toBe(400);
    expect(mocks.library.getSharedEmbeddedData).not.toHaveBeenCalled();
  });

  test("answers 400 for an unknown path parameter, reading nothing", async () => {
    const props = { params: Promise.resolve({ embeddedDataId: FIELD_ID, extra: "x" }) } as never;
    expect((await USAGE(request("GET", `${base}/${FIELD_ID}/usage`), props)).status).toBe(400);
    expect(mocks.library.getEmbeddedDataUsage).not.toHaveBeenCalled();
  });

  test("reads usage against the workspace on the row, not one the caller names", async () => {
    mocks.library.getEmbeddedDataWorkspaceId.mockResolvedValue(OTHER_WORKSPACE_ID);
    const response = await usage();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(USAGE_ITEMS);
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "workspace.read", {
      type: "workspace",
      id: OTHER_WORKSPACE_ID,
    });
    expect(mocks.library.getEmbeddedDataUsage).toHaveBeenCalledWith(
      FIELD_ID,
      OTHER_WORKSPACE_ID,
      VISIBLE_SURVEY_WHERE
    );
  });

  test("names only the surveys the caller can see, by the caller's own visibility (ENG-6811)", async () => {
    await usage();
    expect(mocks.getUserVisibleSurveyWhere).toHaveBeenCalledWith(USER_ID, ORG_ID);
  });
});

describe("workspace scope", () => {
  const withoutRequestId = async (response: Response) => {
    const { requestId: _requestId, ...rest } = await readJson(response);
    return rest;
  };

  test.each([
    ["usage", () => usage()],
    ["update", () => update({ name: "Renamed" })],
    ["delete", () => remove()],
    ["promote", () => promote({ key: "plan_tier" })],
  ])("%s answers an id no row has with the same 403 as an unreachable row", async (_name, send) => {
    mocks.library.getEmbeddedDataWorkspaceId.mockResolvedValue(null);
    const missing = await send();
    expect(mocks.assertCan).not.toHaveBeenCalled();

    mocks.library.getEmbeddedDataWorkspaceId.mockResolvedValue(OTHER_WORKSPACE_ID);
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));
    const unreachable = await send();

    expect(missing.status).toBe(403);
    expect(unreachable.status).toBe(403);
    expect(await withoutRequestId(missing)).toEqual(await withoutRequestId(unreachable));
  });

  test.each([
    ["update", () => update({ name: "Renamed" })],
    ["delete", () => remove()],
    ["promote", () => promote({ key: "plan_tier" })],
  ])("%s authorizes and rate-limits against the workspace read off the row", async (_name, send) => {
    mocks.library.getEmbeddedDataWorkspaceId.mockResolvedValue(OTHER_WORKSPACE_ID);

    expect((await send()).ok).toBe(true);
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "workspace.write", {
      type: "workspace",
      id: OTHER_WORKSPACE_ID,
    });
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(
      rateLimitConfigs.actions.stateMutation,
      OTHER_WORKSPACE_ID
    );
  });

  test.each([
    ["update", () => update({ name: "Renamed" })],
    ["delete", () => remove()],
    ["promote", () => promote({ key: "plan_tier" })],
  ])("%s names its target in a refused write's audit entry", async (_name, send) => {
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));

    expect((await send()).status).toBe(403);
    expect(lastAudit()).toMatchObject({ status: "failure", organizationId: ORG_ID, targetId: FIELD_ID });
  });

  test("a read-only member can't write", async () => {
    mocks.assertCan.mockImplementation((_actor: unknown, action: string) => {
      if (action !== "workspace.read") return Promise.reject(new AuthorizationError("Not authorized"));
      return Promise.resolve();
    });

    expect((await create({ key: "plan_tier", name: "Plan tier", source: "ingested" })).status).toBe(403);
    expect((await update({ name: "Renamed" })).status).toBe(403);
    expect((await remove()).status).toBe(403);
    expect(mocks.library.createSharedEmbeddedData).not.toHaveBeenCalled();
    expect(mocks.library.updateSharedEmbeddedData).not.toHaveBeenCalled();
    expect(mocks.library.deleteSharedEmbeddedData).not.toHaveBeenCalled();
  });
});

describe("writes", () => {
  test("create passes the library input on, answers 201 with a Location, and audits the new row", async () => {
    const body = { key: "plan_tier", name: "Plan tier", source: "ingested", dataType: "string" };
    const response = await create(body);

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe(`/api/internal/embedded-data/${FIELD_ID}`);
    expect((await response.json()).data).toEqual(resource());
    expect(mocks.library.createSharedEmbeddedData).toHaveBeenCalledWith(WORKSPACE_ID, body);
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.actions.stateMutation, WORKSPACE_ID);
    expect(lastAudit()).toMatchObject({
      action: "created",
      targetType: "embeddedData",
      status: "success",
      organizationId: ORG_ID,
      targetId: FIELD_ID,
      newObject: row(),
    });
  });

  test("update forwards the acknowledgement as an option and audits both sides", async () => {
    const response = await update({ dataType: "number", acknowledgeExistingResponses: true });

    expect(response.status).toBe(200);
    expect((await response.json()).data.name).toBe("Renamed");
    expect(mocks.library.updateSharedEmbeddedData).toHaveBeenCalledWith(
      FIELD_ID,
      WORKSPACE_ID,
      { dataType: "number" },
      { acknowledgeExistingResponses: true, resolveVisibleSurveyWhere: expect.any(Function) }
    );
    // Resolved lazily, only on the refusal path that names surveys, and as the caller.
    expect(mocks.getUserVisibleSurveyWhere).not.toHaveBeenCalled();
    const { resolveVisibleSurveyWhere }: { resolveVisibleSurveyWhere: () => Promise<unknown> } =
      mocks.library.updateSharedEmbeddedData.mock.calls[0][3];
    await expect(resolveVisibleSurveyWhere()).resolves.toBe(VISIBLE_SURVEY_WHERE);
    expect(mocks.getUserVisibleSurveyWhere).toHaveBeenCalledWith(USER_ID, ORG_ID);
    expect(lastAudit()).toMatchObject({
      status: "success",
      oldObject: row(),
      newObject: row({ name: "Renamed" }),
    });
  });

  test("delete answers 204 and keeps the removed row as the whole audit record", async () => {
    const response = await remove();

    expect(response.status).toBe(204);
    expect(mocks.library.deleteSharedEmbeddedData).toHaveBeenCalledWith(
      FIELD_ID,
      WORKSPACE_ID,
      expect.any(Function)
    );
    expect(lastAudit()).toMatchObject({
      action: "deleted",
      targetType: "embeddedData",
      status: "success",
      oldObject: row(),
    });
  });

  test("promote sends only the library key and records the local row it was before", async () => {
    const response = await promote({ key: "plan_tier", description: "Paid plan" });

    expect(response.status).toBe(200);
    expect(mocks.library.promoteEmbeddedDataToShared).toHaveBeenCalledWith(FIELD_ID, WORKSPACE_ID, {
      key: "plan_tier",
      description: "Paid plan",
    });
    expect(lastAudit()).toMatchObject({
      action: "updated",
      status: "success",
      oldObject: expect.objectContaining({ key: null }),
      newObject: row(),
    });
  });
});

describe("key length", () => {
  test.each([
    ["create", 201, (key: string) => create({ key, name: "Plan tier", source: "ingested" })],
    ["promote", 200, (key: string) => promote({ key })],
  ])(
    `%s takes a ${EMBEDDED_DATA_KEY_MAX_LENGTH}-character key and answers 400 naming a longer one`,
    async (_label, ok, write) => {
      expect((await write("a".repeat(EMBEDDED_DATA_KEY_MAX_LENGTH))).status).toBe(ok);

      mocks.library.createSharedEmbeddedData.mockClear();
      mocks.library.promoteEmbeddedDataToShared.mockClear();
      const response = await write("a".repeat(EMBEDDED_DATA_KEY_MAX_LENGTH + 1));
      expect(response.status).toBe(400);
      expect((await response.json()).invalid_params).toEqual([expect.objectContaining({ name: "key" })]);
      expect(mocks.library.createSharedEmbeddedData).not.toHaveBeenCalled();
      expect(mocks.library.promoteEmbeddedDataToShared).not.toHaveBeenCalled();
    }
  );
});
