import { prisma } from "@/lib/__mocks__/database";
import { vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getFeedbackSourcesWithMappings: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@/lib/feedback-source/service", () => ({
  getFeedbackSourcesWithMappings: mocks.getFeedbackSourcesWithMappings,
}));

type TStoredSurvey = { id: string; workspaceId?: string };
type TSurveyQuery = { where: { id: { in: string[] }; workspaceId: string } };

const surveyFindMany = vi.mocked(prisma.survey.findMany, { partial: true, deep: true });
/** The `where` of the `index`-th survey query. */
const surveyQuery = (index: number) => (surveyFindMany.mock.calls[index][0] as TSurveyQuery).where;

/**
 * Serve `surveys` the way `prisma.survey.findMany` would for the label query: only the ids asked for,
 * and only those in the queried workspace. A survey without a `workspaceId` belongs to whichever
 * workspace asks.
 */
const serveSurveys = (surveys: TStoredSurvey[]) => {
  surveyFindMany.mockImplementation((args) => {
    const where = args?.where;
    const ids = where?.id;
    if (typeof ids !== "object" || !Array.isArray(ids.in))
      return Promise.reject(new Error("Expected a survey ID filter"));
    const requested = new Set(ids.in);
    return Promise.resolve(
      surveys.filter(
        (survey) =>
          requested.has(survey.id) && (survey.workspaceId ?? where?.workspaceId) === where?.workspaceId
      )
    );
  });
};

/** A survey carrying a single element, shaped the way getElementsFromBlocks reads it. */
const surveyWith = (id: string, element: Record<string, unknown>) => ({
  id,
  blocks: [{ id: `block-${id}`, elements: [element] }],
});

const singleSelect = (id: string, headline: string, choices: { id: string; label: string }[]) => ({
  id,
  type: "multipleChoiceSingle",
  headline: { default: headline },
  choices: choices.map((c) => ({ id: c.id, label: { default: c.label } })),
});

const multiSelect = (id: string, headline: string, choices: { id: string; label: string }[]) => ({
  ...singleSelect(id, headline, choices),
  type: "multipleChoiceMulti",
});

/** Wire the workspace's mappings and the surveys they point at. */
const givenWorkspace = (entries: { mapping: Record<string, unknown>; survey: TStoredSurvey }[]) => {
  mocks.getFeedbackSourcesWithMappings.mockResolvedValue([
    { feedbackDirectoryId: "dir-1", formbricksMappings: entries.map((e) => e.mapping) },
  ]);
  serveSurveys(entries.map((e) => e.survey));
};

const groupByValueId = (filters: unknown[] = []) => ({
  measures: ["FeedbackRecords.count"],
  dimensions: ["FeedbackRecords.valueId"],
  filters,
});

const fieldIdFilter = (value: string) => ({
  member: "FeedbackRecords.fieldId",
  operator: "equals",
  values: [value],
});

const fieldLabelFilter = (value: string) => ({
  member: "FeedbackRecords.fieldLabel",
  operator: "equals",
  values: [value],
});

export {
  mocks,
  surveyFindMany,
  surveyQuery,
  serveSurveys,
  surveyWith,
  singleSelect,
  multiSelect,
  givenWorkspace,
  groupByValueId,
  fieldIdFilter,
  fieldLabelFilter,
};
