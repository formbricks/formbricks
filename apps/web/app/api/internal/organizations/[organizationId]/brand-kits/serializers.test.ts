import { describe, expect, test } from "vitest";
import type { TBrandKit, TBrandKitWorkspaceRow } from "@/modules/brand-kits/types";
import { serializeBrandKit, serializeBrandKitSummary, serializeBrandKitWorkspaceRow } from "./serializers";

const KIT: TBrandKit = {
  id: "clkit000000000000000000001",
  name: "AEG",
  styling: { allowStyleOverwrite: true },
  logo: { url: "/storage/logo.png" },
  faviconUrl: null,
  availability: "workspaces",
  isOrganizationDefault: false,
  defaultForWorkspaces: [{ id: "clwsp000000000000000000001", name: "Germany" }],
  surveyCount: 3,
  workflowCount: 0,
  popupCount: 0,
  availableWorkspaceIds: ["clwsp000000000000000000001"],
  customCss: { light: ".x{}", dark: null },
  linkPreviewImageUrl: null,
  logoPlacement: "topLeft",
  email: {
    logo: { type: "custom", url: "/storage/clkit000000000000000000001/public/email.png" },
    brand: "#0f766e",
    brandText: null,
    cardBackground: null,
    cardText: null,
    canvasBackground: null,
    canvasText: null,
    footer: "<p><b>Acme</b></p>",
    font: "verdana",
  },
  updatedAt: "2026-12-01T00:00:00.000Z",
};

// A field a service adds later (or a row it spreads) must not reach the response by accident.
const withStray = <T extends object>(value: T) => ({ ...value, organizationId: "clorg0", compiled: "x" });

describe("brand kit serializers", () => {
  test("a kit carries exactly the editor's fields", () => {
    expect(serializeBrandKit(withStray(KIT))).toEqual(KIT);
  });

  test("a kit's email style carries exactly its fields", () => {
    expect(serializeBrandKit({ ...KIT, email: withStray(KIT.email) }).email).toEqual(KIT.email);
  });

  test("a summary carries exactly the card's fields", () => {
    const {
      availableWorkspaceIds: _a,
      customCss: _c,
      linkPreviewImageUrl: _l,
      logoPlacement: _p,
      email: _e,
      updatedAt: _u,
      ...summary
    } = KIT;
    expect(serializeBrandKitSummary(withStray(KIT))).toEqual(summary);
  });

  test("a workspace row carries exactly the Settings tab's fields", () => {
    const row: TBrandKitWorkspaceRow = {
      id: "clwsp000000000000000000001",
      name: "Germany",
      isAvailable: true,
      defaultBrandKit: { id: KIT.id, name: KIT.name },
      surveyCount: 2,
      workflowCount: 0,
      popupCount: 0,
    };
    expect(
      serializeBrandKitWorkspaceRow({
        ...withStray(row),
        defaultBrandKit: { ...row.defaultBrandKit, styling: {} } as TBrandKitWorkspaceRow["defaultBrandKit"],
      })
    ).toEqual(row);
  });
});
