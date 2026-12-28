import {
  LANGUAGE_ID,
  ORG_ID,
  OTHER_WORKSPACE_ID,
  USER_ID,
  WORKSPACE_ID,
  create,
  mocks,
  remove,
  surveys,
  update,
} from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { readJson } from "@/app/api/v3/lib/test-utils";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";

const actor = { type: "user", id: USER_ID };
const withoutRequestId = async (response: Response) => {
  const { requestId: _requestId, ...rest } = await readJson(response);
  return rest;
};

describe("authorization", () => {
  test.each([
    ["create", () => create({ code: "de", alias: null })],
    ["update", () => update({ alias: "german" })],
    ["delete", () => remove()],
    ["surveys", () => surveys()],
  ])("%s asks for workspace.manage, as the server action did", async (_name, send) => {
    expect((await send()).ok).toBe(true);
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "workspace.manage", {
      type: "workspace",
      id: WORKSPACE_ID,
    });
  });

  test.each([
    ["create", () => create({ code: "de", alias: null })],
    ["update", () => update({ alias: "german" })],
    ["delete", () => remove()],
    ["surveys", () => surveys()],
  ])("%s refuses a caller without workspace.manage with 403 and touches nothing", async (_name, send) => {
    mocks.assertCan.mockImplementation((_actor: unknown, action: string) => {
      if (action === "workspace.manage") return Promise.reject(new AuthorizationError("Not authorized"));
      return Promise.resolve();
    });

    expect((await send()).status).toBe(403);
    expect(mocks.applyRateLimit).not.toHaveBeenCalledWith(
      rateLimitConfigs.actions.stateMutation,
      expect.anything()
    );
    for (const service of Object.values(mocks.language)) expect(service).not.toHaveBeenCalled();
  });

  test.each([
    ["update", () => update({ alias: "german" })],
    ["delete", () => remove()],
    ["surveys", () => surveys()],
  ])("%s authorizes against the workspace that owns the language", async (_name, send) => {
    mocks.getWorkspaceIdFromLanguageId.mockResolvedValue(OTHER_WORKSPACE_ID);

    expect((await send()).ok).toBe(true);
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "workspace.manage", {
      type: "workspace",
      id: OTHER_WORKSPACE_ID,
    });
    expect(mocks.assertCan).not.toHaveBeenCalledWith(actor, "workspace.manage", {
      type: "workspace",
      id: WORKSPACE_ID,
    });
  });

  test.each([
    ["update", () => update({ alias: "german" })],
    ["delete", () => remove()],
    ["surveys", () => surveys()],
  ])("%s answers a language that doesn't exist with the same 403 as another tenant's", async (_n, send) => {
    mocks.getWorkspaceIdFromLanguageId.mockRejectedValue(new ResourceNotFoundError("language", LANGUAGE_ID));
    const missing = await send();
    expect(mocks.assertCan).not.toHaveBeenCalled();

    mocks.getWorkspaceIdFromLanguageId.mockResolvedValue(OTHER_WORKSPACE_ID);
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));
    const otherTenant = await send();

    expect(missing.status).toBe(403);
    expect(otherTenant.status).toBe(403);
    expect(await withoutRequestId(missing)).toEqual(await withoutRequestId(otherTenant));
  });

  test("create answers a workspace that doesn't exist with the same 403 as one the caller can't manage", async () => {
    mocks.getOrganizationIdFromWorkspaceId.mockRejectedValue(
      new ResourceNotFoundError("workspace", OTHER_WORKSPACE_ID)
    );
    const missing = await create({ code: "de", alias: null }, OTHER_WORKSPACE_ID);

    mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue(ORG_ID);
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));
    const unmanaged = await create({ code: "de", alias: null }, OTHER_WORKSPACE_ID);

    expect(missing.status).toBe(403);
    expect(await withoutRequestId(missing)).toEqual(await withoutRequestId(unmanaged));
    expect(mocks.language.createLanguage).not.toHaveBeenCalled();
  });

  test("refuses cross-site writes (CSRF)", async () => {
    const crossSite = { headers: { "sec-fetch-site": "cross-site" } };

    expect((await create({ code: "de", alias: null }, WORKSPACE_ID, crossSite)).status).toBe(403);
    expect((await update({ alias: "german" }, LANGUAGE_ID, crossSite)).status).toBe(403);
    expect((await remove(LANGUAGE_ID, crossSite)).status).toBe(403);
    expect(mocks.language.createLanguage).not.toHaveBeenCalled();
    expect(mocks.language.updateLanguage).not.toHaveBeenCalled();
    expect(mocks.language.deleteLanguage).not.toHaveBeenCalled();
  });

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect((await create({ code: "de", alias: null })).status).toBe(401);
    expect(mocks.language.createLanguage).not.toHaveBeenCalled();
  });
});
