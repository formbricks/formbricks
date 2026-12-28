import { bench, describe } from "vitest";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import type { TResponseWithQuotas } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { extractSurveyDetails, getResponsesJson } from "./utils";

/**
 * The Standard export's row builder over one export batch (1,000 responses), ENG-3802.
 *
 * Warn-only: `.github/workflows/benchmarks.yml` runs this file five times on the PR's base and on
 * the PR merged into it, and comments when the PR's median is more than 25% slower. It is not a required
 * check.
 */

const ELEMENT_GROUPS = 5;
const BATCH = 1000;
const ATTRIBUTES = ["email", "userId", "plan", "country"];

const choices = (prefix: string) =>
  Array.from({ length: 5 }, (_, i) => ({ id: `${prefix}c${i}`, label: { default: `Option ${i}` } }));

const elementsOf = (group: number) => [
  {
    id: `text${group}`,
    type: TSurveyElementTypeEnum.OpenText,
    headline: { default: `Tell us more (${group})` },
    required: false,
    inputType: "text",
    charLimit: { enabled: false },
  },
  {
    id: `single${group}`,
    type: TSurveyElementTypeEnum.MultipleChoiceSingle,
    headline: { default: `Pick one (${group})` },
    required: false,
    choices: choices(`single${group}`),
    shuffleOption: "none",
  },
  {
    id: `multi${group}`,
    type: TSurveyElementTypeEnum.MultipleChoiceMulti,
    headline: { default: `Pick several (${group})` },
    required: false,
    choices: choices(`multi${group}`),
    shuffleOption: "none",
  },
  {
    id: `rating${group}`,
    type: TSurveyElementTypeEnum.Rating,
    headline: { default: `Rate us (${group})` },
    required: false,
    scale: "number",
    range: 10,
  },
  {
    id: `matrix${group}`,
    type: TSurveyElementTypeEnum.Matrix,
    headline: { default: `Rate each (${group})` },
    required: false,
    rows: [0, 1, 2].map((i) => ({ id: `matrix${group}r${i}`, label: { default: `Row ${i}` } })),
    columns: [0, 1, 2].map((i) => ({ id: `matrix${group}k${i}`, label: { default: `Column ${i}` } })),
    shuffleOption: "none",
  },
];

const legacySurvey = {
  id: "bench-survey",
  name: "Benchmark survey",
  type: "link",
  status: "inProgress",
  languages: [],
  blocks: Array.from({ length: ELEMENT_GROUPS }, (_, group) => ({
    id: `block${group}`,
    name: `Block ${group}`,
    elements: elementsOf(group),
  })),
  hiddenFields: { enabled: true, fieldIds: ["source", "campaign"] },
  variables: [{ id: "score", name: "score", type: "number", value: 0 }],
  isVerifyEmailEnabled: false,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
  workspaceId: "bench-workspace",
  createdBy: null,
};
// Fixtures declare the legacy columns and read through the embedded-field rows, as the unit tests do.
const survey = {
  ...legacySurvey,
  embeddedFields: embeddedFieldsFromLegacyInput(legacySurvey as unknown as Partial<TSurvey>),
} as unknown as TSurvey;

const answerFor = (group: number, row: number): Record<string, unknown> => ({
  [`text${group}`]: `Free text answer number ${row} with a few words in it`,
  [`single${group}`]: "Option 2",
  [`multi${group}`]: ["Option 1", "Option 3", "Option 4"],
  [`rating${group}`]: (row % 10) + 1,
  [`matrix${group}`]: { "Row 0": "Column 1", "Row 1": "Column 2", "Row 2": "Column 0" },
});

const responses = Array.from({ length: BATCH }, (_unused, row) => ({
  id: `response${row}`,
  surveyId: survey.id,
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, row)),
  updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, row)),
  finished: row % 3 !== 0,
  language: "default",
  data: Object.assign(
    { source: "newsletter", campaign: `spring-${row % 7}` },
    ...Array.from({ length: ELEMENT_GROUPS }, (_, group) => answerFor(group, row))
  ) as TResponseWithQuotas["data"],
  variables: { score: row % 50 },
  meta: { userAgent: { browser: "Chrome", os: "macOS", device: "desktop" }, country: "PT" },
  contactAttributes: { email: `person${row}@example.com`, userId: `user-${row}`, plan: "pro", country: "PT" },
  contact: { id: `contact${row}`, userId: `user-${row}` },
  tags: [{ id: "tag1", name: "priority" }],
  quotas: [{ id: "quota1", name: "Screened in" }],
  ttc: {},
  singleUseId: null,
  endingId: null,
  displayId: null,
})) as unknown as TResponseWithQuotas[];

const { elements: elementsHeadlines } = extractSurveyDetails(survey, ATTRIBUTES);

describe("Standard export rows", () => {
  // The sizes are in the name: a PR that changes them shows a new benchmark, not a false regression.
  bench(`getResponsesJson: ${BATCH} responses × ${ELEMENT_GROUPS * 5} elements`, () => {
    getResponsesJson(survey, responses, elementsHeadlines, ATTRIBUTES, true, "Europe/Lisbon");
  });
});
