import { createId } from "@paralleldrive/cuid2";
import type { TFunction } from "i18next";
import type { TSurveyBlock, TSurveyBlockLogicAction } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type { TConditionGroup } from "@formbricks/types/surveys/logic";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { createIcuTranslate } from "../__fixtures__/translate";
import { createLogicRenderer } from "../logic";

export const VARIABLE_ID = createId();
export const BOOLEAN_VARIABLE_ID = createId();
const NEXT_BLOCK_ID = createId();
export const EMPTY_BLOCK_ID = createId();
export const THANKS_ENDING_ID = createId();
export const REDIRECT_ENDING_ID = createId();
export const UNTITLED_ENDING_ID = createId();

export const element = (id: string, type: TSurveyElementTypeEnum, extra: Record<string, unknown> = {}) => ({
  id,
  type,
  headline: { default: `Headline of ${id}` },
  required: false,
  ...extra,
});

export const BASE_BLOCK = {
  id: createId(),
  name: "Block 1",
  elements: [
    element("fruit", TSurveyElementTypeEnum.MultipleChoiceSingle, {
      choices: [
        { id: "apple", label: { default: "Apple", de: "Apfel" } },
        { id: "pear", label: { default: "<b>Pear</b>" } },
      ],
    }),
    element("toppings", TSurveyElementTypeEnum.MultipleChoiceMulti, {
      choices: [
        { id: "nuts", label: { default: "Nuts" } },
        { id: "cream", label: { default: "Cream" } },
        { id: "fudge", label: { default: "Fudge" } },
      ],
    }),
    element("score", TSurveyElementTypeEnum.NPS),
    element("comment", TSurveyElementTypeEnum.OpenText),
    element("grid", TSurveyElementTypeEnum.Matrix, {
      rows: [{ id: "row-price", label: { default: "Price" } }],
      columns: [
        { id: "col-bad", label: { default: "Bad" } },
        { id: "col-good", label: { default: "Good" } },
      ],
    }),
    element("pics", TSurveyElementTypeEnum.PictureSelection, {
      choices: [
        { id: "pic-a", imageUrl: "https://example.com/a.png" },
        { id: "pic-b", imageUrl: "https://example.com/b.png" },
      ],
    }),
    element("org", TSurveyElementTypeEnum.FormFields, {
      fields: [
        { id: "name", label: { default: "Organization name" }, required: true, inputType: "text" },
        { id: "site", label: { default: "" }, required: false, inputType: "url" },
      ],
    }),
    element("when", TSurveyElementTypeEnum.Date),
    element("terms", TSurveyElementTypeEnum.Consent),
    element("guide", TSurveyElementTypeEnum.CTA),
    element("meeting", TSurveyElementTypeEnum.Cal),
  ],
};

export const SURVEY = {
  blocks: [
    BASE_BLOCK,
    { id: NEXT_BLOCK_ID, name: "Block 2", elements: [element("followup", TSurveyElementTypeEnum.OpenText)] },
    { id: EMPTY_BLOCK_ID, name: "Empty block", elements: [] },
  ],
  endings: [
    { id: THANKS_ENDING_ID, type: "endScreen", headline: { default: "<p>Thanks!</p>" } },
    { id: REDIRECT_ENDING_ID, type: "redirectToUrl", url: "https://example.com", label: "Website" },
    { id: UNTITLED_ENDING_ID, type: "endScreen" },
  ],
  embeddedFields: [
    {
      field: {
        key: null,
        name: "Total score",
        source: "computed",
        dataType: "number",
        defaultValue: 0,
        locked: false,
      },
      link: { storageKey: VARIABLE_ID },
    },
    {
      field: {
        key: null,
        name: "Qualified",
        source: "computed",
        dataType: "boolean",
        defaultValue: null,
        locked: false,
      },
      link: { storageKey: BOOLEAN_VARIABLE_ID },
    },
    {
      field: {
        key: "plan",
        name: "Plan",
        source: "ingested",
        dataType: "string",
        defaultValue: null,
        locked: false,
      },
      link: { storageKey: "plan" },
    },
  ],
} as unknown as TSurvey;

export const t: TFunction = createIcuTranslate("en-US");

export const jumpToNext: TSurveyBlockLogicAction = {
  id: createId(),
  objective: "jumpToBlock",
  target: NEXT_BLOCK_ID,
};

export const blockWith = (
  logic: { conditions: TConditionGroup; actions: TSurveyBlockLogicAction[] }[],
  logicFallback?: string
): TSurveyBlock =>
  ({
    ...BASE_BLOCK,
    logic: logic.map((rule) => ({ id: createId(), ...rule })),
    logicFallback,
  }) as unknown as TSurveyBlock;

export const render = (block: TSurveyBlock, locale = "en-US") =>
  createLogicRenderer({ survey: SURVEY, t, locale })(block);

export const onElement = (value: string, meta?: Record<string, string>) =>
  ({ type: "element", value, ...(meta ? { meta } : {}) }) as const;
