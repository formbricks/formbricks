import { beforeEach, describe, expect, test, vi } from "vitest";
import { getApiData, sendApiRequest } from "@/modules/api/lib/internal-api-client";
import { handleSignedFileUpload } from "@/modules/storage/file-upload";
import {
  BRAND_KIT_BACKGROUND_EXTENSIONS,
  brandKitBackgroundUpload,
  deleteBrandKit,
  fetchBrandKitPreviewCss,
  fetchSurveyBrandKit,
} from "./api-client";

vi.mock("@/modules/storage/file-upload", () => ({ handleSignedFileUpload: vi.fn() }));
vi.mock("@/modules/api/lib/internal-api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/api/lib/internal-api-client")>()),
  getApiData: vi.fn(),
  sendApiRequest: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(handleSignedFileUpload).mockResolvedValue({ url: "/storage/kit-1/public/bg.png" });
});

describe("brandKitBackgroundUpload", () => {
  test("files an uploaded background under the kit, through the kit's uploads", async () => {
    const file = new File(["x"], "bg.png", { type: "image/png" });

    const result = await brandKitBackgroundUpload({
      organizationId: "org 1",
      brandKitId: "kit-1",
    }).uploadFile(file);

    expect(result).toEqual({ url: "/storage/kit-1/public/bg.png" });
    const [uploaded, endpoint, toPayload] = vi.mocked(handleSignedFileUpload).mock.calls[0];
    expect(uploaded).toBe(file);
    expect(endpoint).toBe("/api/internal/organizations/org%201/brand-kits/kit-1/image-uploads");
    // No workspace in the request: the file goes under the kit.
    expect(toPayload("bg.png", "image/png")).toEqual({ fileName: "bg.png", fileType: "image/png" });
  });

  test("accepts only the image types the kit uploads take for a background", () => {
    expect(brandKitBackgroundUpload({ organizationId: "o", brandKitId: "k" }).allowedFileExtensions).toBe(
      BRAND_KIT_BACKGROUND_EXTENSIONS
    );
    expect(BRAND_KIT_BACKGROUND_EXTENSIONS).toEqual(["png", "jpeg", "jpg", "webp"]);
  });
});

describe("survey editor reads", () => {
  test("reads a survey's kit look by the survey, escaped", async () => {
    const look = { id: "kit-1", styling: {}, logo: null, logoPlacement: "topLeft" };
    vi.mocked(getApiData).mockResolvedValue(look);
    const signal = new AbortController().signal;

    expect(await fetchSurveyBrandKit({ surveyId: "survey/1", signal })).toBe(look);
    expect(getApiData).toHaveBeenCalledWith("/api/internal/surveys/survey%2F1/brand-kit", { signal });
  });

  test("reads a picked kit's delivered CSS in the workspace", async () => {
    vi.mocked(getApiData).mockResolvedValue({ compiled: { light: "a{}" } });

    expect(await fetchBrandKitPreviewCss({ workspaceId: "ws 1", brandKitId: "kit/1" })).toEqual({
      compiled: { light: "a{}" },
    });
    expect(getApiData).toHaveBeenCalledWith("/api/internal/workspaces/ws%201/brand-kits/kit%2F1/css", {
      signal: undefined,
    });
  });
});

describe("deleteBrandKit", () => {
  test("sends the replacement kit as a query parameter", async () => {
    await deleteBrandKit({ organizationId: "org 1", brandKitId: "kit-1", replacementBrandKitId: "kit-2" });

    expect(sendApiRequest).toHaveBeenCalledWith(
      "/api/internal/organizations/org%201/brand-kits/kit-1?replacementBrandKitId=kit-2",
      { method: "DELETE" }
    );
  });

  test("sends no query without a replacement", async () => {
    await deleteBrandKit({ organizationId: "org-1", brandKitId: "kit-1" });

    expect(sendApiRequest).toHaveBeenCalledWith("/api/internal/organizations/org-1/brand-kits/kit-1", {
      method: "DELETE",
    });
  });
});
