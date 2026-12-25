import type { TFunction } from "i18next";
import { GlobeIcon } from "lucide-react";
import { describe, expect, test } from "vitest";
import { ZEmbeddedDataType } from "@formbricks/types/embedded-data";
import { RESERVED_FIELD_CATALOG, listEndingReservedEntries } from "@formbricks/types/embedded-data-resolver";
import {
  EMBEDDED_FIELD_ICON_BY_DATA_TYPE,
  RESERVED_FIELD_ICONS,
  formatReservedFieldValue,
  getReservedFieldIcon,
  getReservedFieldLabel,
} from "./field-display";

/**
 * Returns the key rather than a translation, so an assertion names the key the label resolves
 * through. A label that is a key is localized; one that is words came out of the `default` arm.
 */
const t = ((key: string) => key) as unknown as TFunction;

describe("getReservedFieldLabel", () => {
  test("renders the acronyms the way they are written, not title-cased from the catalog name", () => {
    // The visible reason this helper reaches the pickers at all (ENG-1853): title-casing the catalog
    // name gave `Url`, `Os` and `Utm Campaign` in the editor next to a response table saying `URL`,
    // `OS` and `UTM Campaign` for the very same field.
    expect(getReservedFieldLabel("url", t)).toBe("common.url");
    expect(getReservedFieldLabel("os", t)).toBe("workspace.surveys.responses.os");
    expect(getReservedFieldLabel("ipAddress", t)).toBe("workspace.surveys.responses.ip_address");
  });

  test("splits camelCase names onto their own localized keys", () => {
    expect(getReservedFieldLabel("utmCampaign", t)).toBe("workspace.surveys.responses.utm_campaign");
    expect(getReservedFieldLabel("pagePath", t)).toBe("workspace.surveys.responses.page_path");
    expect(getReservedFieldLabel("pageReferrer", t)).toBe("workspace.surveys.responses.page_referrer");
  });

  test("labels the entries no column shows but a picker offers", () => {
    // `durationSeconds` (response filter) and `language` (mid-survey recall and logic) are both
    // `display: "none"`, so neither is covered by the response table's own keys.
    expect(getReservedFieldLabel("durationSeconds", t)).toBe("workspace.surveys.responses.duration_seconds");
    expect(getReservedFieldLabel("language", t)).toBe("common.language");
  });

  test("every catalog entry a picker can offer has a localized key", () => {
    // A new entry either surface can reach, added without a key here, would read in English in every
    // locale — the `default` arm is a last resort, and this test is what makes shipping one a
    // deliberate act.
    const offerable = [
      ...RESERVED_FIELD_CATALOG.filter(
        // Both readers' axes: the mid-survey pickers offer `availability !== "server"`, the
        // workspace settings page lists `display !== "none"`. Filtering on one left five entries
        // that are already on screen — country, browser, os, deviceType, ipAddress — outside the
        // only test that checks a label exists for them.
        (entry) => entry.availability !== "server" || entry.display !== "none"
      ),
      // The ending recall picker also offers the server entries an ending may read (ENG-6864).
      ...listEndingReservedEntries(RESERVED_FIELD_CATALOG, []),
    ];

    expect(offerable.length).toBeGreaterThan(0);
    for (const entry of offerable) {
      expect(getReservedFieldLabel(entry.name, t)).toContain(".");
    }
  });

  test("an unknown name still reads as a label rather than a raw catalog name", () => {
    // The `default` arm: a catalog entry added later surfaces everywhere with no edit here, in
    // English, until someone gives it a key.
    expect(getReservedFieldLabel("newlyAddedThing", t)).toBe("Newly Added Thing");
  });
});

describe("field icons", () => {
  test("there is an icon for every Embedded Data type", () => {
    // A row with no icon sits a text-width to the left of every other row, so an added dataType has
    // to be a compile error here — and this asserts the map is complete against the schema, not
    // against a list copied from it.
    expect(Object.keys(EMBEDDED_FIELD_ICON_BY_DATA_TYPE).sort()).toStrictEqual(
      [...ZEmbeddedDataType.options].sort()
    );
  });

  test("an auto-captured field with no icon of its own falls back to the generic one", () => {
    expect(getReservedFieldIcon("utmCampaign")).toBe(RESERVED_FIELD_ICONS.utmCampaign);
    // Against the literal, not against another unmapped name: comparing two misses to each other
    // holds for any fallback value, `undefined` included, so it passed with no fallback at all.
    expect(getReservedFieldIcon("aFieldAddedLater")).toBe(GlobeIcon);
  });

  test("every field a picker can offer has an icon of its own, so none takes the fallback", () => {
    // The fallback is `browser`'s and `url`'s globe, so an entry missing from the map does not render
    // iconless in a picker — it renders as a different field. `language` was the one that did.
    // The ending set is the widest a recall picker offers: the mid-survey set plus Response ID (ENG-6864).
    const reachable = listEndingReservedEntries(RESERVED_FIELD_CATALOG, []);

    expect(reachable.map((entry) => entry.name)).toContain("responseId");
    expect(reachable.filter((entry) => RESERVED_FIELD_ICONS[entry.name] === undefined)).toEqual([]);
  });
});

describe("formatReservedFieldValue", () => {
  test("shows time on site with its unit, in the viewer's locale", () => {
    expect(formatReservedFieldValue("visitTimeOnSite", "146", "en-US")).toBe("146 sec");
    // French separates the unit with a narrow no-break space.
    expect(formatReservedFieldValue("visitTimeOnSite", "146", "fr-FR")).toMatch(/^146\ss$/);
  });

  test("leaves every other field, and a value that is not a number, as it is", () => {
    expect(formatReservedFieldValue("visitPagesViewed", "4", "en-US")).toBe("4");
    expect(formatReservedFieldValue("visitTimeOnSite", "n/a", "en-US")).toBe("n/a");
  });
});
