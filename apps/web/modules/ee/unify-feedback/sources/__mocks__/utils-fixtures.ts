import { TUnifySurvey } from "../types";

export const makeUnifySurvey = (overrides: Partial<TUnifySurvey> = {}): TUnifySurvey => ({
  id: "survey-1",
  name: "Survey 1",
  status: "active",
  elements: [],
  createdAt: new Date("2026-01-01T00:00:00Z"),
  visibility: "workspace",
  ...overrides,
});
