import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import enUS from "@/locales/en-US.json";
import { getBrandKitCopyNotice, getCopyTargetBrandKitNotices } from "./brand-kit-notice";

// The en-US wording itself, so the test reads the dialog's sentence as a user sees it.
const t = ((key: string, params: Record<string, string>) => {
  const message = key
    .split(".")
    .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], enUS);
  return String(message).replaceAll(/\{(\w+)\}/g, (_, name: string) => params[name]);
}) as unknown as TFunction;

describe("getBrandKitCopyNotice", () => {
  test("says which kit the copy uses when its source's kit isn't available in the target", () => {
    const copy = {
      id: "s1",
      workspaceId: "w1",
      brandKitNotice: { kitName: "AEG", workspaceName: "Sweden", fallbackKitName: "Electrolux" },
    };

    expect(getBrandKitCopyNotice(copy, t)).toBe(
      "AEG isn't available in Sweden, so this copy uses Electrolux."
    );
  });

  test("says nothing when the copy kept its kit", () => {
    expect(getBrandKitCopyNotice({ id: "s1", workspaceId: "w1" }, t)).toBeNull();
  });
});

// ENG-7664: "The copy dialog says when the kit changed" — before the copy, per selected workspace.
describe("getCopyTargetBrandKitNotices", () => {
  const kit = (id: string, name: string, isWorkspaceDefault = false) =>
    ({ id, name, isWorkspaceDefault }) as never;

  test("names each selected workspace where the survey's kit can't be used, and the kit the copy gets", () => {
    const notices = getCopyTargetBrandKitNotices(
      {
        sourceKitId: "aeg",
        targets: [
          { workspaceName: "Sweden", kits: [kit("electrolux", "Electrolux", true)] },
          { workspaceName: "Austria", kits: [kit("aeg", "AEG"), kit("austria", "Austria", true)] },
          { workspaceName: "Loading", kits: undefined },
        ],
      },
      t
    );

    expect(notices).toEqual([
      "The survey's brand kit isn't available in Sweden, so the copy there will use Electrolux.",
    ]);
  });

  test("says nothing while the survey's kit is unknown", () => {
    expect(
      getCopyTargetBrandKitNotices(
        { sourceKitId: undefined, targets: [{ workspaceName: "Sweden", kits: [kit("x", "X", true)] }] },
        t
      )
    ).toEqual([]);
  });
});
