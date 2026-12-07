import { describe, expect, test } from "vitest";
import { getKitLinkPreview, getShownKitFavicon, needsRemoveBrandingForImages } from "./kit-images";

describe("getKitLinkPreview", () => {
  const images = {
    faviconUrl: "/storage/ws/public/aeg.ico",
    linkPreviewImageUrl: "/storage/ws/public/aeg.png",
  };
  const publicDomain = "https://surveys.electrolux.com";

  test("shows the kit's favicon and image with the survey title, as a link survey would", () => {
    expect(
      getKitLinkPreview({
        images,
        surveyTitle: "Customer survey",
        brandColor: "#ff0000",
        isRemoveBrandingAllowed: true,
        publicDomain,
      })
    ).toEqual({
      title: "Customer survey",
      faviconUrl: "/storage/ws/public/aeg.ico",
      imageUrl: "/storage/ws/public/aeg.png",
      imageSrc: "/storage/ws/public/aeg.png",
      domain: "surveys.electrolux.com",
      brandColor: "#ff0000",
    });
  });

  test("falls back to Formbricks' favicon and the generated card without remove-branding", () => {
    expect(
      getKitLinkPreview({
        images,
        surveyTitle: "Customer survey",
        isRemoveBrandingAllowed: false,
        publicDomain,
      })
    ).toMatchObject({ faviconUrl: null, imageUrl: null });
  });

  test("shows a public domain that isn't a URL as it is", () => {
    expect(
      getKitLinkPreview({
        images,
        surveyTitle: "Customer survey",
        isRemoveBrandingAllowed: true,
        publicDomain: "surveys.electrolux.com",
      })
    ).toMatchObject({ domain: "surveys.electrolux.com" });
  });

  test("without an image the card shows the generated image a link gets, in the kit's brand color", () => {
    expect(
      getKitLinkPreview({
        images: { faviconUrl: null, linkPreviewImageUrl: null },
        surveyTitle: "AEG Service & Repair",
        brandColor: "#cc0000",
        isRemoveBrandingAllowed: true,
        publicDomain,
      }).imageSrc
    ).toBe("/api/v1/client/og?brandColor=%23cc0000&name=AEG%20Service%20%26%20Repair");
  });

  test("the generated image falls back to the default brand color, as the link metadata does", () => {
    expect(
      getKitLinkPreview({ images, surveyTitle: "Survey", isRemoveBrandingAllowed: false, publicDomain })
        .imageSrc
    ).toBe("/api/v1/client/og?brandColor=%231e40af&name=Survey");
  });

  test("the domain is the host of the instance's survey domain, port included", () => {
    expect(
      getKitLinkPreview({
        images,
        surveyTitle: "Survey",
        isRemoveBrandingAllowed: true,
        publicDomain: "http://localhost:3000/",
      }).domain
    ).toBe("localhost:3000");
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

// Review fix 11: the Brand kits page card shows a favicon only where link surveys would.
describe("getShownKitFavicon", () => {
  test("shows a stored favicon only on a plan that can remove branding", () => {
    expect(getShownKitFavicon("/storage/k/public/aeg.ico", true)).toBe("/storage/k/public/aeg.ico");
    expect(getShownKitFavicon("/storage/k/public/aeg.ico", false)).toBeNull();
    expect(getShownKitFavicon(null, true)).toBeNull();
  });
});
