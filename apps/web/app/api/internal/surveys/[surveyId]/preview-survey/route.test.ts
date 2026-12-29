import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  getSurvey: vi.fn(),
  getSurveyBrandKitLook: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/lib/survey/service", () => ({ getSurvey: mocks.getSurvey }));
vi.mock("@/modules/brand-kits/lib/service", () => ({ getSurveyBrandKitLook: mocks.getSurveyBrandKitLook }));
vi.mock("@/modules/storage/utils", () => ({ resolveStorageUrlsInObject: <T>(value: T): T => value }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

const USER_ID = "cluser1111111111111111111";
const SURVEY_ID = "clsurvey11111111111111111";
const SURVEY = {
  id: SURVEY_ID,
  type: "app",
  name: "Online banking",
  displayOption: "displayOnce",
  displayIntervalDays: 30,
  customCss: { source: { light: ".x{}" } },
  segment: { id: "clsegment1111111111111111", filters: [{ id: "f" }] },
  pin: "1234",
  singleUse: { enabled: true, isEncrypted: true },
  customHeadScripts: "<script>track()</script>",
  followUps: [{ id: "fu1" }],
  createdBy: "cluser2222222222222222222",
};

const read = (query = "") =>
  GET(new NextRequest(`http://localhost/api/internal/surveys/${SURVEY_ID}/preview-survey${query}`), {
    params: Promise.resolve({ surveyId: SURVEY_ID }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.getSurvey.mockResolvedValue(SURVEY);
  mocks.getSurveyBrandKitLook.mockResolvedValue({ styling: { hideProgressBar: true } });
});

/** The Pop-up editor's preview mounts the survey a Pop-up holds, read for a caller who can read it. */
describe("GET /api/internal/surveys/{surveyId}/preview-survey", () => {
  test("gives a caller who can read the survey its renderer shape, without its CSS, PIN, scripts or owner", async () => {
    const response = await read();

    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data).toEqual({
      id: SURVEY_ID,
      type: "app",
      name: "Online banking",
      // The Pop-up's Recontact options card sums the survey up from these two (ADR 0128).
      displayOption: "displayOnce",
      displayIntervalDays: 30,
      // From the survey's own kit, as the website gets it: inside a Pop-up its progress bar follows this.
      resolvedStyling: { hideProgressBar: true },
    });
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "survey.read", {
      type: "survey",
      id: SURVEY_ID,
    });
  });

  test("resolves the survey's own styling when it overrides an unlocked kit, as the website does", async () => {
    mocks.getSurveyBrandKitLook.mockResolvedValue({
      styling: { allowStyleOverwrite: true, hideProgressBar: true },
    });
    mocks.getSurvey.mockResolvedValue({
      ...SURVEY,
      styling: { overwriteThemeStyling: true, hideProgressBar: false },
    });

    const { data } = await (await read()).json();

    expect(data.resolvedStyling).toEqual({ overwriteThemeStyling: true, hideProgressBar: false });
  });

  test("answers the uniform 403 to a caller who can't read the survey, reading nothing", async () => {
    mocks.can.mockResolvedValue(false);

    expect((await read()).status).toBe(403);
    expect(mocks.getSurvey).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for a survey deleted since the check", async () => {
    mocks.getSurvey.mockResolvedValue(null);
    expect((await read()).status).toBe(403);
  });

  test("rejects an unknown query parameter with 400, reading nothing", async () => {
    expect((await read("?unexpected=x")).status).toBe(400);
    expect(mocks.getSurvey).not.toHaveBeenCalled();
  });

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect((await read()).status).toBe(401);
  });
});
