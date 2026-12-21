import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  getUser: vi.fn(),
  getEmailEmbedHtml: vi.fn(),
  getDistribution: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/lib/user/service", () => ({ getUser: mocks.getUser }));
vi.mock(
  "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/emailTemplate",
  () => ({ getEmailEmbedHtml: mocks.getEmailEmbedHtml })
);
vi.mock("@/modules/distributions/lib/service", () => ({ getDistribution: mocks.getDistribution }));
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
const DISTRIBUTION_ID = "cldistribution00000000001";
const HTML = '<p>Survey</p><a href="https://f.test/s/1?preview=true">Start</a>';
const CODE = '<p>Survey</p><a href="https://f.test/s/1">Start</a>';

const read = (query = "") =>
  GET(new NextRequest(`http://localhost/api/internal/surveys/${SURVEY_ID}/email-embed${query}`), {
    params: Promise.resolve({ surveyId: SURVEY_ID }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.getUser.mockResolvedValue({ id: USER_ID, locale: "fr-FR" });
  mocks.getEmailEmbedHtml.mockResolvedValue({ html: HTML, code: CODE });
  mocks.getDistribution.mockResolvedValue({ id: DISTRIBUTION_ID, surveyId: SURVEY_ID, isSurveyLink: false });
});

describe("GET /api/internal/surveys/{surveyId}/email-embed", () => {
  test("renders the survey as an email in the caller's locale for a survey reader, unchanged", async () => {
    const response = await read();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect((await response.json()).data).toEqual({ surveyId: SURVEY_ID, html: HTML, code: CODE });
    // Read-only members see an Email embed's email and copy its code, as they copy a link.
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "survey.read", {
      type: "survey",
      id: SURVEY_ID,
    });
    // No distribution named: the Survey link, whose link is the survey's ID.
    expect(mocks.getEmailEmbedHtml).toHaveBeenCalledWith({
      surveyId: SURVEY_ID,
      locale: "fr-FR",
      linkId: SURVEY_ID,
    });
  });

  test("links an Email embed's email to the embed's own link", async () => {
    const response = await read(`?distributionId=${DISTRIBUTION_ID}`);

    expect(response.status).toBe(200);
    expect(mocks.getDistribution).toHaveBeenCalledWith(SURVEY_ID, DISTRIBUTION_ID);
    expect(mocks.getEmailEmbedHtml).toHaveBeenCalledWith({
      surveyId: SURVEY_ID,
      locale: "fr-FR",
      linkId: DISTRIBUTION_ID,
    });
  });

  test("answers 404 for a distribution that isn't the survey's, rendering nothing", async () => {
    mocks.getDistribution.mockResolvedValue(null);

    const response = await read(`?distributionId=${DISTRIBUTION_ID}`);

    expect(response.status).toBe(404);
    expect(mocks.getEmailEmbedHtml).not.toHaveBeenCalled();
  });

  test("refuses an unknown query parameter", async () => {
    expect((await read("?surveyLink=1")).status).toBe(400);
  });

  test("answers the uniform 403 to a caller who can't read the survey, rendering nothing", async () => {
    mocks.can.mockResolvedValue(false);

    const response = await read();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(mocks.getEmailEmbedHtml).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for a survey deleted since the check", async () => {
    mocks.getEmailEmbedHtml.mockRejectedValue(new ResourceNotFoundError("Survey", SURVEY_ID));
    expect((await read()).status).toBe(403);
  });

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect((await read()).status).toBe(401);
  });
});
