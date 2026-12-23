import { beforeEach, describe, expect, test, vi } from "vitest";
import { ResponseAlreadyFinishedError } from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { updateResponseWithQuotaEvaluation } from "@/app/api/v1/client/[workspaceId]/responses/[responseId]/lib/response";
import { answerClientResponseUpdate } from "@/app/api/v1/client/[workspaceId]/responses/[responseId]/lib/update-answer";
import { getContact } from "@/app/api/v2/client/[workspaceId]/responses/lib/contact";
import type { TResponseInputV2 } from "@/app/api/v2/client/[workspaceId]/responses/types/response";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import {
  checkSurveyInviteCreate,
  checkSurveyInviteUpdate,
  continueSurveyInviteResponse,
  getSurveyInviteResponseContactId,
  surveyInviteRefusalResponse,
} from "./client-responses";
import type { TSurveyInviteAccess } from "./gate";
import { type TSurveyInviteForLink, findSurveyInviteByToken, repairSurveyInviteCompletedAt } from "./link";
import { SurveyInviteWriteRefusedError } from "./response-writes";

vi.mock("@/app/api/v1/client/[workspaceId]/responses/[responseId]/lib/response", () => ({
  updateResponseWithQuotaEvaluation: vi.fn(),
}));
vi.mock("@/app/api/v1/client/[workspaceId]/responses/[responseId]/lib/update-answer", () => ({
  answerClientResponseUpdate: vi.fn(),
}));
vi.mock("@/app/api/v2/client/[workspaceId]/responses/lib/contact", () => ({ getContact: vi.fn() }));
vi.mock("@/lib/utils/helper", () => ({ getOrganizationIdFromWorkspaceId: vi.fn() }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsContactsEnabled: vi.fn() }));
vi.mock("@/modules/survey-invites/lib/link", () => ({
  findSurveyInviteByToken: vi.fn(),
  repairSurveyInviteCompletedAt: vi.fn(),
}));

/**
 * The public response calls with an `inviteToken` (spec 5.1, ADR 0094): the gate's decision for a create or
 * an update, and what each refusal answers in the client API's format.
 */

const TOKEN = "Q8xT2mVb7LpZ4nRc9KdWfA";
const workspaceId = "workspace00000000000001";

const survey = {
  id: "survey0000000000000001",
  workspaceId,
  type: "link" as const,
  status: "inProgress" as const,
  archivedAt: null,
};

const invite = (overrides: Partial<TSurveyInviteForLink> = {}): TSurveyInviteForLink => ({
  id: "invite0000000000000001",
  surveyId: survey.id,
  workspaceId,
  embeddedData: {},
  contactId: null,
  distributionId: null,
  expiresAt: null,
  openedAt: null,
  startedAt: null,
  completedAt: null,
  revokedAt: null,
  response: null,
  ...overrides,
});

