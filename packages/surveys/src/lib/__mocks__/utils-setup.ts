import { vi } from "vitest";
import type { TJsWorkspaceStateSurvey } from "../../../../types/js";

// Mock crypto.getRandomValues for deterministic shuffle tests
export const mockGetRandomValues = vi.fn<Crypto["getRandomValues"]>();
vi.stubGlobal("crypto", {
  ...(global.crypto || {}),
  getRandomValues: mockGetRandomValues,
});

// Base mock for TJsWorkspaceStateSurvey to satisfy stricter type checks
export const baseMockSurvey: TJsWorkspaceStateSurvey = {
  id: "survey1",
  name: "Test Survey",
  type: "link",
  status: "inProgress",
  questions: [],
  blocks: [],
  endings: [],
  welcomeCard: { enabled: false, timeToFinish: true, showResponseCount: false },
  variables: [],
  styling: { overwriteThemeStyling: false },
  recontactDays: null,
  displayLimit: null,
  displayPercentage: null,
  languages: [],
  segment: null,
  hiddenFields: { enabled: false, fieldIds: [] },
  workspaceOverwrites: null,
  triggers: [],
  displayOption: "displayOnce",
} as unknown as TJsWorkspaceStateSurvey;

export const setNextRandomNormalizedValue = (val: number) => {
  mockGetRandomValues.mockImplementationOnce((typedArray) => {
    if (!(typedArray instanceof Uint32Array)) throw new TypeError("Expected a Uint32Array");
    typedArray[0] = Math.floor(val * 2 ** 32);
    return typedArray;
  });
};
