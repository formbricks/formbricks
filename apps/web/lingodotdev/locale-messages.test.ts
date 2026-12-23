import { IntlMessageFormat } from "intl-messageformat";
import { describe, expect, test } from "vitest";
import enUS from "@/locales/en-US.json";
import { type TBrandKitUseCounts, getBrandKitUses } from "@/modules/brand-kits/lib/display";

/**
 * Both i18next instances (`client.tsx`, `server.ts`) format through `i18next-icu`, which replaces
 * i18next's own `{{name}}` interpolator with ICU MessageFormat. ICU rejects `{{name}}` as a malformed
 * argument, and i18next-icu's fallback on a parse error is to return the raw string — so a
 * `t(key, { name })` on such a message renders the literal placeholder (ENG-3154: the API key rows
 * were announced as "View permissions for {{label}}").
 *
 * Parsed with the same options i18next-icu uses (`ignoreTag`, so `<Trans>` tags pass through). Only
 * en-US is checked: it is the hand-written source, and the other locales are generated from it.
 */
const parse = (message: string) => new IntlMessageFormat(message, "en-US", undefined, { ignoreTag: true });

const flatten = (node: unknown, path: string[] = []): Array<[string, string]> => {
  if (typeof node === "string") return [[path.join("."), node]];
  if (node && typeof node === "object") {
    return Object.entries(node).flatMap(([key, value]) => flatten(value, [...path, key]));
  }
  return [];
};

describe("en-US messages", () => {
  test("every message is valid ICU MessageFormat", () => {
    const invalid = flatten(enUS).filter(([, message]) => {
      try {
        parse(message);
        return false;
      } catch {
        return true;
      }
    });

    expect(invalid).toEqual([]);
  });

  test("Delete page warns only once that the action cannot be undone", () => {
    const description = enUS.workspace.general.this_action_cannot_be_undone;
    const body = parse(enUS.workspace.analysis.dashboards.delete_page_confirmation).format({
      name: "Overview",
    });

    expect([description, body].join(" ").match(/This action cannot be undone\./g)).toHaveLength(1);
  });

  test("a brand kit's save warning and saved toast leave out a count of zero", () => {
    const kits = enUS.workspace.settings.brand_kits;
    const { save_applies: applies, saved } = kits.editor;
    // As `formatBrandKitUses` builds `uses`: each kind's count message, kinds at 0 left out, as one list.
    const formatUses = (counts: TBrandKitUseCounts) =>
      new Intl.ListFormat("en-US", { type: "conjunction" }).format(
        getBrandKitUses(counts).map(
          ({ kind, count }) => parse(kits[`${kind}_count`]).format({ count }) as string
        )
      );
    const counts = [
      { surveyCount: 0, workflowCount: 1, popupCount: 0 },
      { surveyCount: 2, workflowCount: 0, popupCount: 0 },
      { surveyCount: 1, workflowCount: 0, popupCount: 0 },
      { surveyCount: 2, workflowCount: 1, popupCount: 0 },
      { surveyCount: 1, workflowCount: 0, popupCount: 2 },
    ];

    expect(counts.map((use) => parse(applies).format({ uses: formatUses(use) }))).toEqual([
      "Saving changes affects 1 workflow.",
      "Saving changes affects 2 surveys.",
      "Saving changes affects 1 survey.",
      "Saving changes affects 2 surveys and 1 workflow.",
      "Saving changes affects 1 survey and 2 Pop-ups.",
    ]);
    expect(
      [{ surveyCount: 0, workflowCount: 0, popupCount: 0 }, ...counts].map((use) =>
        parse(saved).format({
          total: use.surveyCount + use.workflowCount + use.popupCount,
          uses: formatUses(use),
        })
      )
    ).toEqual([
      "Brand kit saved",
      "Brand kit saved. It's used by 1 workflow.",
      "Brand kit saved. It's used by 2 surveys.",
      "Brand kit saved. It's used by 1 survey.",
      "Brand kit saved. It's used by 2 surveys and 1 workflow.",
      "Brand kit saved. It's used by 1 survey and 2 Pop-ups.",
    ]);
  });

  test("names the contact directory in a disabled workspace's picker hint", () => {
    const hint = parse(enUS.workspace.settings.contact_directories.workspace_in_directory);

    expect(hint.format({ directoryName: "Shared clients" })).toContain("Shared clients");
    expect(hint.format({ directoryName: "Research panel" })).toContain("Research panel");
  });

  test("interpolates the API key label into the row's accessible name", () => {
    expect(parse(enUS.workspace.api_keys.view_permissions_for).format({ label: "Production" })).toBe(
      "View permissions for Production"
    );
  });
});
