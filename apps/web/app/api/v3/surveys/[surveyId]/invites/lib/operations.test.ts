import {
  INVITE_ID,
  SURVEY_ID,
  ctx,
  grant,
  invite,
  json,
  requireV3WorkspaceAccess,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  deleteSurveyInvite,
  revokeSurveyInvite,
  updateSurveyInvite,
} from "@/modules/survey-invites/lib/changes";
import { listSurveyInvites } from "@/modules/survey-invites/lib/list";
import {
  createSurveyInvites,
  getSurveyInvite,
  getSurveyInviteSurvey,
} from "@/modules/survey-invites/lib/service";
import {
  createV3SurveyInvites,
  deleteV3SurveyInvite,
  getV3SurveyInvite,
  listV3SurveyInvites,
  revokeV3SurveyInvite,
  updateV3SurveyInvite,
} from "./operations";

describe("who may act on a survey's invites", () => {
  const operations = {
    list: () => listV3SurveyInvites({ surveyId: SURVEY_ID, searchParams: new URLSearchParams(), ...ctx() }),
    get: () => getV3SurveyInvite({ surveyId: SURVEY_ID, inviteId: INVITE_ID, ...ctx() }),
    create: () => createV3SurveyInvites({ surveyId: SURVEY_ID, body: { invites: [{}] } as never, ...ctx() }),
    update: () => updateV3SurveyInvite({ surveyId: SURVEY_ID, inviteId: INVITE_ID, body: {}, ...ctx() }),
    revoke: () => revokeV3SurveyInvite({ surveyId: SURVEY_ID, inviteId: INVITE_ID, ...ctx() }),
    delete: () => deleteV3SurveyInvite({ surveyId: SURVEY_ID, inviteId: INVITE_ID, ...ctx() }),
  };

  test.each(Object.entries(operations))("%s answers 403 for a survey that doesn't exist", async (_, run) => {
    vi.mocked(getSurveyInviteSurvey).mockResolvedValue(null);

    expect((await run()).status).toBe(403);
    expect(requireV3WorkspaceAccess).not.toHaveBeenCalled();
  });

  test.each([
    ["list", operations.list],
    ["get", operations.get],
  ])("%s answers 403 when the caller can't read the survey's responses", async (_, run) => {
    grant("workspace.read", "workspace.write", "survey.write");

    expect((await run()).status).toBe(403);
    expect(listSurveyInvites).not.toHaveBeenCalled();
    expect(getSurveyInvite).not.toHaveBeenCalled();
  });

  test.each([
    ["create", operations.create],
    ["update", operations.update],
    ["revoke", operations.revoke],
    ["delete", operations.delete],
  ])("%s answers 403 to a caller who can read but not write the survey", async (_, run) => {
    grant("workspace.read", "workspace.write", "survey.response_read");

    expect((await run()).status).toBe(403);
    expect(createSurveyInvites).not.toHaveBeenCalled();
    expect(updateSurveyInvite).not.toHaveBeenCalled();
    expect(revokeSurveyInvite).not.toHaveBeenCalled();
    expect(deleteSurveyInvite).not.toHaveBeenCalled();
  });

  test("a write needs write on the workspace, not only on the survey", async () => {
    grant("workspace.read", "survey.response_read", "survey.write");

    expect((await operations.create()).status).toBe(403);
    expect(createSurveyInvites).not.toHaveBeenCalled();
  });

  test.each(Object.entries(operations))("%s answers 500 when a read fails unexpectedly", async (_, run) => {
    vi.mocked(getSurveyInviteSurvey).mockRejectedValue(new Error("connection reset"));

    expect((await run()).status).toBe(500);
  });
});

describe("listV3SurveyInvites", () => {
  const list = (query = "") =>
    listV3SurveyInvites({ surveyId: SURVEY_ID, searchParams: new URLSearchParams(query), ...ctx() });

  beforeEach(() => {
    vi.mocked(listSurveyInvites).mockResolvedValue({ rows: [invite()], totalCount: null });
  });

  test("returns the page with links, uncached, for a caller who can edit the survey", async () => {
    const response = await list();

    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await json(response)).toEqual({
      status: 200,
      body: {
        data: [expect.objectContaining({ id: INVITE_ID, link: "https://surveys.example.com/i/token-1" })],
        meta: { limit: 50, nextCursor: null, totalCount: null },
      },
    });
  });

  test.each([
    ["workspace", ["workspace.read", "survey.response_read", "survey.write"]],
    ["survey", ["workspace.read", "workspace.write", "survey.response_read"]],
  ])("a caller who can't write the %s gets every invite with link: null", async (_, actions) => {
    grant(...actions);

    const { body } = await json(await list());

    expect(body.data).toEqual([
      expect.objectContaining({ id: INVITE_ID, externalReference: "crm-1", link: null }),
    ]);
  });

  test("a full page carries a cursor for the next one, and the total when it was asked for", async () => {
    vi.mocked(listSurveyInvites).mockResolvedValue({
      rows: [invite({ id: "clinvitea0000000000000000" }), invite({ id: "clinviteb0000000000000000" })],
      totalCount: 7,
    });

    const { body } = await json(await list("limit=1&includeTotalCount=true"));

    expect((body.data as { id: string }[]).map((row) => row.id)).toEqual(["clinvitea0000000000000000"]);
    expect(body.meta).toEqual({ limit: 1, nextCursor: expect.any(String), totalCount: 7 });
    expect(listSurveyInvites).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 1, includeTotalCount: true })
    );
  });

  test("sorts oldest first only when asked", async () => {
    await list("sortBy=createdAt");
    await list();

    expect(vi.mocked(listSurveyInvites).mock.calls.map(([args]) => args.direction)).toEqual(["asc", "desc"]);
  });

  test("answers 400 for a malformed query and 422 for one over a limit", async () => {
    const references = Array.from({ length: 101 }, (_, i) => `filter[externalReference][in]=r${i}`).join("&");

    expect(await json(await list("limit=0"))).toMatchObject({
      status: 400,
      body: { invalid_params: [expect.objectContaining({ name: "limit" })] },
    });
    expect(await json(await list(references))).toMatchObject({
      status: 422,
      body: { invalid_params: [expect.objectContaining({ code: "limit_exceeded" })] },
    });
    expect(listSurveyInvites).not.toHaveBeenCalled();
  });

  test("a caller who can't see the survey gets 403 for a malformed query, not the 400 that would confirm it", async () => {
    grant();

    expect((await list("limit=0")).status).toBe(403);
  });
});

describe("getV3SurveyInvite", () => {
  const get = () => getV3SurveyInvite({ surveyId: SURVEY_ID, inviteId: INVITE_ID, ...ctx() });

  test("returns the invite of this survey, uncached", async () => {
    vi.mocked(getSurveyInvite).mockResolvedValue(invite());

    const response = await get();

    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await json(response)).toMatchObject({
      status: 200,
      body: { data: { id: INVITE_ID, status: "created" } },
    });
    expect(getSurveyInvite).toHaveBeenCalledWith(SURVEY_ID, INVITE_ID);
  });

  test("an unknown invite, or one of another survey, answers the same 403 as an unseen survey", async () => {
    vi.mocked(getSurveyInvite).mockResolvedValue(null);

    expect((await get()).status).toBe(403);
  });
});
