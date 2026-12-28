import {
  CREATED_AT,
  LANGUAGE_ID,
  ORG_ID,
  OTHER_WORKSPACE_ID,
  USER_ID,
  VISIBLE_SURVEY_WHERE,
  WORKSPACE_ID,
  create,
  mocks,
  remove,
  row,
  surveys,
  update,
} from "./__mocks__/route-setup";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  AuthorizationError,
  DatabaseError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  TooManyRequestsError,
  UniqueConstraintError,
  ValidationError,
} from "@formbricks/types/errors";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { GET as LIST } from "./route";

const resource = (overrides: Record<string, unknown> = {}) => ({
  id: LANGUAGE_ID,
  code: "de-DE",
  alias: null,
  createdAt: CREATED_AT.toISOString(),
  updatedAt: CREATED_AT.toISOString(),
  ...overrides,
});
const lastAudit = () => mocks.queueAuditEvent.mock.calls.at(-1)?.[0];

describe("audit", () => {
  test.each([
    ["update", () => update({ alias: "german" }), "updated"],
    ["delete", () => remove(), "deleted"],
  ])("a refused %s names its target and organization in a failure entry", async (_n, send, action) => {
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));

    expect((await send()).status).toBe(403);
    expect(lastAudit()).toMatchObject({
      action,
      targetType: "language",
      status: "failure",
      organizationId: ORG_ID,
      targetId: LANGUAGE_ID,
    });
  });

  test("a refused create names the organization in a failure entry", async () => {
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));

    expect((await create({ code: "de", alias: null })).status).toBe(403);
    expect(lastAudit()).toMatchObject({
      action: "created",
      targetType: "language",
      status: "failure",
      organizationId: ORG_ID,
    });
  });

  test("the survey list is a read and records no audit event", async () => {
    await surveys();
    expect(mocks.queueAuditEvent).not.toHaveBeenCalled();
  });
});

describe("writes", () => {
  test("create passes the language on, answers 201 with a Location, audits and reports the new row", async () => {
    const response = await create({ code: "de", alias: "german" });

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe(`/api/internal/languages/${LANGUAGE_ID}`);
    expect((await response.json()).data).toEqual(resource());
    expect(mocks.language.createLanguage).toHaveBeenCalledWith(WORKSPACE_ID, { code: "de", alias: "german" });
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.actions.stateMutation, WORKSPACE_ID);
    expect(lastAudit()).toMatchObject({
      action: "created",
      targetType: "language",
      status: "success",
      organizationId: ORG_ID,
      targetId: LANGUAGE_ID,
      newObject: row(),
    });
    expect(mocks.capturePostHogEvent).toHaveBeenCalledWith(
      USER_ID,
      "workspace_language_created",
      { organization_id: ORG_ID, workspace_id: WORKSPACE_ID, language_code: "de-DE" },
      { organizationId: ORG_ID, workspaceId: WORKSPACE_ID }
    );
  });

  test("update changes the alias only and audits both sides", async () => {
    const response = await update({ alias: "german" });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(resource({ alias: "german" }));
    expect(mocks.language.updateLanguage).toHaveBeenCalledWith(WORKSPACE_ID, LANGUAGE_ID, {
      alias: "german",
    });
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.actions.stateMutation, WORKSPACE_ID);
    expect(lastAudit()).toMatchObject({
      action: "updated",
      targetType: "language",
      status: "success",
      organizationId: ORG_ID,
      targetId: LANGUAGE_ID,
      oldObject: row(),
      newObject: row({ alias: "german" }),
    });
  });

  test("delete passes the caller's visibility clause, answers 204 and audits the removed row (ENG-3282)", async () => {
    const response = await remove();

    expect(response.status).toBe(204);
    expect(mocks.getUserVisibleSurveyWhere).toHaveBeenCalledWith(USER_ID, ORG_ID);
    expect(mocks.language.deleteLanguage).toHaveBeenCalledWith(
      LANGUAGE_ID,
      WORKSPACE_ID,
      VISIBLE_SURVEY_WHERE
    );
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.actions.stateMutation, WORKSPACE_ID);
    expect(lastAudit()).toMatchObject({
      action: "deleted",
      targetType: "language",
      status: "success",
      organizationId: ORG_ID,
      targetId: LANGUAGE_ID,
      oldObject: row(),
    });
  });
});

describe("surveys using a language", () => {
  test("names only the surveys this caller may see (ENG-3282)", async () => {
    const response = await surveys();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual([{ name: "Onboarding" }, { name: "NPS" }]);
    expect(mocks.getUserVisibleSurveyWhere).toHaveBeenCalledWith(USER_ID, ORG_ID);
    expect(mocks.language.getSurveysUsingGivenLanguage).toHaveBeenCalledWith(
      LANGUAGE_ID,
      VISIBLE_SURVEY_WHERE
    );
  });

  test("spends no write budget", async () => {
    await surveys();
    expect(mocks.applyRateLimit).not.toHaveBeenCalledWith(
      rateLimitConfigs.actions.stateMutation,
      expect.anything()
    );
  });
});