const answer = async (response: Response) => ({ status: response.status, body: await response.json() });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("surveyInviteRefusalResponse", () => {
  test.each<[Exclude<TSurveyInviteAccess, { decision: "allow" }>, number, string]>([
    [{ decision: "invalid" }, 404, "Survey invite not found"],
    [
      { decision: "bad_request", reason: "identity_with_token" },
      400,
      "An invite token can't be sent with a contact, a userId or a single-use ID",
    ],
    [{ decision: "bad_request", reason: "other_survey" }, 400, "The invite token belongs to another survey"],
    [
      { decision: "forbidden", reason: "token_required" },
      403,
      "This response belongs to a survey invite: send its token",
    ],
    [{ decision: "survey_unavailable" }, 403, "Survey is not accepting submissions"],
    [{ decision: "survey_closed" }, 403, "Survey is not accepting submissions"],
    [{ decision: "invite_closed", status: "expired" }, 403, "This survey invite can't be answered any more"],
  ])("answers %j with %i and its message, readable cross-origin", async (access, status, message) => {
    const response = surveyInviteRefusalResponse(access);

    expect(await answer(response)).toMatchObject({ status, body: { message } });
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  test("a closed survey's refusal carries the code the survey shows its closed message for", async () => {
    const { body } = await answer(surveyInviteRefusalResponse({ decision: "survey_closed" }));
    expect(body.details).toEqual({ code: "survey_closed" });
  });

  test("answers a finished response the way any write to a finished response is answered", async () => {
    expect(await answer(surveyInviteRefusalResponse({ decision: "response_finished" }))).toMatchObject({
      status: 400,
      body: { message: "Response is already finished", details: { code: "response_already_finished" } },
    });
  });
});

describe("checkSurveyInviteCreate", () => {
  const create = (carriesIdentity = false, over: { survey?: typeof survey } = {}) =>
    checkSurveyInviteCreate({ token: TOKEN, survey: over.survey ?? survey, workspaceId, carriesIdentity });

  test("refuses a token sent with a contact, a userId or a single-use ID, without looking the token up", async () => {
    const result = await create(true);

    expect("response" in result && (await answer(result.response)).status).toBe(400);
    expect(findSurveyInviteByToken).not.toHaveBeenCalled();
  });

  test("refuses a token that names no invite with a 404", async () => {
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(null);

    const result = await create();

    expect("response" in result && (await answer(result.response)).status).toBe(404);
  });

  test("refuses a token of another survey with a 400", async () => {
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(invite({ surveyId: "survey0000000000000002" }));

    const result = await create();

    expect("response" in result && (await answer(result.response)).body.message).toBe(
      "The invite token belongs to another survey"
    );
  });

  test("ties a create to a live invite, also for a survey loaded without archivedAt", async () => {
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(invite());
    const { archivedAt: _archivedAt, ...withoutArchivedAt } = survey;

    expect(await create(false, { survey: withoutArchivedAt as typeof survey })).toEqual({
      invite: invite(),
      continuesResponseId: undefined,
    });
  });

  test("continues the invite's unfinished response", async () => {
    const withResponse = invite({ startedAt: new Date(), response: { id: "response1", finished: false } });
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(withResponse);

    expect(await create()).toEqual({ invite: withResponse, continuesResponseId: "response1" });
  });

  test("refuses an invite whose response is finished, and writes its missing completedAt", async () => {
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(
      invite({ startedAt: new Date(), response: { id: "response1", finished: true } })
    );

    const result = await create();

    expect("response" in result && (await answer(result.response)).status).toBe(403);
    expect(repairSurveyInviteCompletedAt).toHaveBeenCalledWith("invite0000000000000001");
  });

  test("refuses a revoked invite without a repair", async () => {
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(invite({ revokedAt: new Date() }));

    const result = await create();

    expect("response" in result && (await answer(result.response)).status).toBe(403);
    expect(repairSurveyInviteCompletedAt).not.toHaveBeenCalled();
  });
});

describe("checkSurveyInviteUpdate", () => {
  const update = (responseId = "response1") =>
    checkSurveyInviteUpdate({ token: TOKEN, survey, responseId, workspaceId });

  test("lets the invite's own response be updated with its token", async () => {
    const owner = invite({ startedAt: new Date(), response: { id: "response1", finished: false } });
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(owner);

    expect(await update()).toEqual({ invite: owner });
  });

  test("refuses a token whose invite has another response with a 403", async () => {
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(
      invite({ startedAt: new Date(), response: { id: "response2", finished: false } })
    );

    const result = await update();

    expect("response" in result && (await answer(result.response)).status).toBe(403);
  });

  test("refuses a token that names no invite with a 404", async () => {
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(null);

    const result = await update();

    expect("response" in result && (await answer(result.response)).status).toBe(404);
  });

  test("refuses an update once the invite is revoked", async () => {
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(
      invite({ revokedAt: new Date(), response: { id: "response1", finished: false } })
    );

    const result = await update();

    expect("response" in result && (await answer(result.response)).body.message).toBe(
      "This survey invite can't be answered any more"
    );
  });
});

describe("getSurveyInviteResponseContactId", () => {
  beforeEach(() => {
    vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue("org1");
    vi.mocked(getIsContactsEnabled).mockResolvedValue(true);
    vi.mocked(getContact).mockResolvedValue({ id: "contact1" } as Awaited<ReturnType<typeof getContact>>);
  });

  test("gives the response the invite's contact", async () => {
    expect(await getSurveyInviteResponseContactId({ contactId: "contact1" }, workspaceId)).toBe("contact1");
  });

  test("gives none for an invite without a contact, without asking for the licence", async () => {
    expect(await getSurveyInviteResponseContactId({ contactId: null }, workspaceId)).toBeNull();
    expect(getIsContactsEnabled).not.toHaveBeenCalled();
  });

  test("gives none while the organization has no contacts licence", async () => {
    vi.mocked(getIsContactsEnabled).mockResolvedValue(false);

    expect(await getSurveyInviteResponseContactId({ contactId: "contact1" }, workspaceId)).toBeNull();
  });

  test("gives none once the contact left the workspace's directory", async () => {
    vi.mocked(getContact).mockResolvedValue(null);

    expect(await getSurveyInviteResponseContactId({ contactId: "contact1" }, workspaceId)).toBeNull();
  });
});

describe("continueSurveyInviteResponse", () => {
  const input = {
    finished: false,
    data: { q1: "yes", plan: "hacked" },
    ttc: { q1: 100 },
  } as unknown as TResponseInputV2;

  const continueResponse = () =>
    continueSurveyInviteResponse({
      responseId: "response1",
      workspaceId,
      survey: survey as unknown as TSurvey,
      invite: { id: "invite0000000000000001" },
      input,
      ingestFlags: [
        { key: "plan", reason: "truncated" },
        { key: "ref", reason: "truncated" },
      ],
      heldKeys: new Set(["plan"]),
    });

  test("merges the answers in as an update, without the values of the fields the invite holds", async () => {
    const updated = { id: "response1", quotaFull: undefined } as unknown as Awaited<
      ReturnType<typeof updateResponseWithQuotaEvaluation>
    >;
    vi.mocked(updateResponseWithQuotaEvaluation).mockResolvedValue(updated);
    vi.mocked(answerClientResponseUpdate).mockResolvedValue(Response.json({ data: { id: "response1" } }));

    const response = await continueResponse();

    expect(await answer(response)).toEqual({ status: 200, body: { data: { id: "response1" } } });
    const write = vi.mocked(updateResponseWithQuotaEvaluation).mock.calls[0][0];
    expect(write.responseId).toBe("response1");
    expect(write.responseInput.data).toEqual({ q1: "yes" });
    expect(write.ingestFlags).toEqual([{ key: "ref", reason: "truncated" }]);
    // The route's survey goes along, so quota evaluation doesn't read it again (ENG-7972).
    expect(write.loadedSurvey).toBe(survey);
    expect(write.surveyInvite?.inviteId).toBe("invite0000000000000001");
  });

  test("answers the gate's refusal when the invite changed under the write's lock", async () => {
    vi.mocked(updateResponseWithQuotaEvaluation).mockRejectedValue(
      new SurveyInviteWriteRefusedError({ decision: "invite_closed", status: "revoked" })
    );

    expect((await answer(await continueResponse())).status).toBe(403);
  });

  test("answers a response finished meanwhile as finished", async () => {
    vi.mocked(updateResponseWithQuotaEvaluation).mockRejectedValue(
      new ResponseAlreadyFinishedError("response1")
    );

    expect(await answer(await continueResponse())).toMatchObject({
      status: 400,
      body: { details: { code: "response_already_finished" } },
    });
  });

  test("lets any other error through", async () => {
    const failure = new Error("database down");
    vi.mocked(updateResponseWithQuotaEvaluation).mockRejectedValue(failure);

    await expect(continueResponse()).rejects.toBe(failure);
  });
});
