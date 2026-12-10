import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import type { TCustomCssStored } from "@formbricks/types/custom-css";
import { DatabaseError } from "@formbricks/types/errors";
import { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { PUBLIC_API_SURVEY_NAME_PLACEHOLDER } from "@formbricks/types/js-constants";
import { isCustomOverlay, resolveOverlayAppearance } from "@formbricks/types/overlay";
import { type TBaseFilters, buildSurveyInteractionRefreshMap } from "@formbricks/types/segment";
import { selectPublicSurveyEmbeddedDataLinks } from "@/lib/embedded-data/survey-fields";
import { toLegacyLanguageCodes } from "@/lib/i18n/utils";
import { loggableError } from "@/lib/utils/loggable-error";
import { validateInputs } from "@/lib/utils/validate";
import { getWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { whereSegmentsOfWorkspace } from "@/modules/ee/contacts/segments/lib/segment-scope";
import { resolveStorageUrlsInObject } from "@/modules/storage/utils";
import { resolveSurveyLook } from "@/modules/survey/lib/survey-look";
import { transformPrismaSurvey } from "@/modules/survey/lib/utils";
import {
  type TRespondentCustomCss,
  resolveRespondentCustomCss,
} from "@/modules/survey/link/lib/respondent-custom-css";

/**
 * Transitional back-compat (ENG-1067). SDK clients pick a survey's display language by matching the
 * user's language against `survey.languages` by exact code/alias — they do not canonicalize. After
 * codes were canonicalized to region-tagged BCP-47 (e.g. `de` → `de-DE`), an SDK still holding a
 * pre-canonicalization code (common for anonymous users, whose language lives only in local storage and
 * never round-trips through the server) would stop matching, and the survey would be hidden.
 *
 * So alongside each region-tagged language we expose a duplicate entry under its bare legacy code
 * (`de-DE` → `de`). The legacy entry only exists to satisfy the SDK's exact match. The shared matcher
 * (`matchSurveyLanguage` in `@formbricks/i18n-utils`) treats a stored code whose canonical form is also
 * stored as a duplicate and resolves it to that canonical sibling (ENG-3961), so new SDKs and the
 * renderer — which also re-resolves the code an old SDK hands it — always land on the canonical
 * content key, never on the legacy one no content is stored under.
 *
 * Applied to multi-language surveys only: a single-language survey skips language matching in the SDK,
 * and adding an entry would flip it to "multi-language" and could hide it. Remove once SDK clients
 * holding legacy codes have drained.
 */
const appendLegacyLanguageCodes = <
  T extends { default: boolean; enabled: boolean; language: { code: string } },
>(
  languages: T[] | undefined
): T[] | undefined => {
  if (!languages || languages.length <= 1) return languages;

  const seenCodes = new Set(languages.map((sl) => sl.language.code.toLowerCase()));
  const legacyEntries: T[] = [];

  for (const surveyLanguage of languages) {
    // Expose every known legacy alias of this language (reverse of the canonical map), skipping any
    // real language in this survey already uses, so older clients keep matching whichever code they hold.
    for (const legacyCode of toLegacyLanguageCodes(surveyLanguage.language.code)) {
      const legacyKey = legacyCode.toLowerCase();
      if (seenCodes.has(legacyKey)) continue;
      seenCodes.add(legacyKey);
      legacyEntries.push({ ...surveyLanguage, language: { ...surveyLanguage.language, code: legacyCode } });
    }
  }

  return [...languages, ...legacyEntries];
};

/**
 * Most surveys a Targeting list holds (ADR 0096). The survey endpoint checks this many of the newest
 * live app surveys for interaction filters that target the survey, so both agree on its refresh gate.
 */
export const MAX_TARGETING_SURVEYS = 250;

/**
 * The app surveys the SDKs may show. `archivedAt: null` is belt-and-suspenders: archiving forces a
 * survey out of "inProgress", so it can't currently match, but an archived app survey must never be
 * synced or triggered by a code action.
 */
export const liveAppSurveyWhere = {
  type: "app",
  status: "inProgress",
  archivedAt: null,
} satisfies Prisma.SurveyWhereInput;

/** What the SDKs read of an app survey: the 30 newest, and the older ones a creative opens. */
export const appSurveySelect = {
  id: true,
  welcomeCard: true,
  // `name` deliberately not selected — internal label not needed by the
  // SDK and replaced with a fixed placeholder below so older SDKs that
  // decoded `Survey.name` as a required field keep working.
  questions: true,
  blocks: true,
  type: true,
  showLanguageSwitch: true,
  autoSelectLanguage: true,
  languages: {
    select: {
      default: true,
      enabled: true,
      language: {
        select: {
          id: true,
          code: true,
          alias: true,
          createdAt: true,
          updatedAt: true,
          workspaceId: true,
        },
      },
    },
  },
  endings: true,
  autoClose: true,
  keepEndingCardOpen: true,
  styling: true,
  status: true,
  recaptcha: true,
  // Only need to know if any filters exist so we can compute
  // `hasFilters`. Real filter values, segment title/description, and
  // surveys-list relation are never exposed to clients.
  segment: {
    select: {
      id: true,
      filters: true,
    },
  },
  recontactDays: true,
  displayLimit: true,
  displayOption: true,
  // ENG-1837: the definitions the SDK-rendered survey's recall and logic engines resolve
  // through. ENG-2404: also what `transformPrismaSurvey` derives the legacy `variables` /
  // `hiddenFields` from, which deployed SDK bundles still read (ENG-1838).
  embeddedDataLinks: selectPublicSurveyEmbeddedDataLinks,
  isBackButtonHidden: true,
  isAutoProgressingEnabled: true,
  triggers: {
    select: {
      actionClass: {
        select: {
          name: true,
        },
      },
    },
  },
  displayPercentage: true,
  delay: true,
  // Checked in the browser when a trigger fires (ENG-3926). Public: the payload is.
  showConditions: true,
  startLogic: true,
  workspaceOverwrites: true,
  // Stored survey custom CSS — see the workspace field below. Replaced by compiled output.
  customCss: true,
  // The survey's brand kit (ADR-0067): its theme is what `resolvedStyling` starts from, its lock
  // decides whether the survey's own styling and CSS apply, and its CSS is the one the survey renders.
  // Never sent as is: the stored CSS carries the editable source.
  brandKit: { select: { id: true, styling: true, customCss: true } },
} satisfies Prisma.SurveySelect;

type TAppSurveyRow = Prisma.SurveyGetPayload<{ select: typeof appSurveySelect }>;

/** The workspace fields `buildAppSurvey` reads. */
const appSurveyWorkspaceSelect = {
  id: true,
  legacyEnvironmentId: true,
  defaultBrandKitId: true,
  overlay: true,
  overlayColor: true,
  overlayOpacity: true,
} as const;

/** What building one app survey reads besides the survey row. */
interface TAppSurveyContext {
  workspace: Prisma.WorkspaceGetPayload<{ select: typeof appSurveyWorkspaceSelect }>;
  customCss: Pick<TRespondentCustomCss, "surveys" | "kits">;
  interactionRefresh: ReturnType<typeof buildSurveyInteractionRefreshMap>;
}

const PLACEHOLDER_FILTER = {
  id: "placeholder",
  connector: null,
  resource: {
    id: "placeholder",
    root: { type: "device", deviceType: "phone" },
    value: "deprecated",
    qualifier: { operator: "equals" },
  },
};

/**
 * Per-survey gate for the SDK's post-interaction segment refresh. Reverse-indexes every
 * `surveyInteraction` filter used by the given live app surveys onto the survey(s) it references, so
 * the SDK learns — per survey, per event (display / response / finish) — whether interacting with it
 * can change any live survey's membership, and skips the heavy `/user` refetch otherwise.
 */
export const getInteractionRefresh = async (
  workspaceId: string,
  surveys: { id: string; segment: { filters: unknown } | null }[]
): Promise<TAppSurveyContext["interactionRefresh"]> => {
  const surveysWithFilters = surveys.map((survey) => ({
    id: survey.id,
    segmentFilters: Array.isArray(survey.segment?.filters)
      ? (survey.segment.filters as unknown as TBaseFilters)
      : null,
  }));

  // Nested `userIsIn` / `userIsNotIn` filters can hide an interaction filter inside a referenced
  // segment, and those affect membership at runtime too — so resolve them. Load the segments the
  // workspace reaches (its directory's shared ones, decision 24) once (a small, indexed query behind
  // the 60s cache) only when some survey actually has filters; the common no-targeting case pays nothing.
  let segmentFiltersById: Map<string, TBaseFilters> | null = null;
  const directory = surveysWithFilters.some((survey) => (survey.segmentFilters?.length ?? 0) > 0)
    ? await getWorkspaceContactDirectory(workspaceId)
    : null;
  if (directory) {
    const workspaceSegments = await prisma.segment.findMany({
      where: whereSegmentsOfWorkspace(workspaceId, directory.id),
      select: { id: true, filters: true },
    });
    segmentFiltersById = new Map(
      workspaceSegments.map((segment) => [segment.id, segment.filters as unknown as TBaseFilters])
    );
  }

  return buildSurveyInteractionRefreshMap(surveysWithFilters, (segmentId) =>
    segmentFiltersById?.get(segmentId)
  );
};

/** Whether a survey's segment targets anyone: the only thing about its filters the SDKs learn. */
export const segmentHasFilters = (segment: { filters: unknown } | null): boolean =>
  Array.isArray(segment?.filters) && segment.filters.length > 0;

/**
 * Builds one survey as the environment response carries it, before storage URLs are resolved.
 *
 * Backwards-compat response shape for SDKs from before PR #7931. Those clients decoded `survey.name`
 * and the full `segment` object as required fields, so the response must still carry that shape — but
 * every field that could leak sensitive targeting data is replaced with a placeholder. The actual
 * segment-membership check happens server-side (segment IDs in POST /user); SDKs only inspect
 * `filters.length` / `hasFilters` locally.
 *
 * `environmentId` mirrors `legacyEnvironmentId ?? workspace.id`, matching the `/me` endpoints' pattern
 * so migrated workspaces keep returning the original env ID older clients persisted.
 */
export const buildAppSurvey = (
  survey: TAppSurveyRow,
  { workspace, customCss, interactionRefresh }: TAppSurveyContext
) => {
  const legacyOrCurrentId = workspace.legacyEnvironmentId ?? workspace.id;
  const placeholderDate = new Date(0);
  const realHasFilters = segmentHasFilters(survey.segment);

  const sanitizedSegment = survey.segment
    ? {
        id: survey.segment.id,
        title: "[deprecated] segment title omitted from public API - will be removed soon",
        description: null,
        isPrivate: true,
        filters: realHasFilters ? [PLACEHOLDER_FILTER] : [],
        environmentId: legacyOrCurrentId,
        workspaceId: legacyOrCurrentId,
        createdAt: placeholderDate,
        updatedAt: placeholderDate,
        surveys: [],
        hasFilters: realHasFilters,
      }
    : null;

  // `customCss` is the STORED value (source included); only its compiled form is sent, below.
  const { segment: _segment, customCss: _storedCustomCss, brandKit, ...surveyWithoutSegment } = survey;

  // Older SDKs (e.g. Android ≤ v1.2.0) decode `language.projectId` as a
  // required field. The column was renamed to `workspaceId` in v5, so
  // mirror its value under `projectId` to keep those clients deserializing.
  const languagesWithProjectId = surveyWithoutSegment.languages?.map((sl) => ({
    ...sl,
    language: { ...sl.language, projectId: sl.language.workspaceId },
  }));

  // Expose bare legacy language codes alongside the canonical ones so SDK clients still holding a
  // pre-canonicalization code keep matching (see appendLegacyLanguageCodes).
  const languagesWithLegacyCodes = appendLegacyLanguageCodes(languagesWithProjectId);

  const transformed = transformPrismaSurvey<TJsWorkspaceStateSurvey>({
    ...surveyWithoutSegment,
    languages: languagesWithLegacyCodes,
    segment: null,
  });

  // Only attach the per-survey refresh gate when the workspace actually uses interaction
  // targeting — otherwise it's dead weight on every survey in the response.
  const refresh = interactionRefresh.hasAny ? interactionRefresh.refreshBySurveyId[survey.id] : undefined;

  // Sent inside the survey object, not `workspaceSettings`: every SDK forwards the raw survey JSON
  // to `renderSurvey`, so the renderer gets it with no SDK release. Omitted for a preset overlay.
  const overlayAppearance = resolveOverlayAppearance(survey.workspaceOverwrites, workspace);

  const surveyCustomCss = customCss.surveys.get(survey.id);
  // Absent for a survey on the Workspace default kit (its CSS is `workspaceSettings.customCss`), so
  // that CSS goes out once; `null` when the survey's other kit has none to deliver.
  const brandKitCustomCss =
    brandKit.id === workspace.defaultBrandKitId ? undefined : (customCss.kits.get(brandKit.id) ?? null);

  // The SDK renders this rather than choosing between the workspace and survey styling itself; the
  // stored `styling` stays for SDKs that still choose (ENG-7659).
  const { styling: resolvedStyling } = resolveSurveyLook({
    kit: { styling: brandKit.styling },
    survey: { styling: survey.styling },
  });

  return {
    ...transformed,
    name: PUBLIC_API_SURVEY_NAME_PLACEHOLDER,
    segment: sanitizedSegment,
    resolvedStyling,
    // Omitted entirely when there is none to deliver; never `null` or `{}`.
    ...(surveyCustomCss ? { customCss: surveyCustomCss } : {}),
    ...(brandKitCustomCss === undefined ? {} : { brandKitCustomCss }),
    ...(refresh ? { interactionRefresh: refresh } : {}),
    ...(isCustomOverlay(overlayAppearance)
      ? { overlayAppearance: { color: overlayAppearance.color, opacity: overlayAppearance.opacity } }
      : {}),
  };
};

/** The custom CSS inputs of the given surveys: each one's own, and the CSS of each other kit they use. */
export const toRespondentCssInputs = (surveys: TAppSurveyRow[], defaultBrandKitId: string) => {
  const otherKits = new Map(
    surveys
      .filter((survey) => survey.brandKit.id !== defaultBrandKitId)
      .map((survey) => [
        survey.brandKit.id,
        { id: survey.brandKit.id, customCss: survey.brandKit.customCss as TCustomCssStored | null },
      ])
  );
  return {
    surveys: surveys.map((survey) => ({
      id: survey.id,
      customCss: survey.customCss as TCustomCssStored | null,
      styling: survey.styling,
      // The survey's own kit decides; a kit that never turned survey-level styling on is locked.
      allowStyleOverwrite: survey.brandKit.styling?.allowStyleOverwrite === true,
    })),
    kits: [...otherKits.values()],
  };
};

/**
 * One live app survey, built as the environment response carries it, for SDK Core to fetch when it shows
 * the survey (ADR 0096). `null` unless it is an in-progress app survey of the workspace.
 *
 * One difference: `brandKitCustomCss` is always set, also for a survey on the Workspace default kit. The
 * workspace CSS SDK Core holds comes from a Targeting list read up to an hour earlier, and the default
 * kit may have changed since, so the survey carries its own kit's CSS (or `null`) rather than rely on it.
 */
export const getAppSurveyData = async (
  workspaceId: string,
  surveyId: string
): Promise<TJsWorkspaceStateSurvey | null> => {
  validateInputs([workspaceId, ZId], [surveyId, ZId]);

  try {
    const workspaceData = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: {
        ...appSurveyWorkspaceSelect,
        surveys: {
          where: { id: surveyId, ...liveAppSurveyWhere },
          select: appSurveySelect,
        },
      },
    });
    const survey = workspaceData?.surveys[0];
    if (!workspaceData || !survey) return null;

    // Its gate depends on the other live surveys' filters, so it is read against the ones the
    // Targeting list can carry, plus this survey in case it is older than all of them.
    const liveSurveys = await prisma.survey.findMany({
      where: { workspaceId, ...liveAppSurveyWhere },
      orderBy: { createdAt: "desc" },
      take: MAX_TARGETING_SURVEYS,
      select: { id: true, segment: { select: { filters: true } } },
    });
    const [interactionRefresh, customCss] = await Promise.all([
      getInteractionRefresh(
        workspaceId,
        liveSurveys.some(({ id }) => id === survey.id) ? liveSurveys : [...liveSurveys, survey]
      ),
      // Only the survey's own kit CSS, whichever kit it is; the workspace CSS is never compiled here.
      resolveRespondentCustomCss({
        workspaceCustomCss: null,
        allowStyleOverwrite: undefined,
        surveys: toRespondentCssInputs([survey], workspaceData.defaultBrandKitId).surveys,
        kits: [{ id: survey.brandKit.id, customCss: survey.brandKit.customCss as TCustomCssStored | null }],
      }),
    ]);

    return resolveStorageUrlsInObject({
      ...buildAppSurvey(survey, { workspace: workspaceData, customCss, interactionRefresh }),
      brandKitCustomCss: customCss.kits.get(survey.brandKit.id) ?? null,
    }) as unknown as TJsWorkspaceStateSurvey;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      logger.error({ err: loggableError(error) }, "Database error in getAppSurveyData");
      throw new DatabaseError(`Database error when fetching app survey ${surveyId}`);
    }
    throw error;
  }
};
