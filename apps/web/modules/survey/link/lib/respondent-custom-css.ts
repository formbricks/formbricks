import "server-only";
import { logger } from "@formbricks/logger";
import type {
  TCustomCssCompiled,
  TCustomCssScope,
  TCustomCssStored,
  TRendererCustomCss,
} from "@formbricks/types/custom-css";
import { loggableError } from "@/lib/utils/loggable-error";
import { toDeliveredCustomCss } from "@/modules/custom-css/lib/delivery";
import { isSurveyStylingApplied } from "@/modules/survey/lib/survey-look";

/**
 * Custom CSS as respondents receive it (ENG-3552), shared by every respondent surface: the SDK
 * environment state (website/app surveys and mobile SDKs) and the link survey page.
 *
 * - Compiled output only. Source, the previous revision and the processor version never leave here.
 * - A survey's own CSS goes out only while its own styling applies (`isSurveyStylingApplied`, the rule
 *   of the survey look resolver); the workspace CSS goes out either way.
 * - Anything that is not there, withheld or failing is omitted, never sent as an empty or partial
 *   object: the renderer treats a missing scope as "no CSS".
 */

type TStoredCustomCss = TCustomCssStored | null | undefined;

interface TRespondentSurvey {
  id: string;
  customCss?: TCustomCssStored | null;
  styling?: { overwriteThemeStyling?: boolean | null } | null;
  /** The "Allow survey-level styling" lock of the survey's own brand kit, when it is known. */
  allowStyleOverwrite?: boolean | null;
}

export interface TRespondentCustomCss {
  workspace?: TCustomCssCompiled;
  /** Keyed by survey id; surveys without delivered CSS are absent. */
  surveys: Map<string, TCustomCssCompiled>;
  /** Keyed by brand kit id, for the `kits` asked for; kits without delivered CSS are absent. */
  kits: Map<string, TCustomCssCompiled>;
}

/** Copies only the compiled fields, and only non-empty ones, so no other key can ride along. */
const toCompiledOnly = (delivered: TCustomCssCompiled | undefined): TCustomCssCompiled | undefined => {
  if (!delivered) return undefined;
  const compiled: TCustomCssCompiled = {};
  if (typeof delivered.light === "string" && delivered.light.trim() !== "") compiled.light = delivered.light;
  if (typeof delivered.dark === "string" && delivered.dark.trim() !== "") compiled.dark = delivered.dark;
  return compiled.light === undefined && compiled.dark === undefined ? undefined : compiled;
};

const deliver = async (
  stored: TStoredCustomCss,
  scope: TCustomCssScope
): Promise<TCustomCssCompiled | undefined> => {
  if (!stored) return undefined;
  try {
    return toCompiledOnly(await toDeliveredCustomCss(stored, scope));
  } catch (error) {
    // Withheld rather than failing the whole response: the survey still renders with built-in styles.
    logger.warn(
      { err: loggableError(error), scope },
      "Custom CSS could not be prepared for delivery; withholding it"
    );
    return undefined;
  }
};

export const resolveRespondentCustomCss = async ({
  workspaceCustomCss,
  allowStyleOverwrite,
  surveys,
  kits = [],
}: {
  /** The brand kit CSS delivered once for every survey (ADR-0067). */
  workspaceCustomCss: TStoredCustomCss;
  /** That kit's "Allow survey-level styling", for a survey whose own kit's lock is not given. */
  allowStyleOverwrite: boolean | null | undefined;
  surveys: ReadonlyArray<TRespondentSurvey>;
  /**
   * Other brand kits whose CSS some surveys render instead of `workspaceCustomCss` (ADR-0067): app
   * surveys on a kit that is not the Workspace default kit. Delivered like the workspace CSS.
   */
  kits?: ReadonlyArray<{ id: string; customCss: TStoredCustomCss }>;
}): Promise<TRespondentCustomCss> => {
  const result: TRespondentCustomCss = { surveys: new Map(), kits: new Map() };
  const kitsWithCss = kits.filter((kit) => Boolean(kit.customCss));
  const surveysWithCss = surveys.filter(
    (survey) =>
      Boolean(survey.customCss) &&
      isSurveyStylingApplied(
        { allowStyleOverwrite: survey.allowStyleOverwrite ?? allowStyleOverwrite },
        survey.styling
      )
  );

  if (!workspaceCustomCss && surveysWithCss.length === 0 && kitsWithCss.length === 0) return result;

  const [workspace, surveyCss, kitCss] = await Promise.all([
    deliver(workspaceCustomCss, "workspace"),
    Promise.all(surveysWithCss.map((survey) => deliver(survey.customCss, "survey"))),
    Promise.all(kitsWithCss.map((kit) => deliver(kit.customCss, "workspace"))),
  ]);

  if (workspace) result.workspace = workspace;
  surveysWithCss.forEach((survey, index) => {
    const compiled = surveyCss[index];
    if (compiled) result.surveys.set(survey.id, compiled);
  });
  kitsWithCss.forEach((kit, index) => {
    const compiled = kitCss[index];
    if (compiled) result.kits.set(kit.id, compiled);
  });

  return result;
};

/**
 * The renderer prop for one link survey, or `undefined` when neither scope has CSS to deliver (the
 * link page then passes nothing and the renderer applies nothing).
 */
export const getLinkSurveyCustomCss = async ({
  workspaceCustomCss,
  allowStyleOverwrite,
  survey: linkSurvey,
}: {
  workspaceCustomCss: TStoredCustomCss;
  allowStyleOverwrite: boolean | null | undefined;
  survey: TRespondentSurvey;
}): Promise<TRendererCustomCss | undefined> => {
  const { workspace, surveys } = await resolveRespondentCustomCss({
    workspaceCustomCss,
    allowStyleOverwrite,
    surveys: [linkSurvey],
  });
  const survey = surveys.get(linkSurvey.id);

  if (!workspace && !survey) return undefined;
  return { ...(workspace ? { workspace } : {}), ...(survey ? { survey } : {}) };
};

/**
 * The link survey page's renderer prop. A PIN-protected survey gets none here: it gets it from the PIN
 * check (`POST /api/internal/link-survey-pin-verifications`) once the PIN is right, with the survey itself.
 */
export const getLinkSurveyPageCustomCss = async ({
  survey,
  ...rest
}: Parameters<typeof getLinkSurveyCustomCss>[0] & {
  survey: TRespondentSurvey & { pin?: string | null };
}): Promise<TRendererCustomCss | undefined> =>
  survey.pin ? undefined : getLinkSurveyCustomCss({ ...rest, survey });

/**
 * The survey object a respondent's browser may receive: its stored custom CSS (which carries the
 * editable source) removed. Compiled CSS travels separately, through the renderer's `customCss` prop.
 */
export const omitCustomCssSource = <T extends { customCss?: TCustomCssStored | null }>(
  survey: T
): Omit<T, "customCss"> & { customCss: null } => ({ ...survey, customCss: null });
