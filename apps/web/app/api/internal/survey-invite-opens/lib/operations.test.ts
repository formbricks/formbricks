import { beforeEach, describe, expect, test, vi } from "vitest";
import { getContinuedResponse } from "@/modules/finish-later/lib/continued-response";
import { recordSurveyInviteOpen } from "@/modules/survey-invites/lib/link";
import { getSurveyInviteLink } from "@/modules/survey/link/lib/invite-link";
import { getLinkSurveyCustomCss } from "@/modules/survey/link/lib/respondent-custom-css";
import { openSurveyInviteOperation } from "./operations";

/**
 * What the open call decides and hands the browser. The gate (`getSurveyInviteLink`), the open write and
 * the reads behind them are mocked; which link the gate allows and the write's row are
 * `survey-invite-opens.integration.test.ts`'s subject, against real Postgres.
 */

vi.mock("server-only", () => ({}));
vi.mock("@/modules/survey/link/lib/invite-link", () => ({ getSurveyInviteLink: vi.fn() }));
vi.mock("@/modules/finish-later/lib/continued-response", () => ({ getContinuedResponse: vi.fn() }));
vi.mock("@/modules/survey-invites/lib/link", () => ({
  recordSurveyInviteOpen: vi.fn(),
  // Matching values to the survey's fields is the link module's own subject; here every value matches.
  resolveSurveyInviteEmbeddedData: (_survey: unknown, embeddedData: Record<string, unknown>) => ({
    data: { ...embeddedData },
    flags: [],
    heldKeys: new Set(Object.keys(embeddedData)),
  }),
}));
// Which fields the survey's logic or recall reads is `field-use`'s subject; here it is `plan` alone.
vi.mock("@/modules/survey/lib/field-use", () => ({ getBrowserReadStorageKeys: () => new Set(["plan"]) }));
vi.mock("@/modules/survey/link/lib/workspace", () => ({
  getWorkspaceContextForLinkSurvey: vi.fn(() =>
    Promise.resolve({
      customCss: null,
      workspace: { styling: { allowStyleOverwrite: true } },
    })
  ),
}));
vi.mock("@/modules/survey/link/lib/respondent-custom-css", () => ({
  getLinkSurveyCustomCss: vi.fn(),
  omitCustomCssSource: (survey: Record<string, unknown>) => ({ ...survey, customCss: null }),
}));

const TOKEN = "abcdefghijklmnopqrstuv";
const SURVEY = {
  id: "clsurvey0000000000000000a",
  workspaceId: "clworkspace0000000000000a",
  pin: "1234",
  customCss: { source: "body { color: red }" },
};
const INVITE = { id: "clinvite00000000000000000", embeddedData: { plan: "pro" }, response: null };

const allow = (overrides: Record<string, unknown> = {}) =>
  vi.mocked(getSurveyInviteLink).mockResolvedValue({
    invite: INVITE,
    survey: SURVEY,
    access: { decision: "allow" },
    ...overrides,
  } as never);

const open = async () => {
  const response = await openSurveyInviteOperation({
    body: { token: TOKEN },
    requestId: "req_1",
    instance: "/api/internal/survey-invite-opens",
  });
  return { status: response.status, body: await response.json() };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(recordSurveyInviteOpen).mockResolvedValue({ embeddedData: { plan: "pro" } });
  vi.mocked(getLinkSurveyCustomCss).mockResolvedValue(undefined);
});

describe("openSurveyInviteOperation", () => {
  test.each([
    ["the gate refuses the link", { access: { decision: "invite_closed" } }],
    ["the token names no invite", { invite: null, access: { decision: "allow" } }],
    ["the invite's survey is gone", { survey: null, access: { decision: "allow" } }],
  ])("answers 404 and opens nothing when %s", async (_, link) => {
    allow(link);

    const { status, body } = await open();

    expect(status).toBe(404);
    expect(body.detail).not.toContain(TOKEN);
    expect(recordSurveyInviteOpen).not.toHaveBeenCalled();
  });

  test("answers 404 when the invite is gone by the time it is opened", async () => {
    allow();
    vi.mocked(recordSurveyInviteOpen).mockResolvedValue(null);

    expect((await open()).status).toBe(404);
  });

  test("opens the invite and returns its survey without the PIN or the custom CSS source", async () => {
    allow();

    const { status, body } = await open();

    expect(status).toBe(200);
    expect(recordSurveyInviteOpen).toHaveBeenCalledWith(INVITE.id);
    expect(body.data.survey).toMatchObject({ id: SURVEY.id, pin: null, customCss: null });
    expect(body.data).not.toHaveProperty("customCss");
    expect(body.data).not.toHaveProperty("continuedResponse");
  });

  test("returns only the Embedded Data the browser reads, as the opening write left it", async () => {
    allow();
    vi.mocked(recordSurveyInviteOpen).mockResolvedValue({ embeddedData: { plan: "team", discount: 40 } });

    const { body } = await open();

    expect(body.data.embeddedData).toEqual({ plan: "team" });
  });

  test("returns the compiled custom CSS when the survey has some", async () => {
    allow();
    vi.mocked(getLinkSurveyCustomCss).mockResolvedValue({ css: ".fb { color: red }" } as never);

    const { body } = await open();

    expect(body.data.customCss).toEqual({ css: ".fb { color: red }" });
  });

  test("an unfinished invite continues its response; a finished or missing one returns none", async () => {
    allow({ invite: { ...INVITE, response: { id: "clresponse000000000000000" } } });
    vi.mocked(getContinuedResponse).mockResolvedValueOnce({
      continuedResponse: { id: "clresponse000000000000000" },
      embeddedData: {},
    } as never);
    vi.mocked(getContinuedResponse).mockResolvedValueOnce(null);

    expect((await open()).body.data.continuedResponse).toEqual({ id: "clresponse000000000000000" });
    expect((await open()).body.data).not.toHaveProperty("continuedResponse");
    expect(getContinuedResponse).toHaveBeenCalledWith("clresponse000000000000000", SURVEY);
  });
});
