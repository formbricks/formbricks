import { createId } from "@paralleldrive/cuid2";
import { prisma } from "@formbricks/database";
import {
  type ResponseUncheckedCreateInput,
  type SurveyUncheckedCreateInput,
} from "@formbricks/database/prisma";
import { type TResponseData } from "@formbricks/types/responses";
import { type TBaseFilters } from "@formbricks/types/segment";
import { type TSurveyEnding } from "@formbricks/types/surveys/types";
import { transformQuestionsToBlocks } from "@/app/lib/api/survey-transformation";
import { buildKitchenSinkQuestions, i18nValue } from "./kitchen-sink";

/**
 * The shared way for a spec to get a published survey, or a stored response, without driving the editor
 * or the survey link. Seeds write through Prisma, the boundary the `users` fixture writes through, so a
 * spec whose subject is something else (the response table, an export, the widget) starts there.
 *
 * Content comes from a legacy `questions` list converted with the same `transformQuestionsToBlocks` the
 * v1 management API runs server-side, so the stored blocks cannot drift from what the app writes.
 */

// The transform's own (legacy v1) question input type, derived from its signature so this file does not
// reference the deprecated TSurveyQuestion name directly.
export type TLegacyQuestions = Parameters<typeof transformQuestionsToBlocks>[0];

/** Headline of the `openText` preset's only element. */
export const OPEN_TEXT_PRESET_HEADLINE = "What would you like to know?";
const OPEN_TEXT_PRESET_PLACEHOLDER = "Type your answer here...";
/** Headline of the ending card every preset gets unless `endings` is overridden. */
export const SEEDED_ENDING_HEADLINE = "Thanks!";

/**
 * - `openText`: one optional open text element, the survey the editor's "Start from scratch" creates.
 * - `kitchenSink`: one element of every renderable type (`kitchen-sink.ts`); needs `baseURL`.
 * - `none`: no blocks and no endings, for a spec that only lists or counts surveys.
 */
export type SurveyElementPreset = "openText" | "kitchenSink" | "none";

const buildOpenTextQuestions = () => [
  {
    id: createId(),
    type: "openText",
    headline: i18nValue(OPEN_TEXT_PRESET_HEADLINE),
    placeholder: i18nValue(OPEN_TEXT_PRESET_PLACEHOLDER),
    required: false,
    inputType: "text",
    longAnswer: false,
    charLimit: { enabled: false },
  },
];

const buildEndings = () => [
  { id: createId(), type: "endScreen" as const, headline: i18nValue(SEEDED_ENDING_HEADLINE) },
];

const resolveQuestions = (
  elements: SurveyElementPreset | TLegacyQuestions,
  baseURL: string | undefined
): TLegacyQuestions => {
  if (Array.isArray(elements)) return elements;
  if (elements === "none") return [] as unknown as TLegacyQuestions;
  if (elements === "kitchenSink") {
    if (!baseURL) throw new Error("The kitchenSink preset needs baseURL for its picture choices");
    return buildKitchenSinkQuestions(baseURL) as unknown as TLegacyQuestions;
  }
  return buildOpenTextQuestions() as unknown as TLegacyQuestions;
};

export const emailSegmentFilters = (email: string): TBaseFilters => [
  {
    id: createId(),
    connector: null,
    resource: {
      id: createId(),
      root: { type: "attribute", contactAttributeKey: "email" },
      qualifier: { operator: "equals" },
      value: email,
    },
  },
];

/** The private segment `lib/survey/service.ts` `createPrivateSegmentForSurvey` gives a new app survey. */
const createPrivateSegment = async (workspaceId: string): Promise<string> => {
  const { contactDirectoryId } = await prisma.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
    select: { contactDirectoryId: true },
  });
  const segment = await prisma.segment.create({
    data: {
      title: `e2e-private-${createId()}`,
      filters: [],
      isPrivate: true,
      workspaceId,
      directoryId: contactDirectoryId,
    },
    select: { id: true },
  });
  return segment.id;
};

export interface SeedPublishedSurveyOptions {
  workspaceId: string;
  /** The survey's creator, normally the `users` fixture's `id`. */
  userId: string;
  /**
   * The survey's owner. Defaults to `userId`, as for a survey created in the app. `null` for one nobody
   * owns (its owner was deleted), when ownership would hand the creator rights the test must not have.
   */
  ownerId?: string | null;
  /** `link` (default) or `app`. An app survey also gets a code action trigger; see `actionKey`. */
  type?: "link" | "app";
  name?: string;
  /** A preset, or a legacy `questions` list of the spec's own. Defaults to `openText`. */
  elements?: SurveyElementPreset | TLegacyQuestions;
  /** Ending cards, in the legacy shape. Defaults to one end screen headed `SEEDED_ENDING_HEADLINE`. */
  endings?: unknown[];
  /** Required by the `kitchenSink` preset: the test's `baseURL` fixture. */
  baseURL?: string;
  /** Defaults to `inProgress`, the published state. A spec that lists surveys may seed other states. */
  status?: "draft" | "inProgress" | "paused" | "completed";
  /**
   * Any other survey column (welcome card, styling, a feature flag, raw `blocks`). Spread last, so it
   * overrides what the preset wrote. The visibility and ownership columns are not overridable.
   */
  data?: Partial<
    Omit<
      SurveyUncheckedCreateInput,
      "workspaceId" | "createdBy" | "ownerId" | "visibility" | "ownershipInitialized"
    >
  >;
}

