// PROTOTYPE (ENG-8637), throwaway. In-process test, second Next app: exactly today's shape (NextRequest in, Response out).
import { NextRequest } from "next/server";
import { describe, expect, test } from "vitest";
import { AuthorizationError } from "@formbricks/types/errors";
import { BASE_URL, ORG_ID, SAME_ORIGIN, USER_ID, WORKSPACE_ID, mocks } from "../shared/test-mocks";
import { GET, POST } from "./app/api/internal/languages/route";

const noProps = { params: Promise.resolve({}) } as never;
const url = (workspaceId = WORKSPACE_ID) => `${BASE_URL}?workspaceId=${workspaceId}`;

const list = (workspaceId?: string) =>
  GET(new NextRequest(url(workspaceId), { headers: SAME_ORIGIN }), noProps);
const create = (body: unknown, headers: Record<string, string> = SAME_ORIGIN) =>
  POST(
    new NextRequest(url(), {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    noProps
  );

describe("languages (second Next app)", () => {
  test("lists the workspace languages for a session with workspace.manage", async () => {
    const response = await list();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: [{ code: "de-DE" }] });
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "workspace.manage", {
      type: "workspace",
      id: WORKSPACE_ID,
    });
    expect(mocks.getWorkspaceLanguages).toHaveBeenCalledWith(WORKSPACE_ID);
  });

  test("answers 403 problem+json to a list with workspace.read but not workspace.manage, and reads nothing", async () => {
    mocks.can.mockImplementation(async (_actor, action: string) => action !== "workspace.manage");
    const response = await list();
    expect(response.status).toBe(403);
    expect(response.headers.get("content-type")).toContain("application/problem+json");
    expect(await response.json()).toMatchObject({ status: 403, code: "forbidden" });
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "workspace.manage", {
      type: "workspace",
      id: WORKSPACE_ID,
    });
    expect(mocks.getWorkspaceLanguages).not.toHaveBeenCalled();
  });

  test("creates a language: 201, Location, audit entry queued", async () => {
    const response = await create({ code: "de", alias: null });
    expect(response.status).toBe(201);
    expect(response.headers.get("location")).toMatch(/^\/api\/internal\/languages\//);
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "created", status: "success", organizationId: ORG_ID })
    );
  });

  test("answers 401 problem+json to a list without a session, and checks and reads nothing", async () => {
    mocks.getSession.mockResolvedValue(null);
    const response = await list();
    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toContain("application/problem+json");
    expect(await response.json()).toMatchObject({ status: 401, detail: "Session required" });
    expect(mocks.can).not.toHaveBeenCalled();
    expect(mocks.getWorkspaceLanguages).not.toHaveBeenCalled();
  });

  test("answers 403 when the caller lacks workspace.manage, and writes nothing", async () => {
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));
    const response = await create({ code: "de", alias: null });
    expect(response.status).toBe(403);
    expect(mocks.language.createLanguage).not.toHaveBeenCalled();
  });

  test("answers 400 with invalid_params for a bad query and a bad body", async () => {
    const badQuery = await list("not-an-id!");
    expect(badQuery.status).toBe(400);
    expect((await badQuery.json()).invalid_params[0].name).toBe("workspaceId");

    const badBody = await create({ code: "", alias: null, extra: 1 });
    expect(badBody.status).toBe(400);
    expect((await badBody.json()).invalid_params.length).toBeGreaterThan(0);
  });

  test("refuses a cross-site write with 403", async () => {
    const response = await create({ code: "de", alias: null }, { "sec-fetch-site": "cross-site" });
    expect(response.status).toBe(403);
    expect(mocks.language.createLanguage).not.toHaveBeenCalled();
  });
});
