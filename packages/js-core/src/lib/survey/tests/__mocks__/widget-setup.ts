import { vi } from "vitest";

// Stands in for the content hash of the survey renderer that a production build inlines.
export const RENDERER_HASH = "0123456789ab";
vi.stubGlobal("__FB_SURVEY_RENDERER_HASH__", RENDERER_HASH);

export const mockUpdateQueue = {
  hasPendingWork: vi.fn().mockReturnValue(false),
  waitForPendingWork: vi.fn().mockResolvedValue(true),
  updateUserId: vi.fn(),
  processUpdates: vi.fn().mockResolvedValue(undefined),
};

export const mockLogger = {
  debug: vi.fn(),
  error: vi.fn(),
  configure: vi.fn(),
};

export const createMockFormbricksSurveys = (): NonNullable<Window["formbricksSurveys"]> => ({
  renderSurvey: vi.fn(),
  setNonce: vi.fn(),
  resolveSurveyLanguage: vi.fn(() => "default"),
});

export const getFormbricksSurveys = (): NonNullable<Window["formbricksSurveys"]> => {
  const formbricksSurveys = window.formbricksSurveys;
  if (!formbricksSurveys) {
    throw new Error("window.formbricksSurveys is not set");
  }

  return formbricksSurveys;
};
