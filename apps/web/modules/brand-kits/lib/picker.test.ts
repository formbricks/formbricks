import { describe, expect, test } from "vitest";
import type { TBrandKitOption } from "./kit-look";
import { getPickerBrandKits, withBrandKitLook } from "./picker";

const kit = (id: string, name: string, overrides: Partial<TBrandKitOption> = {}): TBrandKitOption => ({
  id,
  name,
  styling: { allowStyleOverwrite: true },
  logo: null,
  isWorkspaceDefault: false,
  ...overrides,
});

const AEG = kit("clkitaeg", "AEG", { isWorkspaceDefault: true });
const ELECTROLUX = kit("clkitelx", "Electrolux");
const RETIRED = kit("clkitold", "Retired kit");

describe("getPickerBrandKits", () => {
  test("offers the usable kits, with the current kit picked", () => {
    expect(getPickerBrandKits({ usable: [AEG, ELECTROLUX], current: ELECTROLUX })).toEqual({
      kits: [AEG, ELECTROLUX],
      selected: ELECTROLUX,
    });
  });

  test("keeps showing a current kit that is no longer usable here, so the survey's kit is never hidden", () => {
    expect(getPickerBrandKits({ usable: [AEG, ELECTROLUX], current: RETIRED })).toEqual({
      kits: [RETIRED, AEG, ELECTROLUX],
      selected: RETIRED,
    });
  });

  test("shows only the current kit while the list loads or failed", () => {
    expect(getPickerBrandKits({ usable: undefined, current: AEG })).toEqual({ kits: [AEG], selected: AEG });
  });

  test("takes the list's newer look for the current kit", () => {
    const edited = { ...AEG, styling: { allowStyleOverwrite: false } };
    expect(getPickerBrandKits({ usable: [edited], current: AEG }).selected).toBe(edited);
  });
});

describe("withBrandKitLook", () => {
  test("puts the kit's theme and logo where workspace-shaped props read them", () => {
    const logo = { url: "https://cdn.example.com/aeg.png" };
    const workspace = {
      id: "clwork",
      name: "AEG Germany",
      styling: { allowStyleOverwrite: true },
      logo: null,
    };

    expect(withBrandKitLook(workspace, { ...AEG, styling: { allowStyleOverwrite: false }, logo })).toEqual({
      id: "clwork",
      name: "AEG Germany",
      styling: { allowStyleOverwrite: false },
      logo,
    });
  });
});
