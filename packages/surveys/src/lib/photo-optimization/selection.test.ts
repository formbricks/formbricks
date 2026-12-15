import { describe, expect, test } from "vitest";
import { validateSourceSelection } from "./selection";

describe("source selection size limits", () => {
  test("defers a photo's question cap until processing but preserves raw-file validation", () => {
    const photo = new File(["ten bytes!"], "camera.heic", { type: "image/heic" });
    const pdf = new File(["ten bytes!"], "report.pdf", { type: "application/pdf" });
    const settings = { optimizePhotos: true, maxSizeInMB: 0.000001 };
    expect(validateSourceSelection(photo, settings)).toBeUndefined();
    expect(validateSourceSelection(pdf, settings)).toBe("size");
    expect(validateSourceSelection(photo, { ...settings, optimizePhotos: false })).toBe("size");
  });
  test("refuses a source outside the question's allowed types before preparation", () => {
    expect(
      validateSourceSelection(new File(["photo"], "camera.heic"), {
        optimizePhotos: true,
        allowedFileExtensions: ["pdf"],
      })
    ).toBe("extension");
  });
});