describe("refusals", () => {
  test("a language the workspace already has is a 409 carrying the service's message", async () => {
    mocks.language.createLanguage.mockRejectedValue(
      new UniqueConstraintError("This workspace already has this language")
    );
    const response = await create({ code: "de", alias: null });

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe("This workspace already has this language");
    expect(lastAudit()).toMatchObject({ action: "created", status: "failure" });
  });

  test("a code outside the catalog is a 400 carrying the service's message", async () => {
    mocks.language.createLanguage.mockRejectedValue(new ValidationError("Unsupported language code: 'xx'"));
    const response = await create({ code: "xx", alias: null });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.detail).toBe("Unsupported language code: 'xx'");
    expect(body.invalid_params).toEqual([{ name: "code", reason: "Unsupported language code: 'xx'" }]);
    expect(lastAudit()).toMatchObject({ action: "created", status: "failure" });
  });

  test("a language surveys still use is a 409 whose message the page shows, audited as a failure", async () => {
    const message =
      "This language is still used by Onboarding and 1 survey you can't see. Remove the language from those surveys before deleting it.";
    mocks.language.deleteLanguage.mockRejectedValue(new OperationNotAllowedError(message));
    const response = await remove();

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe(message);
    expect(lastAudit()).toMatchObject({ action: "deleted", status: "failure", targetId: LANGUAGE_ID });
  });

  test("the workspace's default survey language is a 409", async () => {
    mocks.language.deleteLanguage.mockRejectedValue(
      new OperationNotAllowedError(
        "This language is the workspace's default survey language and cannot be removed"
      )
    );
    expect((await remove()).status).toBe(409);
  });

  test("a language deleted mid-request answers the same 403 as one the caller can't reach", async () => {
    mocks.language.updateLanguage.mockRejectedValue(new ResourceNotFoundError("Language", LANGUAGE_ID));
    expect((await update({ alias: "german" })).status).toBe(403);
  });

  test("a database failure is a 500 that relays nothing", async () => {
    mocks.language.createLanguage.mockRejectedValue(
      new DatabaseError('Unique constraint failed on the fields: ("workspaceId","code") db-7.internal')
    );
    const response = await create({ code: "de", alias: null });

    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("db-7.internal");
  });

  test.each([
    ["create", () => create({ code: "de", alias: null })],
    ["update", () => update({ alias: "german" })],
    ["delete", () => remove()],
  ])("%s answers 429 once the workspace's write budget is spent", async (_n, send) => {
    mocks.applyRateLimit.mockRejectedValue(new TooManyRequestsError("Rate limit exceeded", 30));

    expect((await send()).status).toBe(429);
    expect(mocks.language.createLanguage).not.toHaveBeenCalled();
    expect(mocks.language.updateLanguage).not.toHaveBeenCalled();
    expect(mocks.language.deleteLanguage).not.toHaveBeenCalled();
  });

  test.each([
    ["a code change, which is immutable", () => update({ code: "fr", alias: null })],
    ["an update without an alias", () => update({})],
    ["a create without a code", () => create({ alias: null })],
    ["a create with an empty code", () => create({ code: "", alias: null })],
    ["an over-long alias", () => create({ code: "de", alias: "a".repeat(256) })],
    ["an unknown field", () => create({ code: "de", alias: null, workspaceId: OTHER_WORKSPACE_ID })],
    ["a malformed workspace id", () => create({ code: "de", alias: null }, "not a cuid")],
    ["a malformed language id", () => remove("not a cuid")],
  ])("answers 400 for %s", async (_label, send) => {
    expect((await send()).status).toBe(400);
    expect(mocks.language.createLanguage).not.toHaveBeenCalled();
    expect(mocks.language.updateLanguage).not.toHaveBeenCalled();
    expect(mocks.language.deleteLanguage).not.toHaveBeenCalled();
  });
});

describe("GET /api/internal/languages?workspaceId=", () => {
  const list = (workspaceId = WORKSPACE_ID) =>
    LIST(new NextRequest(`http://localhost/api/internal/languages?workspaceId=${workspaceId}`), {
      params: Promise.resolve({}),
    });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
    mocks.can.mockResolvedValue(true);
    mocks.applyRateLimit.mockResolvedValue(undefined);
    mocks.getWorkspaceLanguages.mockResolvedValue([
      row(),
      row({ id: "cllang2222222222222222222", code: "fr" }),
    ]);
  });

  test("lists the workspace's languages for anyone who can read it, spending no write budget", async () => {
    const response = await list();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual([
      {
        id: LANGUAGE_ID,
        code: "de-DE",
        alias: null,
        createdAt: CREATED_AT.toISOString(),
        updatedAt: CREATED_AT.toISOString(),
      },
      {
        id: "cllang2222222222222222222",
        code: "fr",
        alias: null,
        createdAt: CREATED_AT.toISOString(),
        updatedAt: CREATED_AT.toISOString(),
      },
    ]);
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "workspace.read", {
      type: "workspace",
      id: WORKSPACE_ID,
    });
    expect(mocks.getWorkspaceLanguages).toHaveBeenCalledWith(WORKSPACE_ID);
    expect(
      mocks.applyRateLimit.mock.calls.filter(
        ([config]) => config.namespace !== rateLimitConfigs.api.internal.namespace
      )
    ).toEqual([]);
  });

  test("answers 401 without a session, and a workspace the user can't read like a deleted one", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect((await list()).status).toBe(401);

    mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
    mocks.can.mockResolvedValue(false);
    const denied = await list(OTHER_WORKSPACE_ID);
    mocks.can.mockResolvedValue(true);
    mocks.getWorkspaceLanguages.mockRejectedValue(
      new ResourceNotFoundError("Workspace not found", WORKSPACE_ID)
    );
    const deleted = await list();

    expect(denied.status).toBe(403);
    expect(deleted.status).toBe(403);
  });
});
