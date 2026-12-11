import { describe, expect, test } from "vitest";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { SurveyImportInputError } from "@/modules/survey/import/core/errors";
import { DE, EN, SURVEY, codes, elementOf, exported, importSheet, t } from "./__fixtures__/apply-sheet";
import { rowOf } from "./__fixtures__/edit-sheet";
import { EXCEL_EXPORT_MAX_CELL_CHARS } from "./limits";

describe("applyExcelExport: texts", () => {
  test("changes nothing for a sheet as it was exported", async () => {
    const applied = await importSheet((rows) => rows);

    expect(applied.survey.blocks).toEqual(SURVEY.blocks);
    expect(applied.survey.welcomeCard).toEqual(SURVEY.welcomeCard);
    expect(applied.issues).toEqual([{ code: "texts_updated", severity: "info", params: { count: 0 } }]);
  });

  test("writes a cell that differs from the survey into its text, in its language", async () => {
    const applied = await importSheet((rows) => {
      rows[rowOf(rows, "element.open.placeholder")][DE] = "Schreib hier";
      rows[rowOf(rows, "element.single.choice.no.label")][EN] = "Nope";
      return rows;
    });

    expect(elementOf(applied.survey, "open").placeholder).toEqual({
      default: "Type here",
      de: "Schreib hier",
    });
    expect((elementOf(applied.survey, "single").choices as { label: unknown }[])[1].label).toEqual({
      default: "Nope",
      de: "Nein",
    });
    expect(applied.issues[0]).toEqual({ code: "texts_updated", severity: "info", params: { count: 2 } });
  });

  test("leaves a text alone when its cell is emptied, and every text whose row was deleted", async () => {
    const applied = await importSheet((rows) => {
      rows[rowOf(rows, "element.open.headline")][DE] = "";
      return rows.filter((row) => !row[0].startsWith("element.nps."));
    });

    expect(applied.survey.blocks).toEqual(SURVEY.blocks);
  });

  test("fills a translation the survey did not have", async () => {
    const applied = await importSheet((rows) => {
      rows[rowOf(rows, "element.pictures.choice.mug-a.imageAltText")][DE] = "Blaue Tasse";
      return rows;
    });

    const choices = elementOf(applied.survey, "pictures").choices as { imageAltText?: unknown }[];
    expect(choices[0].imageAltText).toEqual({ default: "Blue mug", de: "Blaue Tasse" });
  });

  test("stores an edited headline as paragraphs of escaped text, flagging formatting it had", async () => {
    const applied = await importSheet((rows) => {
      rows[rowOf(rows, "welcomeCard.subheader")][EN] = "Glad <you> are here\nTruly";
      rows[rowOf(rows, "element.open.subheader")][EN] = "Be very honest";
      return rows;
    });

    expect(applied.survey.welcomeCard.subheader).toEqual({
      default: "<p>Glad &lt;you&gt; are here</p><p>Truly</p>",
      de: "<p>Schön, dass du <b>da</b> bist</p>",
    });
    expect(elementOf(applied.survey, "open").subheader).toEqual({
      default: "<p>Be very honest</p>",
      de: "<p>Sei ehrlich</p>",
    });
    // Only the welcome card's text had formatting to lose.
    expect(applied.issues.filter((issue) => issue.code === "sheet_formatting_dropped")).toHaveLength(1);
  });

  test("shows a plain text as typed when it would parse as HTML", async () => {
    const applied = await importSheet((rows) => {
      rows[rowOf(rows, "element.single.choice.yes.label")][EN] = 'Yes <img src=x onerror="alert(1)">';
      return rows;
    });

    const label = (elementOf(applied.survey, "single").choices as { label: Record<string, string> }[])[0]
      .label.default;
    expect(label).toBe('Yes \uFF1Cimg src=x onerror="alert(1)">');
    expect(codes(applied)).toContain("markup_escaped");
  });

  /** A survey whose consent headline recalls `count` hidden fields, and its sheet with that cell edited. */
  const importManyRecalls = async (count: number) => {
    const survey = structuredClone(SURVEY);
    const ids = Array.from({ length: count }, (_, index) => `field${index}`);
    survey.hiddenFields = { enabled: true, fieldIds: ids };
    const consent = survey.blocks[1].elements.find((element) => element.id === "consent") as unknown as {
      headline: Record<string, string>;
    };
    consent.headline = { default: ids.map((id) => `#recall:${id}/fallback:x#`).join(" "), de: "Danke" };
    const applied = await importSheet(
      (rows) => {
        rows[rowOf(rows, "element.consent.headline")][EN] += " edited";
        rows[rowOf(rows, "element.consent.headline")][DE] = "Danke schön";
        return rows;
      },
      { survey }
    );
    return { ids, before: consent.headline, after: elementOf(applied.survey, "consent").headline, applied };
  };

  test("turns back every @Label of a text recalling 64 different answers", async () => {
    const { ids, after } = await importManyRecalls(64);

    const stored = after.default;
    expect([...stored.matchAll(/#recall:(field\d+)\//g)].map(([, id]) => id)).toEqual(ids);
    expect(stored.endsWith(" edited")).toBe(true);
  });

  test("leaves the edit of a text recalling more than 64 answers out, rather than turn any into text", async () => {
    const { before, after, applied } = await importManyRecalls(65);

    // The English edit is left out whole; the German one, which recalls nothing, still applies.
    expect(after).toEqual({ ...before, de: "Danke schön" });
    expect(applied.issues).toContainEqual({
      code: "sheet_text_not_imported",
      severity: "warning",
      params: expect.objectContaining({ language: "en", cause: "too_many_recalls", max: 64 }),
    });
  });

  test("turns an @Label back into its recall in a text of several paragraphs", async () => {
    const survey = structuredClone(SURVEY);
    const consent = survey.blocks[1].elements.find((element) => element.id === "consent") as unknown as {
      headline: Record<string, string>;
    };
    consent.headline = { default: "<p>Thanks #recall:open/fallback:friend#</p><p>agree?</p>", de: "Danke" };

    const applied = await importSheet(
      (rows) => {
        rows[rowOf(rows, "element.consent.headline")][EN] = "Thank you @What should we improve?\nagree?";
        return rows;
      },
      { survey }
    );

    expect(elementOf(applied.survey, "consent").headline.default).toBe(
      "<p>Thank you #recall:open/fallback:friend#</p><p>agree?</p>"
    );
  });

  test("leaves out the edit of a text whose two recalls show the same @Label, rather than merge them", async () => {
    const survey = structuredClone(SURVEY);
    const consent = survey.blocks[1].elements.find((element) => element.id === "consent") as unknown as {
      headline: Record<string, string>;
    };
    // The same question recalled with two fallbacks: both show as "@What should we improve?".
    const stored = "#recall:open/fallback:a# or #recall:open/fallback:b#?";
    consent.headline = { default: stored, de: "Danke" };

    const applied = await importSheet(
      (rows) => {
        rows[rowOf(rows, "element.consent.headline")][EN] += " Agree?";
        return rows;
      },
      { survey }
    );

    expect(elementOf(applied.survey, "consent").headline.default).toBe(stored);
    expect(applied.issues).toContainEqual({
      code: "sheet_text_not_imported",
      severity: "warning",
      params: { row: expect.any(Number), language: "en", cause: "ambiguous_recalls" },
    });
  });

  test("reads back a recall a text holds twice, the same token both times", async () => {
    const survey = structuredClone(SURVEY);
    const consent = survey.blocks[1].elements.find((element) => element.id === "consent") as unknown as {
      headline: Record<string, string>;
    };
    consent.headline = { default: "#recall:open/fallback:a# and #recall:open/fallback:a#", de: "Danke" };

    const applied = await importSheet(
      (rows) => {
        rows[rowOf(rows, "element.consent.headline")][EN] += "!";
        return rows;
      },
      { survey }
    );

    expect(elementOf(applied.survey, "consent").headline.default).toBe(
      "#recall:open/fallback:a# and #recall:open/fallback:a#!"
    );
  });

  test("turns an @Label back into the recall it shows", async () => {
    const survey = structuredClone(SURVEY);
    const consent = survey.blocks[1].elements.find((element) => element.id === "consent") as unknown as {
      headline: Record<string, string>;
    };
    consent.headline = { default: "Thanks #recall:open/fallback:friend#, agree?", de: "Danke" };

    const applied = await importSheet(
      (rows) => {
        rows[rowOf(rows, "element.consent.headline")][EN] = "Thank you @What should we improve?, agree?";
        return rows;
      },
      { survey }
    );

    expect(elementOf(applied.survey, "consent").headline).toEqual({
      default: "Thank you #recall:open/fallback:friend#, agree?",
      de: "Danke",
    });
  });

  test("finds a language column by its header after it was moved, and reports one whose header changed", async () => {
    const applied = await importSheet((rows) =>
      rows.map((row, index) => {
        const [key, id, type, en, de, logic] = row;
        // German moved before English, and the English header renamed.
        const next = [key, id, type, de, en, logic];
        if (index === 0) next[DE] = "English";
        if (row[0] === "element.open.headline") next[EN] = "Was sollen wir besser machen?";
        return next;
      })
    );

    expect(elementOf(applied.survey, "open").headline).toEqual({
      default: "What should we improve?",
      de: "Was sollen wir besser machen?",
    });
    expect(applied.issues).toContainEqual({
      code: "sheet_language_skipped",
      severity: "warning",
      params: { code: "en", cause: "column_missing" },
    });
  });

  test("skips a row whose text the survey no longer has, and a repeated row", async () => {
    const applied = await importSheet((rows) => {
      const open = rows[rowOf(rows, "element.open.headline")];
      return [...rows, ["element.gone.headline", "gone", "Free text", "Gone", "", ""], [...open]];
    });

    expect(applied.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "sheet_row_skipped",
          params: expect.objectContaining({ cause: "unknown_key" }),
        }),
        expect.objectContaining({
          code: "sheet_row_skipped",
          params: expect.objectContaining({ cause: "duplicate_key" }),
        }),
      ])
    );
  });

  test("refuses another survey's sheet even when both have a welcome card, whose keys hold no id", async () => {
    const other = {
      ...SURVEY,
      id: "clsurvey0000000000000002",
      blocks: [],
      endings: [],
    } as unknown as TSurvey;

    await expect(
      importSheet(
        (rows) => {
          rows[rowOf(rows, "welcomeCard.headline")][EN] = "Hijacked";
          return rows;
        },
        { survey: other, bytes: exported() }
      )
    ).rejects.toThrow(SurveyImportInputError);
  });

  test("counts a text changed in two languages once", async () => {
    const applied = await importSheet((rows) => {
      rows[rowOf(rows, "element.open.placeholder")][EN] = "Write here";
      rows[rowOf(rows, "element.open.placeholder")][DE] = "Schreib hier";
      return rows;
    });

    expect(applied.issues[0]).toEqual({ code: "texts_updated", severity: "info", params: { count: 1 } });
  });

  test("leaves a text the export cut to fit its cell as it is, saying it can't come back from the sheet", async () => {
    const long = structuredClone(SURVEY);
    const open = long.blocks[0].elements.find((element) => element.id === "open") as TSurveyElement & {
      placeholder: Record<string, string>;
    };
    const whole = "x".repeat(40_000);
    open.placeholder = { default: whole, de: "Schreib" };

    const applied = await importSheet(
      (rows) => {
        rows[rowOf(rows, "element.open.placeholder")][EN] = "Short again";
        rows[rowOf(rows, "element.open.placeholder")][DE] = "Kurz";
        return rows;
      },
      { survey: long }
    );

    expect(elementOf(applied.survey, "open").placeholder).toEqual({ default: whole, de: "Kurz" });
    expect(applied.issues).toContainEqual({
      code: "sheet_text_not_imported",
      severity: "warning",
      params: expect.objectContaining({ language: "en", cause: "cut_on_export" }),
    });
  });

  test("leaves a text cut at an emoji as it is: the cut drops a unit more than the cell's limit", async () => {
    const long = structuredClone(SURVEY);
    const open = long.blocks[0].elements.find((element) => element.id === "open") as TSurveyElement & {
      placeholder: Record<string, string>;
    };
    // The cut ends where the suffix starts; an emoji whose first half falls there is dropped whole.
    const cutAt = EXCEL_EXPORT_MAX_CELL_CHARS - t("workspace.surveys.export.excel.truncated").length;
    const whole = `${"x".repeat(cutAt - 1)}😀${"y".repeat(100)}`;
    open.placeholder = { default: whole, de: "Schreib" };

    const applied = await importSheet(
      (rows) => {
        expect(rows[rowOf(rows, "element.open.placeholder")][EN]).toHaveLength(
          EXCEL_EXPORT_MAX_CELL_CHARS - 1
        );
        rows[rowOf(rows, "element.open.placeholder")][EN] = "Short again";
        return rows;
      },
      { survey: long }
    );

    expect((elementOf(applied.survey, "open").placeholder as Record<string, string>).default).toBe(whole);
    expect(applied.issues).toContainEqual({
      code: "sheet_text_not_imported",
      severity: "warning",
      params: expect.objectContaining({ language: "en", cause: "cut_on_export" }),
    });
  });

  test("writes the first column into the default text when the survey has no languages", async () => {
    const plain = { ...structuredClone(SURVEY), languages: [] } as TSurvey;
    const applied = await importSheet(
      (rows) => {
        rows[rowOf(rows, "element.open.placeholder")][EN] = "Write here";
        return rows;
      },
      { survey: plain }
    );

    expect((elementOf(applied.survey, "open").placeholder as Record<string, string>).default).toBe(
      "Write here"
    );
  });

  test("writes the first column into the default text when the survey lost its languages after the export", async () => {
    const plain = { ...structuredClone(SURVEY), languages: [] } as TSurvey;
    const applied = await importSheet(
      (rows) => {
        rows[rowOf(rows, "element.open.placeholder")][EN] = "Write here";
        return rows;
      },
      { survey: plain, bytes: exported(SURVEY) }
    );

    expect((elementOf(applied.survey, "open").placeholder as Record<string, string>).default).toBe(
      "Write here"
    );
    expect(applied.issues).toContainEqual(
      expect.objectContaining({
        code: "sheet_language_skipped",
        params: { code: "de", cause: "not_in_survey" },
      })
    );
  });

  test("refuses a sheet none of whose rows is a text of the survey", async () => {
    const other = {
      ...SURVEY,
      id: "clsurvey0000000000000002",
      welcomeCard: { ...SURVEY.welcomeCard, enabled: false },
      blocks: [],
      endings: [],
    } as unknown as TSurvey;

    await expect(importSheet((rows) => rows, { survey: other, bytes: exported() })).rejects.toMatchObject({
      invalidParams: [expect.objectContaining({ code: "excel_export_other_survey" })],
    });
  });
});
