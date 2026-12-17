import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  getSurveyBrandKitLook: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/modules/brand-kits/lib/service", () => ({ getSurveyBrandKitLook: mocks.getSurveyBrandKitLook }));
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
const KIT = {
  id: "clkit111111111111111111111",
  styling: { allowStyleOverwrite: true, buttonBgColor: { light: "#b40000" } },
  logo: { url: "https://cdn.example.com/aeg.png" },
};

const read = () =>
  GET(new NextRequest(`http://localhost/api/internal/surveys/${SURVEY_ID}/brand-kit`), {
    params: Promise.resolve({ surveyId: SURVEY_ID }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.getSurveyBrandKitLook.mockResolvedValue(KIT);
});

/** ENG-7665: the creative editor's defaults follow the Destination survey's kit, read live. */
describe("GET /api/internal/surveys/{surveyId}/brand-kit", () => {
  test("gives a caller who can read the survey the look of its brand kit", async () => {
    const response = await read();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect((await response.json()).data).toEqual(KIT);
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "survey.read", {
      type: "survey",
      id: SURVEY_ID,
    });
  });

  test("answers the uniform 403 to a caller who can't read the survey, reading no kit", async () => {
    mocks.can.mockResolvedValue(false);

    const response = await read();

    expect(response.status).toBe(403);
    expect(mocks.getSurveyBrandKitLook).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for a survey deleted since the check", async () => {
    mocks.getSurveyBrandKitLook.mockRejectedValue(new ResourceNotFoundError("Survey", SURVEY_ID));
    expect((await read()).status).toBe(403);
  });

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect((await read()).status).toBe(401);
  });
});
