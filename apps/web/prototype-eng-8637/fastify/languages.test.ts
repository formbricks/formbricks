// PROTOTYPE (ENG-8637), throwaway. In-process test, Fastify: `app.inject()` returns a light-my-request response (statusCode, headers object, `.json()`), not a Web Response.
import { afterAll, describe, expect, test } from "vitest";
import { AuthorizationError } from "@formbricks/types/errors";
import { BASE_URL, ORG_ID, SAME_ORIGIN, USER_ID, WORKSPACE_ID, mocks } from "../shared/test-mocks";
import { buildApp } from "./app";

const app = buildApp();
afterAll(() => app.close());

// Both variants run the same cases: the adapter route and the native route.
const variants = [
  ["adapter", "/api/internal/languages"],
  ["native", "/api/internal/languages-native"],
] as const;

describe.each(variants)("languages (Fastify, %s)", (variant, path) => {
  const url = (workspaceId = WORKSPACE_ID) => `${path}?workspaceId=${workspaceId}`;
  const list = (workspaceId?: string) =>
    app.inject({ method: "GET", url: url(workspaceId), headers: SAME_ORIGIN });
  const create = (body: unknown, headers: Record<string, string> = SAME_ORIGIN) =>
    app.inject({
      method: "POST",
      url: url(),
      headers: { "content-type": "application/json", ...headers },
      payload: JSON.stringify(body),
    });

  test("lists the workspace languages for a session with workspace.manage", async () => {
    const response = await list();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ data: [{ code: "de-DE" }] });
    expect(mocks.assertCan).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "workspace.manage", {
      type: "workspace",
      id: WORKSPACE_ID,
    });
    expect(mocks.getWorkspaceLanguages).toHaveBeenCalledWith(WORKSPACE_ID);
  });

  test("answers 403 problem+json to a list without workspace.manage, and reads no language", async () => {
    // `workspace.read` alone (`can` stays true) is not enough.
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));
    const response = await list();
    expect(response.statusCode).toBe(403);
    expect(response.headers["content-type"]).toContain("application/problem+json");
    expect(response.json()).toMatchObject({ status: 403, code: "forbidden", title: "Forbidden" });
    expect(mocks.assertCan).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "workspace.manage", {
      type: "workspace",
      id: WORKSPACE_ID,
    });
    expect(mocks.getWorkspaceLanguages).not.toHaveBeenCalled();
  });

  test("creates a language: 201, Location, audit entry queued", async () => {
    const response = await create({ code: "de", alias: null });
    expect(response.statusCode).toBe(201);
    expect(response.headers.location).toMatch(/^\/api\/internal\/languages\//);
    // The native variant has no audit log: the wrapper owns it (see native.ts).
    if (variant === "adapter") {
      expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
        expect.objectContaining({ action: "created", status: "success", organizationId: ORG_ID })
      );
    }
  });

  test("answers 401 problem+json to a list without a session, and reads no language", async () => {
    mocks.getSession.mockResolvedValue(null);
    const response = await list();
    expect(response.statusCode).toBe(401);
    expect(response.headers["content-type"]).toContain("application/problem+json");
    expect(response.json()).toMatchObject({ status: 401, detail: "Session required" });
    expect(mocks.assertCan).not.toHaveBeenCalled();
    expect(mocks.getWorkspaceLanguages).not.toHaveBeenCalled();
  });

  test("answers 403 when the caller lacks workspace.manage, and writes nothing", async () => {
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));
    const response = await create({ code: "de", alias: null });
    expect(response.statusCode).toBe(403);
    expect(mocks.language.createLanguage).not.toHaveBeenCalled();
  });

  test("answers 400 with invalid_params for a bad query and a bad body", async () => {
    const badQuery = await list("not-an-id!");
    expect(badQuery.statusCode).toBe(400);
    expect(badQuery.json().invalid_params[0].name).toBe("workspaceId");

    const badBody = await create({ code: "", alias: null, extra: 1 });
    expect(badBody.statusCode).toBe(400);
    expect(badBody.json().invalid_params.length).toBeGreaterThan(0);
  });

  // The native variant has no cross-origin check: the wrapper owns it (see native.ts).
  test.skipIf(variant === "native")("refuses a cross-site write with 403", async () => {
    const response = await create({ code: "de", alias: null }, { "sec-fetch-site": "cross-site" });
    expect(response.statusCode).toBe(403);
    expect(mocks.language.createLanguage).not.toHaveBeenCalled();
  });
});
