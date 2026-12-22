import { type TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import { extractTranslatableStrings } from "./utils";

describe("multi-language survey utils", () => {
  test("extracts every text of every element type, in survey order, with its path, label and owner", () => {
    // Echoes the key and its options, so a field's label is checked without a translation table.
    const keyT = ((key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key) as unknown as TFunction;

    const strings = extractTranslatableStrings(EVERY_TEXT_SURVEY, keyT).map(
      ({ path, displayId, fieldLabel, elementId, isRichText }) => [
        path,
        displayId,
        fieldLabel,
        elementId,
        isRichText,
      ]
    );

    expect(strings).toEqual([
      ["welcomeCard.headline", "W", "common.headline", "start", true],
      ["welcomeCard.subheader", "W", "common.subheader", "start", true],
      ["welcomeCard.buttonLabel", "W", "workspace.surveys.edit.button_label", "start", false],
      ["blocks.0.buttonLabel", "1", "workspace.surveys.edit.button_label", "block-1", false],
      ["blocks.0.backButtonLabel", "1", "workspace.surveys.edit.back_button_label", "block-1", false],
      ["blocks.0.elements.0.headline", "1.1", "common.headline", "open", true],
      ["blocks.0.elements.0.subheader", "1.1", "common.subheader", "open", true],
      ["blocks.0.elements.0.imageAltText", "1.1", "workspace.surveys.edit.image_alt_text", "open", false],
      ["blocks.0.elements.0.placeholder", "1.1", "common.placeholder", "open", false],
      ["blocks.0.elements.1.headline", "1.2", "common.headline", "single", true],
      ["blocks.0.elements.1.choices.0.label", "1.2", 'common.choice_n {"n":1}', "single", false],
      ["blocks.0.elements.1.choices.1.label", "1.2", 'common.choice_n {"n":2}', "single", false],
      ["blocks.0.elements.1.choices.2.label", "1.2", 'common.choice_n {"n":3}', "single", false],
      ["blocks.0.elements.1.otherOptionPlaceholder", "1.2", "common.other_placeholder", "single", false],
      ["blocks.1.elements.0.headline", "2.1", "common.headline", "multi", true],
      ["blocks.1.elements.0.choices.0.label", "2.1", 'common.choice_n {"n":1}', "multi", false],
      ["blocks.1.elements.0.choices.1.label", "2.1", 'common.choice_n {"n":2}', "multi", false],
      ["blocks.1.elements.1.headline", "2.2", "common.headline", "nps", true],
      ["blocks.1.elements.1.lowerLabel", "2.2", "workspace.surveys.edit.lower_label", "nps", false],
      ["blocks.1.elements.1.upperLabel", "2.2", "workspace.surveys.edit.upper_label", "nps", false],
      ["blocks.1.elements.2.headline", "2.3", "common.headline", "cta", true],
      ["blocks.1.elements.2.ctaButtonLabel", "2.3", "workspace.surveys.edit.cta_button_label", "cta", false],
      ["blocks.1.elements.3.headline", "2.4", "common.headline", "rating", true],
      ["blocks.1.elements.3.lowerLabel", "2.4", "workspace.surveys.edit.lower_label", "rating", false],
      ["blocks.1.elements.3.upperLabel", "2.4", "workspace.surveys.edit.upper_label", "rating", false],
      ["blocks.1.elements.4.headline", "2.5", "common.headline", "consent", true],
      ["blocks.1.elements.4.label", "2.5", "common.label", "consent", false],
      ["blocks.1.elements.5.headline", "2.6", "common.headline", "pictures", true],
      [
        "blocks.1.elements.5.choices.0.imageAltText",
        "2.6",
        'workspace.surveys.edit.image_alt_text_choice_n {"n":1}',
        "pictures",
        false,
      ],
      ["blocks.1.elements.6.headline", "2.7", "common.headline", "date", true],
      ["blocks.1.elements.6.html", "2.7", "common.html", "date", true],
      ["blocks.1.elements.7.headline", "2.8", "common.headline", "matrix", true],
      ["blocks.1.elements.7.rows.0.label", "2.8", 'common.row_n {"n":1}', "matrix", false],
      ["blocks.1.elements.7.rows.1.label", "2.8", 'common.row_n {"n":2}', "matrix", false],
      ["blocks.1.elements.7.columns.0.label", "2.8", 'common.column_n {"n":1}', "matrix", false],
      ["blocks.1.elements.7.columns.1.label", "2.8", 'common.column_n {"n":2}', "matrix", false],
      ["blocks.1.elements.8.headline", "2.9", "common.headline", "address", true],
      [
        "blocks.1.elements.8.addressLine1.placeholder",
        "2.9",
        'common.field_placeholder {"field":"workspace.surveys.edit.address_line_1"}',
        "address",
        false,
      ],
      [
        "blocks.1.elements.8.city.placeholder",
        "2.9",
        'common.field_placeholder {"field":"workspace.surveys.edit.city"}',
        "address",
        false,
      ],
      [
        "blocks.1.elements.8.state.placeholder",
        "2.9",
        'common.field_placeholder {"field":"workspace.surveys.edit.state"}',
        "address",
        false,
      ],
      [
        "blocks.1.elements.8.zip.placeholder",
        "2.9",
        'common.field_placeholder {"field":"workspace.surveys.edit.zip"}',
        "address",
        false,
      ],
      [
        "blocks.1.elements.8.country.placeholder",
        "2.9",
        'common.field_placeholder {"field":"workspace.surveys.edit.country"}',
        "address",
        false,
      ],
      ["blocks.1.elements.9.headline", "2.10", "common.headline", "ranking", true],
      ["blocks.1.elements.9.choices.0.label", "2.10", 'common.choice_n {"n":1}', "ranking", false],
      ["blocks.1.elements.9.choices.1.label", "2.10", 'common.choice_n {"n":2}', "ranking", false],
      ["blocks.1.elements.10.headline", "2.11", "common.headline", "contact", true],
      [
        "blocks.1.elements.10.firstName.placeholder",
        "2.11",
        'common.field_placeholder {"field":"workspace.surveys.edit.first_name"}',
        "contact",
        false,
      ],
      [
        "blocks.1.elements.10.lastName.placeholder",
        "2.11",
        'common.field_placeholder {"field":"workspace.surveys.edit.last_name"}',
        "contact",
        false,
      ],
      [
        "blocks.1.elements.10.email.placeholder",
        "2.11",
        'common.field_placeholder {"field":"common.email"}',
        "contact",
        false,
      ],
      [
        "blocks.1.elements.10.phone.placeholder",
        "2.11",
        'common.field_placeholder {"field":"common.phone"}',
        "contact",
        false,
      ],
      [
        "blocks.1.elements.10.company.placeholder",
        "2.11",
        'common.field_placeholder {"field":"workspace.surveys.edit.company"}',
        "contact",
        false,
      ],
      ["blocks.1.elements.11.headline", "2.12", "common.headline", "csat", true],
      ["blocks.1.elements.11.lowerLabel", "2.12", "workspace.surveys.edit.lower_label", "csat", false],
      ["blocks.1.elements.11.upperLabel", "2.12", "workspace.surveys.edit.upper_label", "csat", false],
      ["blocks.1.elements.12.headline", "2.13", "common.headline", "files", true],
      ["endings.0.headline", "E1", "common.headline", "ending-thanks", true],
      ["endings.0.subheader", "E1", "common.subheader", "ending-thanks", true],
      ["endings.0.imageAltText", "E1", "workspace.surveys.edit.image_alt_text", "ending-thanks", false],
      ["endings.0.buttonLabel", "E1", "workspace.surveys.edit.button_label", "ending-thanks", false],
    ]);
  });
});
