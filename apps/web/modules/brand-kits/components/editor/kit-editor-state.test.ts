/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { toBrandKitEmail } from "../../email-style";
import type { TBrandKit } from "../../types";
import { hasUnsavedKitChanges, usePendingUploads } from "./kit-editor-state";

const baseline: TBrandKit = {
  id: "clkit11111111111111111111",
  name: "AEG",
  styling: { allowStyleOverwrite: true, brandColor: { light: "#111111" } },
  logo: { url: "https://cdn.example.com/aeg.png", bgColor: "#ffffff" },
  faviconUrl: null,
  linkPreviewImageUrl: null,
  availability: "all",
  availableWorkspaceIds: [],
  isOrganizationDefault: false,
  defaultForWorkspaces: [],
  surveyCount: 0,
  workflowCount: 0,
  popupCount: 0,
  customCss: null,
  logoPlacement: "topLeft",
  email: toBrandKitEmail(null),
  updatedAt: "2026-11-01T10:00:00.000Z",
};

const unchanged = {
  name: baseline.name,
  logo: baseline.logo,
  logoPlacement: baseline.logoPlacement,
  images: { faviconUrl: null, linkPreviewImageUrl: null },
  availability: { type: "all" as const },
  email: baseline.email,
};
const noCss = { light: "", dark: "" };

describe("hasUnsavedKitChanges", () => {
  test("is false while the drafts equal the baseline", () => {
    expect(hasUnsavedKitChanges(baseline, unchanged, noCss)).toBe(false);
  });

  test.each([
    ["name", { name: "Electrolux" }],
    ["logo", { logo: null }],
    ["placement", { logoPlacement: "card" as const }],
    ["favicon", { images: { faviconUrl: "https://cdn.example.com/f.ico", linkPreviewImageUrl: null } }],
    ["availability", { availability: { type: "workspaces" as const, workspaceIds: ["ws1"] } }],
    ["email style", { email: { ...baseline.email, canvasText: "#333333" } }],
  ])("is true once the %s differs", (_field, change) => {
    expect(hasUnsavedKitChanges(baseline, { ...unchanged, ...change }, noCss)).toBe(true);
  });

  test("is true once the custom CSS differs", () => {
    expect(hasUnsavedKitChanges(baseline, unchanged, { light: "body{color:red}", dark: "" })).toBe(true);
  });
});

describe("usePendingUploads", () => {
  test("is uploading while any keyed upload is pending", () => {
    const { result } = renderHook(() => usePendingUploads());
    expect(result.current.isUploading).toBe(false);

    act(() => result.current.setUploading("logo", true));
    act(() => result.current.setUploading("favicon", true));
    expect(result.current.isUploading).toBe(true);

    act(() => result.current.setUploading("logo", false));
    expect(result.current.isUploading).toBe(true);

    act(() => result.current.setUploading("favicon", false));
    expect(result.current.isUploading).toBe(false);
  });

  test("stays uploading until every upload under one key has ended", () => {
    // A field remounted mid-upload (a tab switch) starts a second upload under the same key.
    const { result } = renderHook(() => usePendingUploads());

    act(() => result.current.setUploading("emailLogo", true));
    act(() => result.current.setUploading("emailLogo", true));
    act(() => result.current.setUploading("emailLogo", false));
    expect(result.current.isUploading).toBe(true);

    act(() => result.current.setUploading("emailLogo", false));
    expect(result.current.isUploading).toBe(false);
  });

  test("an end without a start leaves nothing pending", () => {
    const { result } = renderHook(() => usePendingUploads());

    act(() => result.current.setUploading("logo", false));
    act(() => result.current.setUploading("logo", true));
    expect(result.current.isUploading).toBe(true);

    act(() => result.current.setUploading("logo", false));
    expect(result.current.isUploading).toBe(false);
  });
});
