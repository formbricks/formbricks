import { createId } from "@paralleldrive/cuid2";
import { prisma } from "@formbricks/database";
import {
  Prisma,
  type ResponseUncheckedCreateInput,
  type SurveyUncheckedCreateInput,
} from "@formbricks/database/prisma";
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
/** Placeholder of the `openText` preset's only element. */
export const OPEN_TEXT_PRESET_PLACEHOLDER = "Type your answer here...";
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
  /** Defaults to `inProgress`, the published state. */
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
  /** Element ids in order, for answers in `seedResponse` and selectors in the spec. */
  elementIds: string[];
  /** App surveys only: the `key` of the code action that triggers it — pass to `formbricks.track()`. */
  actionKey?: string;
}

/**
 * Creates a published survey in the state the app's own create path leaves (`lib/survey/service.ts`
 * `attachSurveyCreationFactsToCreateData`): owned by its creator, visible to the whole workspace, and
 * marked `ownershipInitialized` — without that flag the 6.0 online upgrade would still treat it as an
 * unmigrated row. Keeping this state in one place is the point of the helper; do not hand-roll a
 * `prisma.survey.create` in a spec that only needs a survey to exist.
 *
 * An app survey re-displays on every trigger (`respondMultiple`, an explicit `recontactDays: 0`, no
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
      blocks: blocks as unknown as Prisma.InputJsonValue[],
      endings: endings as unknown as Prisma.InputJsonValue[],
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

  return {
    id: survey.id,
    elementIds: (questions as unknown as { id: string }[]).map((question) => question.id),
    actionKey,
  };
};

export interface SeedResponseOptions {
  surveyId: string;
  /** Answers keyed by element id. Defaults to none. */
  data?: Record<string, Prisma.InputJsonValue>;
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
