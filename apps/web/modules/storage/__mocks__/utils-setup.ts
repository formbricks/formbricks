import { vi } from "vitest";

// Mock the getOriginalFileNameFromUrl function
const mockGetOriginalFileNameFromUrl = vi.hoisted(() => vi.fn());

vi.mock("@/modules/storage/utils", async () => {
  const actual = await vi.importActual("@/modules/storage/utils");
  return {
    ...actual,
    getOriginalFileNameFromUrl: mockGetOriginalFileNameFromUrl,
  };
});
export const surveyId = "survey-1";
export const otherSurveyId = "survey-2";
export const fileUploadElementIds = {
  fileUpload: new Set(["upload"]),
  signature: new Set<string>(),
};
export const firstUrl = "https://example.com/storage/ws-1/private/one.png";
export const secondUrl = "https://example.com/storage/ws-1/private/two.pdf";
export const scopedUrl = (keySurveyId: string, fileName: string, accessType = "private") =>
  `/storage/ws-1/${accessType}/surveys/${keySurveyId}/elements/removed-upload/${fileName}`;

export const resetUtilsMocks = () => {
  vi.resetAllMocks();

  // Default: derive filename from URL path for positive-path tests
  mockGetOriginalFileNameFromUrl.mockImplementation((url: string) => {
    try {
      return new URL(url).pathname.split("/").filter(Boolean).pop();
    } catch {
      return undefined;
    }
  });
};

export { mockGetOriginalFileNameFromUrl };
