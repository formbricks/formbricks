import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { getSurveyWithMetadata } from "./data";
import { getServableLinkSurvey } from "./servable-survey";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("./data", () => ({ getSurveyWithMetadata: vi.fn() }));

const surveyId = "clsurvey00000000000000000";

const loaded = (overrides: Record<string, unknown> = {}) => {
  const survey = {
    id: surveyId,
    workspaceId: "workspace-1",
    type: "link",
    status: "inProgress",
    archivedAt: null,
    singleUse: { enabled: true, isEncrypted: true },
    ...overrides,
  };
  vi.mocked(getSurveyWithMetadata).mockResolvedValue(survey as never);
  return survey;
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getServableLinkSurvey", () => {
  // Each of these is a single-use survey, the case whose "link invalid" screen used to render before the
  // page's gate and confirm the survey existed.
  test.each([
    ["a draft", { status: "draft" }],
    ["an archived", { status: "paused", archivedAt: new Date("2026-10-01T00:00:00Z") }],
    ["an app", { type: "app" }],
  ])("withholds %s survey from the page", async (_label, state) => {
    loaded(state);

    expect(await getServableLinkSurvey(surveyId)).toBeNull();
  });

  test.each([
    ["in progress", { status: "inProgress" }],
    ["paused, shown as its inactive screen", { status: "paused" }],
    ["completed, shown as its inactive screen", { status: "completed" }],
  ])("returns a public survey that is %s", async (_label, state) => {
    const survey = loaded(state);

    expect(await getServableLinkSurvey(surveyId)).toEqual(survey);
  });

  test("treats a missing survey as absent, so the page 404s", async () => {
    vi.mocked(getSurveyWithMetadata).mockRejectedValue(new ResourceNotFoundError("Survey", surveyId));

    expect(await getServableLinkSurvey(surveyId)).toBeNull();
    expect(logger.error).not.toHaveBeenCalled();
  });

  // ENG-8217: a database outage read as "missing" told respondents the survey did not exist, with a 404 a
  // CDN could cache. It must reach the page's error boundary instead.
  test.each([
    ["a database error", new DatabaseError("connection lost")],
    // What pg-pool throws when no connection frees up within `pool_timeout`: a plain Error, not a Prisma one.
    ["a connection pool timeout", new Error("timeout exceeded when trying to connect")],
  ])("rethrows %s and logs it, instead of treating the survey as absent", async (_label, error) => {
    vi.mocked(getSurveyWithMetadata).mockRejectedValue(error);

    await expect(getServableLinkSurvey(surveyId)).rejects.toBe(error);
    // Logged by name and frames only (loggableError), never the message.
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ errName: error.name }),
      expect.any(String)
    );
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls[0][0])).not.toContain(error.message);
  });
});
