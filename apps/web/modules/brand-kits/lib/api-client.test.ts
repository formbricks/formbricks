import { beforeEach, describe, expect, test, vi } from "vitest";
import { handleSignedFileUpload } from "@/modules/storage/file-upload";
import { BRAND_KIT_BACKGROUND_EXTENSIONS, brandKitBackgroundUpload } from "./api-client";

vi.mock("@/modules/storage/file-upload", () => ({ handleSignedFileUpload: vi.fn() }));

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
    expect(endpoint).toBe("/api/internal/organizations/org%201/brand-kits/kit-1/uploads");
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
