import { describe, expect, test } from "vitest";
import type { TBrandKitOption } from "@/modules/brand-kits/lib/kit-look";
import {
  getSendEmailBrandKitEditHref,
  getSendEmailBrandKitPicker,
  getSendEmailButtonColorVars,
} from "./email-brand-kit";

const option = (id: string, isWorkspaceDefault = false): TBrandKitOption => ({
  id,
  name: id,
  styling: { allowStyleOverwrite: true },
  logo: null,
  isWorkspaceDefault,
});

const AEG = option("aeg");
const DEFAULT = option("default", true);

describe("getSendEmailBrandKitPicker (ENG-7915)", () => {
  test("shows the step's kit picked among the workspace's kits", () => {
    expect(getSendEmailBrandKitPicker({ usable: [DEFAULT, AEG], brandKitId: "aeg" })).toEqual({
      kits: [DEFAULT, AEG],
      selected: AEG,
    });
  });

  test("a new step, not saved yet, shows the Workspace default kit it is saved with", () => {
    expect(getSendEmailBrandKitPicker({ usable: [AEG, DEFAULT], brandKitId: undefined })?.selected).toBe(
      DEFAULT
    );
  });

  test("a step whose kit is no longer offered shows the Workspace default kit it sends in", () => {
    expect(getSendEmailBrandKitPicker({ usable: [AEG, DEFAULT], brandKitId: "gone" })?.selected).toBe(
      DEFAULT
    );
  });

  test("shows nothing to pick while the kits load or when none is offered", () => {
    expect(getSendEmailBrandKitPicker({ usable: undefined, brandKitId: "aeg" })).toBeNull();
    expect(getSendEmailBrandKitPicker({ usable: [], brandKitId: "aeg" })).toBeNull();
  });
});

describe("getSendEmailButtonColorVars (ENG-7920)", () => {
  test("paints the body editor's button links in the step kit's Brand and Brand text", () => {
    expect(
      getSendEmailButtonColorVars({
        ...AEG,
        emailColors: ["#7c3aed", "#ffffff", "#e2e8f0"],
        emailBrandTextColor: "#fef08a",
      })
    ).toEqual({ "--editor-button-bg": "#7c3aed", "--editor-button-text": "#fef08a" });
  });

  test("leaves the editor's own button colors while the kits load or without the kit's email colors", () => {
    expect(getSendEmailButtonColorVars(undefined)).toBeUndefined();
    expect(getSendEmailButtonColorVars(AEG)).toBeUndefined();
    expect(getSendEmailButtonColorVars({ ...AEG, emailColors: [], emailBrandTextColor: "#ffffff" })).toBe(
      undefined
    );
  });
});

describe("getSendEmailBrandKitEditHref", () => {
  test("opens the picked kit's editor on its Email tab for someone who can edit kits", () => {
    expect(
      getSendEmailBrandKitEditHref({ organizationId: "org1", canEditBrandKits: true, brandKitId: "aeg" })
    ).toBe("/organizations/org1/brand-kits/aeg?tab=email");
  });

  test("is not offered to someone who can't edit kits", () => {
    expect(
      getSendEmailBrandKitEditHref({ organizationId: "org1", canEditBrandKits: false, brandKitId: "aeg" })
    ).toBeNull();
  });

  test("is not offered before a kit is picked or the organization is known", () => {
    expect(
      getSendEmailBrandKitEditHref({ organizationId: "org1", canEditBrandKits: true, brandKitId: undefined })
    ).toBeNull();
    expect(
      getSendEmailBrandKitEditHref({ organizationId: null, canEditBrandKits: true, brandKitId: "aeg" })
    ).toBeNull();
  });
});
