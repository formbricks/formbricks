import { describe, expect, test } from "vitest";
import { getKitLinkPreview, needsRemoveBrandingForImages } from "./kit-images";

describe("getKitLinkPreview", () => {
  const images = {
    faviconUrl: "/storage/ws/public/aeg.ico",
    linkPreviewImageUrl: "/storage/ws/public/aeg.png",
  };

  test("shows the kit's favicon and image with the survey title, as a link survey would", () => {
    expect(
      getKitLinkPreview({
        images,
        surveyTitle: "Customer survey",
        brandColor: "#ff0000",
        isRemoveBrandingAllowed: true,
      })
    ).toEqual({
      title: "Customer survey",
      faviconUrl: "/storage/ws/public/aeg.ico",
      imageUrl: "/storage/ws/public/aeg.png",
      brandColor: "#ff0000",
    });
  });

  test("falls back to Formbricks' favicon and the generated card without remove-branding", () => {
    expect(
      getKitLinkPreview({ images, surveyTitle: "Customer survey", isRemoveBrandingAllowed: false })
    ).toMatchObject({ faviconUrl: null, imageUrl: null });
  });
});

const stored = { faviconUrl: "/storage/ws/public/old.ico", linkPreviewImageUrl: null };

describe("needsRemoveBrandingForImages", () => {
  test("a new favicon or link preview image needs a plan that can remove branding", () => {
    expect(needsRemoveBrandingForImages(stored, { faviconUrl: "/storage/ws/public/new.ico" })).toBe(true);
    expect(
      needsRemoveBrandingForImages(stored, { linkPreviewImageUrl: "https://cdn.example.com/a.png" })
    ).toBe(true);
  });

  test("keeping or removing a stored image never does, so a downgraded kit can still be saved and cleaned", () => {
    expect(needsRemoveBrandingForImages(stored, {})).toBe(false);
    expect(needsRemoveBrandingForImages(stored, { faviconUrl: stored.faviconUrl })).toBe(false);
    expect(needsRemoveBrandingForImages(stored, { faviconUrl: null, linkPreviewImageUrl: null })).toBe(false);
  });
});