export interface SeededSurvey {
  id: string;
  /** App surveys only: the `key` of the code action that triggers it — pass to `formbricks.track()`. */
  actionKey?: string;
}

/**
 * Creates a published survey with the ownership and visibility facts every survey the app creates carries
 * (`lib/survey/service.ts` `attachSurveyCreationFactsToCreateData`): an owner, by default its creator, an
 * explicit visibility, and `ownershipInitialized` — without that flag the 6.0 online upgrade would still
 * treat it as an unmigrated row. Keeping these columns in one place is the point of the helper; do not
 * hand-roll a `prisma.survey.create` in a spec that only needs a survey to exist.
 *
 * Visibility is always `workspace`, so every member who can reach the workspace sees the survey. That is
 * what the app writes when the survey visibility gates are off, and what it writes for an API key. With
 * the gates on (CI's licensed, readiness-marked setup) a survey created in the editor starts `restricted`
 * instead (`lib/survey/visibility/creation.ts`); a spec about restricted surveys creates its survey
 * through `/api/v3/surveys` with the owner's session, as `survey-visibility.spec.ts` does.
 *
 * An app survey gets what the app's create path gives one: a code action trigger and a private targeting
 * segment with no filters, in the workspace's contact directory. It re-displays on every trigger (`respondMultiple`, an explicit `recontactDays: 0`, no
 * delay), so a spec can open it repeatedly. The explicit 0 matters: null falls through to
 * `Workspace.recontactDays`, which defaults to 7, and a second `track()` would silently show nothing.
 */
export const seedPublishedSurvey = async (options: SeedPublishedSurveyOptions): Promise<SeededSurvey> => {
  const {
    workspaceId,
    userId,
    ownerId = userId,
    type = "link",
    name = `E2E ${type} survey ${createId()}`,
    elements = "openText",
    endings: endingsOption,
    baseURL,
    status = "inProgress",
    data = {},
  } = options;

  const questions = resolveQuestions(elements, baseURL);
  const endings = (endingsOption ??
    (elements === "none" ? [] : buildEndings())) as unknown as TSurveyEnding[];
  const blocks = transformQuestionsToBlocks(questions, endings);

  let actionKey: string | undefined;
  let appFields: Partial<SurveyUncheckedCreateInput> = {};
  if (type === "app") {
    actionKey = `e2e-open-survey-${createId()}`;
    const actionClass = await prisma.actionClass.create({
      data: { name: actionKey, type: "code", key: actionKey, workspaceId },
      select: { id: true },
    });
    appFields = {
      segmentId: await createPrivateSegment(workspaceId),
      displayOption: "respondMultiple",
      recontactDays: 0,
      delay: 0,
      triggers: { create: { actionClassId: actionClass.id } },
    };
  }

  const survey = await prisma.survey.create({
    data: {
      name,
      type,
      status,
      blocks,
      endings,
      ...appFields,
      ...data,
      workspaceId,
      createdBy: userId,
      ownerId,
      visibility: "workspace",
      ownershipInitialized: true,
    },
    select: { id: true },
  });

  if (appFields.segmentId) {
    // The app titles a survey's private segment with the survey id, which only exists now.
    await prisma.segment.update({ where: { id: appFields.segmentId }, data: { title: survey.id } });
  }

  return { id: survey.id, actionKey };
};

export interface SeedResponseOptions {
  surveyId: string;
  /** Answers keyed by element id. Defaults to none. */
  data?: TResponseData;
  /** `true` (default) for a complete response, `false` for a partial one. */
  finished?: boolean;
  /** Any other response column (contact, language, meta, createdAt). */
  extra?: Omit<ResponseUncheckedCreateInput, "surveyId" | "data" | "finished">;
}

/** Stores one response on a seeded survey, complete or partial, and returns its id. */
export const seedResponse = async ({
  surveyId,
  data = {},
  finished = true,
  extra = {},
}: SeedResponseOptions): Promise<string> => {
  const response = await prisma.response.create({
    data: { ...extra, surveyId, data, finished },
    select: { id: true },
  });
  return response.id;
};

/**
 * Declares a hidden field on a seeded survey, the way the editor stores one: an Embedded Data row owned by
 * the survey, linked to it under `name`. The legacy `hiddenFields` column is only derived from these rows
 * at load (`getSurveyEmbeddedFields`), so writing that column alone declares nothing.
 */
export const seedHiddenField = async ({
  workspaceId,
  surveyId,
  name,
  order = 0,
}: {
  workspaceId: string;
  surveyId: string;
  name: string;
  order?: number;
}): Promise<void> => {
  const field = await prisma.embeddedData.create({
    data: { name, source: "ingested", dataType: "string", workspaceId, surveyId },
    select: { id: true },
  });
  await prisma.surveyEmbeddedData.create({
    data: { storageKey: name, order, surveyId, workspaceId, embeddedDataId: field.id },
  });
};
