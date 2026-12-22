import { beforeEach, describe, expect, test, vi } from "vitest";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import {
  type TSurveyInviteForLink,
  findSurveyInviteByToken,
  getSurveyInviteLinkDistribution,
  repairSurveyInviteCompletedAt,
} from "@/modules/survey-invites/lib/link";
import { type TLinkSurvey, getSurveyWithMetadata } from "@/modules/survey/link/lib/data";
import { getSurveyInviteLink, getSurveyInvitePageLink } from "./invite-link";

vi.mock("@/modules/survey-invites/lib/link", () => ({
  findSurveyInviteByToken: vi.fn(),
  getSurveyInviteLinkDistribution: vi.fn(),
  repairSurveyInviteCompletedAt: vi.fn(),
}));
vi.mock("@/modules/survey/link/lib/data", () => ({ getSurveyWithMetadata: vi.fn() }));

/**
 * What an invite link may show right now (spec 5.1, "What a link shows"): the `/i/` page and the open call
 * both resolve the link here, so they run the same checks.
 */

const TOKEN = "Q8xT2mVb7LpZ4nRc9KdWfA";

const invite = (overrides: Partial<TSurveyInviteForLink> = {}): TSurveyInviteForLink => ({
  id: "invite0000000000000001",
  surveyId: "survey0000000000000001",
  workspaceId: "workspace00000000000001",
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

const survey = {
  id: "survey0000000000000001",
  workspaceId: "workspace00000000000001",
  type: "link",
  status: "inProgress",
  archivedAt: null,
} as unknown as TLinkSurvey;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSurveyInviteLinkDistribution).mockResolvedValue({
    status: "active",
    recaptcha: null,
    metadata: {},
  });
});

describe("getSurveyInviteLink", () => {
  test("shows the survey of a live invite", async () => {
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(invite());
    vi.mocked(getSurveyWithMetadata).mockResolvedValue(survey);

    expect(await getSurveyInviteLink(TOKEN, "invite_open")).toEqual({
      invite: invite(),
      survey: { ...survey, recaptcha: null, metadata: {} },
      access: { decision: "allow" },
    });
  });

  test("shows the paused screen for an invite whose Link is paused, and scheduled for a draft one", async () => {
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(invite({ distributionId: "link1" }));
    vi.mocked(getSurveyWithMetadata).mockResolvedValue(survey);
    vi.mocked(getSurveyInviteLinkDistribution).mockResolvedValueOnce({
      status: "paused",
      recaptcha: null,
      metadata: {},
    });

    expect((await getSurveyInviteLink(TOKEN, "invite_page")).access).toEqual({
      decision: "link_inactive",
      isScheduled: false,
    });
    expect(getSurveyInviteLinkDistribution).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: survey.id, distributionId: "link1" })
    );

    vi.mocked(getSurveyInviteLinkDistribution).mockResolvedValueOnce({
      status: "draft",
      recaptcha: null,
      metadata: {},
    });
    expect((await getSurveyInviteLink(TOKEN, "invite_page")).access).toEqual({
      decision: "link_inactive",
      isScheduled: true,
    });
  });

  test("answers an unknown token as invalid, without loading any survey", async () => {
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(null);

    expect(await getSurveyInviteLink(TOKEN, "invite_open")).toEqual({
      invite: null,
      survey: null,
      access: { decision: "invalid" },
    });
    expect(getSurveyWithMetadata).not.toHaveBeenCalled();
    expect(getSurveyInviteLinkDistribution).not.toHaveBeenCalled();
  });

  test("answers an invite whose survey is gone as unavailable", async () => {
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(invite());
    vi.mocked(getSurveyWithMetadata).mockRejectedValue(new ResourceNotFoundError("Survey", "survey1"));

    expect(await getSurveyInviteLink(TOKEN, "invite_open")).toMatchObject({
      survey: null,
      access: { decision: "survey_unavailable" },
    });
  });

  test("lets any other failure to load the survey through", async () => {
    const failure = new DatabaseError("down");
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(invite());
    vi.mocked(getSurveyWithMetadata).mockRejectedValue(failure);

    await expect(getSurveyInviteLink(TOKEN, "invite_open")).rejects.toBe(failure);
  });

  test("reads a finished response with an empty completedAt as completed, and writes completedAt", async () => {
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(
      invite({ startedAt: new Date(), response: { id: "response1", finished: true } })
    );
    vi.mocked(getSurveyWithMetadata).mockResolvedValue(survey);

    const link = await getSurveyInviteLink(TOKEN, "invite_open");

    expect(link.access).toEqual({ decision: "invite_closed", status: "completed", repairCompletedAt: true });
    expect(repairSurveyInviteCompletedAt).toHaveBeenCalledWith("invite0000000000000001");
  });

  test("never writes on a revoked invite", async () => {
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(invite({ revokedAt: new Date() }));
    vi.mocked(getSurveyWithMetadata).mockResolvedValue(survey);

    expect((await getSurveyInviteLink(TOKEN, "invite_open")).access).toEqual({
      decision: "invite_closed",
      status: "revoked",
    });
    expect(repairSurveyInviteCompletedAt).not.toHaveBeenCalled();
  });
});

describe("getSurveyInvitePageLink", () => {
  test("counts the page's lookup as the invite page's", async () => {
    vi.mocked(findSurveyInviteByToken).mockResolvedValue(null);

    await getSurveyInvitePageLink(TOKEN);

    expect(findSurveyInviteByToken).toHaveBeenCalledWith(TOKEN, "invite_page");
  });
});
