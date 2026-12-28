import { embeddedField } from "./__mocks__/recall-setup";
import { describe, expect, test } from "vitest";
import { RESERVED_FIELD_CATALOG, mergeReservedValues } from "@formbricks/types/embedded-data-resolver";
import { TResponseData } from "@formbricks/types/responses";
import { TSurvey } from "@formbricks/types/surveys/types";
import { createReservedFieldLabeler, getReservedFieldLabel } from "@/modules/embedded-data/lib/field-display";
import { createIcuTranslate } from "@/modules/survey/excel-export/__fixtures__/translate";
import {
  getFallbackValues,
  getRecallItemLabel,
  getRecallItems,
  headlineToRecall,
  parseRecallInfo,
  recallToHeadline,
} from "./recall";

const labelField = createReservedFieldLabeler(createIcuTranslate("en-US"));

describe("recall utility functions", () => {
  describe("getRecallItems", () => {
    test("has no label for an id the survey doesn't know", () => {
      const survey = {
        blocks: [{ id: "b1", elements: [{ id: "id1", headline: { en: "Question One" } }] }],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;

      expect(getRecallItemLabel("unknown", survey, "en", labelField)).toBeUndefined();
      expect(getRecallItems("Hi #recall:unknown/fallback:x#", survey, "en", labelField)).toEqual([]);
    });

    test("extracts recall items from text", () => {
      const text = "Text with #recall:id1/fallback:val1# and #recall:id2/fallback:val2#";
      const survey: TSurvey = {
        blocks: [
          {
            id: "b1",
            elements: [
              { id: "id1", headline: { en: "Question One" } },
              { id: "id2", headline: { en: "Question Two" } },
            ],
          },
        ],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;

      const result = getRecallItems(text, survey, "en", labelField);

      expect(result).toHaveLength(2);
      expect(result[0].id).toBe("id1");
      expect(result[0].label).toBe("Question One");
      expect(result[0].type).toBe("element");
      expect(result[1].id).toBe("id2");
      expect(result[1].label).toBe("Question Two");
      expect(result[1].type).toBe("element");
    });

    test("handles hidden fields in recall items", () => {
      const text = "Text with #recall:hidden1/fallback:val1#";
      const survey: TSurvey = {
        blocks: [],
        embeddedFields: [embeddedField("hidden1", "hidden1", "ingested")],
      } as unknown as TSurvey;

      const result = getRecallItems(text, survey, "en", labelField);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("hidden1");
      expect(result[0].type).toBe("hiddenField");
    });

    test("handles variables in recall items", () => {
      const text = "Text with #recall:var1/fallback:val1#";
      const survey: TSurvey = {
        blocks: [],
        embeddedFields: [embeddedField("var1", "Variable One", "computed")],
      } as unknown as TSurvey;

      const result = getRecallItems(text, survey, "en", labelField);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("var1");
      expect(result[0].label).toBe("Variable One");
      expect(result[0].type).toBe("variable");
    });

    test("returns empty array when no recall items are found", () => {
      const text = "Text with no recall items";
      const survey: TSurvey = {} as TSurvey;

      const result = getRecallItems(text, survey, "en", labelField);
      expect(result).toEqual([]);
    });

    // ENG-2931: a half-deleted token must not yield a recall item. `recallToHeadline` leaves it as
    // raw text, so an item here is one whose `@Label` the editor can never find in the rendered
    // text — the precondition for RecallWrapper's unbounded update loop.
    test("ignores a token whose closing # was deleted", () => {
      const survey: TSurvey = {
        blocks: [{ id: "b1", elements: [{ id: "q1", headline: { en: "Name" } }] }],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;

      const broken = "Hi #recall:q1/fallback:there welcome";
      expect(recallToHeadline({ en: broken }, survey, false, "en").en).toBe(broken);
      expect(getRecallItems(broken, survey, "en", labelField)).toEqual([]);

      // Control: the intact token still resolves, and still renders as @Name.
      const intact = "Hi #recall:q1/fallback:there# welcome";
      expect(recallToHeadline({ en: intact }, survey, false, "en").en).toBe("Hi @Name welcome");
      expect(getRecallItems(intact, survey, "en", labelField)).toHaveLength(1);
    });

    // ENG-7858: the label of a recalled headline that holds an incomplete token is built by
    // `replaceRecallInfoWithUnderline`, which never returned before the fix.
    test("labels a recalled headline that holds an incomplete token, leaving it as typed", () => {
      const survey: TSurvey = {
        blocks: [{ id: "b1", elements: [{ id: "q1", headline: { en: "Name #recall:" } }] }],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;
      const text = "Hi #recall:q1/fallback:there# welcome";

      expect(getRecallItems(text, survey, "en", labelField)).toEqual([
        { id: "q1", label: "Name #recall:", type: "element" },
      ]);
      // The rendered text carries `@` and the same label, so the editor keeps the item.
      expect(recallToHeadline({ en: text }, survey, false, "en").en).toBe("Hi @Name #recall: welcome");
    });

    // ENG-7858: `___` inserted where an incomplete token stood can complete it (`#recall:a` + `___` +
    // `/fallback:z#`). The one-pass label keeps that text as typed, and the editor's chip has to be
    // built from the label as resolved: parsing it again would look up an id (`a___`) nobody declared
    // and drop the chip.
    test("keeps the label as printed when blanking a nested token makes it token-shaped", () => {
      const survey: TSurvey = {
        blocks: [
          {
            id: "b1",
            elements: [
              { id: "a", headline: { en: "First" } },
              { id: "b", headline: { en: "Second" } },
              { id: "q1", headline: { en: "#recall:a#recall:b/fallback:y#/fallback:z#" } },
            ],
          },
        ],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;
      const text = "Hi #recall:q1/fallback:there#";

      const [item] = getRecallItems(text, survey, "en", labelField);
      expect(item.label).toBe("#recall:a___/fallback:z#");
      // The editor prints `@` and exactly this label, so its chip lines up with the rendered text.
      expect(recallToHeadline({ en: text }, survey, false, "en").en).toBe(`Hi @${item.label}`);
    });

    test("ignores a token that has lost its fallback tail but keeps a later complete one", () => {
      const survey: TSurvey = {
        blocks: [
          {
            id: "b1",
            elements: [
              { id: "q1", headline: { en: "Name" } },
              { id: "q2", headline: { en: "City" } },
            ],
          },
        ],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;

      const result = getRecallItems("Hi #recall:q1 from #recall:q2/fallback:x#", survey, "en", labelField);
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("q2");
    });
  });

  /**
   * ENG-1837: a recall token's label and type come from the survey's Embedded Data definitions
   * instead of `hiddenFields.fieldIds` and `variables`. ENG-2628: from the ROWS, the one read every
   * other reader makes — the editor's cards write them now, so the picker that puts `@label` into
   * the text and these functions that read it back see the same list again. The precedence
   * (ingested → element → computed) is load-bearing and unchanged.
   */
  describe("recall items resolve through the survey's Embedded Data rows", () => {
    test("labels a token from the rows, ignoring what the legacy columns still say", () => {
      // The columns are the survey's last-saved projection and are re-derived from the rows on every
      // write. A reader that took a name from them would show the author something the survey no
      // longer declares.
      const survey = {
        blocks: [],
        hiddenFields: { fieldIds: ["hidden1"] },
        variables: [{ id: "var1", name: "Stale Column Name", type: "text", value: "" }],
        embeddedFields: [
          embeddedField("var1", "Renamed Variable", "computed"),
          embeddedField("hidden1", "hidden1", "ingested"),
        ],
      } as unknown as TSurvey;

      const result = getRecallItems(
        "Text with #recall:var1/fallback:a# and #recall:hidden1/fallback:b#",
        survey,
        "en",
        labelField
      );

      expect(result).toEqual([
        { id: "var1", label: "Renamed Variable", type: "variable" },
        { id: "hidden1", label: "hidden1", type: "hiddenField" },
      ]);
    });

    test("leaves a token the rows do not declare unclassified", () => {
      // The legacy column still lists `hidden2`; the rows do not, so the survey does not declare it.
      // An unclassified token is dropped and the editor renders the raw `#recall:…#` tag — which is
      // the correct outcome for a field that is not there.
      const survey = {
        blocks: [],
        hiddenFields: { fieldIds: ["hidden1", "hidden2"] },
        variables: [],
        embeddedFields: [embeddedField("hidden1", "hidden1", "ingested")],
      } as unknown as TSurvey;

      expect(getRecallItems("Text with #recall:hidden2/fallback:b#", survey, "en", labelField)).toEqual([]);
    });

    test("a storage key that also matches an element id still resolves as a hidden field", () => {
      const survey = {
        blocks: [{ id: "b1", elements: [{ id: "shared", headline: { en: "Question headline" } }] }],
        embeddedFields: [embeddedField("shared", "shared", "ingested")],
      } as unknown as TSurvey;

      const result = getRecallItems("Text with #recall:shared/fallback:x#", survey, "en", labelField);

      expect(result).toEqual([{ id: "shared", label: "shared", type: "hiddenField" }]);
    });

    test("an element wins over a computed field on a colliding key", () => {
      const survey = {
        blocks: [{ id: "b1", elements: [{ id: "shared", headline: { en: "Question headline" } }] }],
        embeddedFields: [embeddedField("shared", "Variable One", "computed")],
      } as unknown as TSurvey;

      const result = getRecallItems("Text with #recall:shared/fallback:x#", survey, "en", labelField);

      expect(result).toEqual([{ id: "shared", label: "Question headline", type: "element" }]);
    });
  });

  describe("reserved fields in recall (ENG-1840)", () => {
    test("saved Survey info chips match the picker in the editor locale and round-trip unchanged", () => {
      const survey = { blocks: [], embeddedFields: [] } as unknown as TSurvey;
      const translate = createIcuTranslate("de-DE");
      const labelInGerman = createReservedFieldLabeler(translate);

      for (const { name } of RESERVED_FIELD_CATALOG) {
        const token = `#recall:${name}/fallback:example#`;
        const label = getReservedFieldLabel(name, translate);
        const items = getRecallItems(token, survey, "default", labelInGerman);
        const headline = recallToHeadline(
          { default: token },
          survey,
          false,
          "default",
          labelInGerman
        ).default;

        expect(items).toEqual([{ id: name, label, type: "reserved" }]);
        expect(getRecallItemLabel(name, survey, "default", labelInGerman)).toBe(label);
        expect(headline).toBe(`@${label}`);
        expect(headlineToRecall(headline, items, getFallbackValues(token))).toBe(token);
      }
    });

    test("literal text after Source does not swap it with the following Source UTM chip", () => {
      const survey = { blocks: [], embeddedFields: [] } as unknown as TSurvey;
      const saved = "#recall:source/fallback:x# UTM and #recall:utmSource/fallback:y#";
      const french = createReservedFieldLabeler(createIcuTranslate("fr-FR"));
      const items = getRecallItems(saved, survey, "default", french);
      const text = recallToHeadline({ default: saved }, survey, false, "default", french).default;

      expect(headlineToRecall(`${text}!`, items, getFallbackValues(saved))).toBe(`${saved}!`);

      const withUrl = getRecallItems(`${saved} #recall:url/fallback:home#`, survey, "default", french);
      expect(headlineToRecall(text, withUrl, getFallbackValues(saved))).toBe(saved);
    });

    test("deleting Source leaves the French Source UTM chip and fallback intact", () => {
      const survey = { blocks: [], embeddedFields: [] } as unknown as TSurvey;
      const saved = "?s=#recall:source/fallback:x#&u=#recall:utmSource/fallback:y#";
      const items = getRecallItems(
        saved,
        survey,
        "default",
        createReservedFieldLabeler(createIcuTranslate("fr-FR"))
      );

      expect(headlineToRecall("?s=&u=@Source UTM", items, getFallbackValues(saved))).toBe(
        "?s=&u=#recall:utmSource/fallback:y#"
      );
    });

    test("a reserved token is labelled and typed, not left as a raw tag", () => {
      // `getRecallItems` drops any id it cannot label, and the editor then renders the untouched
      // `#recall:country/fallback:x#` as literal text. This is the test that catches that.
      const survey = {
        blocks: [],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;

      const result = getRecallItems(
        "You are in #recall:country/fallback:your-country#",
        survey,
        "en",
        labelField
      );

      expect(result).toEqual([{ id: "country", label: "Country", type: "reserved" }]);
      expect(result[0].label).not.toContain("#recall:");
    });

    test("a declared field of the same name shadows the reserved entry", () => {
      // The grandfather rule, label side: a survey that already declares `country` keeps showing its
      // own field, so the author never sees two identically-named rows.
      const survey = {
        blocks: [],
        embeddedFields: [embeddedField("country", "country", "ingested")],
      } as unknown as TSurvey;

      const result = getRecallItems("You are in #recall:country/fallback:x#", survey, "en", labelField);

      expect(result).toEqual([{ id: "country", label: "country", type: "hiddenField" }]);
    });

    test("an unknown reserved-looking name stays unresolved", () => {
      const survey = {
        blocks: [],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;

      expect(getRecallItems("#recall:notACatalogEntry/fallback:x#", survey, "en", labelField)).toEqual([]);
    });
  });

  describe("the grandfather rule at value-resolution time (ENG-1840)", () => {
    // These exercise `mergeReservedValues` — the one expression the guarantee rests on. Flip the two
    // spreads there and the second test goes red:
    //   pnpm --filter=@formbricks/web test lib/utils/recall.recall-items.test.ts
    const reserved = { country: "DE", url: "https://app.test/s/abc" };

    test("a reserved token resolves from the projected value", () => {
      const result = parseRecallInfo(
        "You are in #recall:country/fallback:your-country#",
        mergeReservedValues(reserved, {})
      );

      expect(result).toBe("You are in DE");
    });

    test("a survey declaring its own `country` resolves from response.data instead", () => {
      const responseData: TResponseData = { country: "Declared answer" };

      const result = parseRecallInfo(
        "You are in #recall:country/fallback:your-country#",
        mergeReservedValues(reserved, responseData)
      );

      expect(result).toBe("You are in Declared answer");
      expect(result).not.toContain("DE");
    });

    test("shadowing is per-key: other reserved values still resolve", () => {
      const result = parseRecallInfo(
        "#recall:country/fallback:a# at #recall:url/fallback:b#",
        mergeReservedValues(reserved, { country: "Declared answer" })
      );

      expect(result).toBe("Declared answer at https://app.test/s/abc");
    });

    test("a declared field that is present but empty still wins", () => {
      // The respondent left the declared hidden field blank. That is an answer, and it must not fall
      // back to reserved metadata just because the string is empty.
      const result = parseRecallInfo(
        "You are in #recall:country/fallback:your-country#",
        mergeReservedValues(reserved, { country: "" })
      );

      // Asserted exactly, not as "does not contain DE": that weaker form also passes on an empty
      // string or an unrendered raw token, neither of which would prove the declared field won.
      expect(result).toBe("You are in your-country");
    });

    test("A DECLARED FIELD WITH NO VALUE AT ALL still owns its name (ENG-2538)", () => {
      // The bug this ticket exists for, at the layer it was visible from. Every test above passes a
      // key that *exists* — the asymmetry that hid it through review, unit tests and E2E. An optional
      // hidden field the respondent never filled has no key at all, so the spread had nothing to lose
      // to and the reserved value survived into respondent-facing copy.
      //
      // The fix is upstream of this call: `buildServerEmbeddedValues` / the renderer's projection now
      // drop an entry the survey declares, so the map handed here has no `url` key. Simulated by
      // omitting it, which is exactly what those functions now produce.
      const withoutDeclaredUrl = { country: "DE" };

      const result = parseRecallInfo(
        "url=#recall:url/fallback:FALLBACK-HIT#",
        mergeReservedValues(withoutDeclaredUrl, {})
      );

      expect(result).toBe("url=FALLBACK-HIT");
      expect(result).not.toContain("app.test");
    });
  });

  describe("getFallbackValues", () => {
    test("extracts fallback values from text", () => {
      const text = "Text #recall:id1/fallback:value1# and #recall:id2/fallback:value2#";
      const result = getFallbackValues(text);

      expect(result).toEqual({
        id1: "value1",
        id2: "value2",
      });
    });

    test("returns empty object when no fallback values are found", () => {
      const text = "Text with no fallback values";
      const result = getFallbackValues(text);
      expect(result).toEqual({});
    });
  });
});
