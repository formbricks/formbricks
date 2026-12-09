import { describe, expect, test } from "vitest";
import { toBrandKitEmail } from "../email-style";
import type { TBrandKit } from "../types";
import { getBrandKitUpdateInput, mergeKitImages, settleDraft } from "./editor-save";

const baseline: TBrandKit = {
  id: "clkit11111111111111111111",
  name: "AEG",
  styling: { allowStyleOverwrite: true, brandColor: { light: "#111111" } },
  logo: { url: "https://cdn.example.com/aeg.png", bgColor: "#ffffff" },
  faviconUrl: null,
  linkPreviewImageUrl: "https://cdn.example.com/card.png",
  availability: "all",
  availableWorkspaceIds: [],
  isOrganizationDefault: false,
  defaultForWorkspaces: [],
  surveyCount: 3,
  customCss: null,
  logoPlacement: "topLeft",
  email: toBrandKitEmail(null),
  updatedAt: "2026-11-01T10:00:00.000Z",
};

const unchangedDrafts = {
  styling: baseline.styling,
  name: baseline.name,
  logo: { url: "https://cdn.example.com/aeg.png", bgColor: "#ffffff" },
  logoPlacement: baseline.logoPlacement,
  images: { faviconUrl: null, linkPreviewImageUrl: "https://cdn.example.com/card.png" },
  availability: { type: "all" as const },
};

describe("getBrandKitUpdateInput", () => {
  test("sends the version the drafts were loaded from and only the styling when nothing else changed", () => {
    expect(getBrandKitUpdateInput(baseline, unchangedDrafts)).toEqual({
      expectedUpdatedAt: "2026-11-01T10:00:00.000Z",
      styling: baseline.styling,
    });
  });

  test("sends each field that differs from the baseline, and the CSS only when asked", () => {
    expect(
      getBrandKitUpdateInput(
        baseline,
        {
          ...unchangedDrafts,
          name: "Electrolux",
          logo: { url: "", bgColor: "#000000" },
          logoPlacement: "card",
          images: { faviconUrl: "https://cdn.example.com/f.ico", linkPreviewImageUrl: null },
          availability: { type: "workspaces", workspaceIds: ["ws1"] },
        },
        { light: ".x{}", dark: "" }
      )
    ).toEqual({
      expectedUpdatedAt: "2026-11-01T10:00:00.000Z",
      styling: baseline.styling,
      name: "Electrolux",
      logo: null,
      logoPlacement: "card",
      faviconUrl: "https://cdn.example.com/f.ico",
      linkPreviewImageUrl: null,
      customCss: { light: ".x{}", dark: "" },
      availability: { type: "workspaces", workspaceIds: ["ws1"] },
    });
  });

  test("treats a name that differs only by surrounding spaces as unchanged", () => {
    expect(getBrandKitUpdateInput(baseline, { ...unchangedDrafts, name: " AEG " })).not.toHaveProperty(
      "name"
    );
  });
});

describe("settleDraft", () => {
  test("takes the saved value when the draft is still what was submitted", () => {
    expect(settleDraft("A", "A", "A (saved)")).toBe("A (saved)");
  });

  test("keeps an edit made while the save was pending", () => {
    expect(settleDraft("B", "A", "A (saved)")).toBe("B");
  });

  test("compares with the given equality", () => {
    const sameJson = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);
    expect(settleDraft({ v: 1 }, { v: 1 }, { v: 2 }, sameJson)).toEqual({ v: 2 });
  });
});

describe("mergeKitImages", () => {
  test("applies one image without dropping another upload that finished meanwhile", () => {
    const afterLinkPreview = mergeKitImages(
      { faviconUrl: null, linkPreviewImageUrl: null },
      { linkPreviewImageUrl: "https://cdn.example.com/card.png" }
    );
    expect(mergeKitImages(afterLinkPreview, { faviconUrl: "https://cdn.example.com/f.ico" })).toEqual({
      faviconUrl: "https://cdn.example.com/f.ico",
      linkPreviewImageUrl: "https://cdn.example.com/card.png",
    });
  });
});
