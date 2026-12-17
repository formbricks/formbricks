import type { z } from "zod";
import type { CreateCreativeRequestZodType, PatchCreativeRequestZodType } from "@formbricks/api-v3-schemas";
import { ZShowConditions } from "@formbricks/types/show-conditions";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import {
  CREATIVE_TYPE_SCHEMAS,
  DEFAULT_CREATIVE_DISTRIBUTION,
  DEFAULT_CREATIVE_STYLING,
  DESTINATION_SURVEY_ISSUE_REASONS,
  type TCreativeDistribution,
  type TCreativeSchedule,
  type TCreativeState,
  type TCreativeTypedGroups,
  type TDestinationSurveyIssue,
  needsDestination,
} from "./creative";
import {
  CREATIVE_TEXTS,
  getCreativeTextPath,
  isBlankCreativeText,
  readCreativeTextMap,
} from "./creative-texts";
import {
  DEFAULT_POPUP_CONTENT,
  type TPopupContent,
  type TPopupStyling,
  getPopupHeldSurveyId,
  getPopupItems,
  getPopupTextMaps,
  getPopupUploadUrls,
  popupHasButton,
  popupHasSurveyItem,
} from "./popup";
import { POPUP_MAX_TEXT_LENGTH } from "./popup-limits";

/**
 * The rules every creative write follows, as pure functions over `TCreativeState`: what a create
 * builds, how a patch replaces groups, what a state must satisfy (always, and to be published), and
 * what restore and duplicate turn a creative into. The service runs them; nothing here touches storage.
 */

export type TCreativeCreateInput = CreateCreativeRequestZodType;
export type TCreativePatchInput = PatchCreativeRequestZodType;

type TPlanResult = { ok: true; state: TCreativeState } | { ok: false; invalidParams: InvalidParam[] };

const MAX_NAME_LENGTH = 255;
const COPY_SUFFIX = " (copy)";

const toDate = (value: string | null): Date | null => (value === null ? null : new Date(value));

const toSchedule = (schedule: { startAt: string | null; endAt: string | null }): TCreativeSchedule => ({
  startAt: toDate(schedule.startAt),
  endAt: toDate(schedule.endAt),
});

/** Show when, pruned: empty groups dropped and an empty top-level group stored as `null`. */
const toDistribution = (
  distribution: NonNullable<TCreativeCreateInput["distribution"]>
): TCreativeDistribution => ({
  showOn: distribution.showOn,
  triggers: distribution.triggers.map(({ actionClassId }) => ({ actionClassId })),
  conditions: ZShowConditions.parse(distribution.conditions),
  displayPercentage: distribution.displayPercentage,
  delaySeconds: distribution.delaySeconds,
});

/** The author's status leaves Draft for the first time: that is the publish. */
const withPublishedAt = (state: TCreativeState, now: Date): TCreativeState =>
  state.status !== "draft" && state.publishedAt === null ? { ...state, publishedAt: now } : state;

/**
 * The create's `content` and `styling`, or what its type starts from. A Pop-up sent without a kit keeps
 * `brandKitId` unset here: the service fills in the Workspace default kit inside the write.
 */
const toTypedGroups = (body: TCreativeCreateInput): TCreativeTypedGroups => {
  if (body.type === "feedbackButton") {
    return {
      type: "feedbackButton",
      content: body.content,
      styling: body.styling ?? DEFAULT_CREATIVE_STYLING.feedbackButton,
    };
  }
  if (body.type === "banner") {
    return {
      type: "banner",
      content: body.content,
      styling: body.styling ?? DEFAULT_CREATIVE_STYLING.banner,
    };
  }
  return {
    type: "popup",
    content: body.content ?? DEFAULT_POPUP_CONTENT,
    styling: body.styling ?? DEFAULT_CREATIVE_STYLING.popup,
  };
};

export const buildCreativeCreateState = (body: TCreativeCreateInput, now: Date): TCreativeState =>
  withPublishedAt(
    {
      ...toTypedGroups(body),
      name: body.name,
      status: body.status,
      publishedAt: null,
      archivedAt: null,
      defaultLanguage: body.defaultLanguage,
      languages: body.languages ?? [],
      autoSelectLanguage: body.autoSelectLanguage ?? null,
      destination: body.destination ?? null,
      distribution: body.distribution ? toDistribution(body.distribution) : DEFAULT_CREATIVE_DISTRIBUTION,
      schedule: body.schedule ? toSchedule(body.schedule) : { startAt: null, endAt: null },
    },
    now
  );

const typeMismatch = (group: "content" | "styling", type: TCreativeState["type"]): InvalidParam => ({
  name: group,
  reason: `This creative is a ${type}, and a creative's type never changes: send a ${type} ${group}.`,
});

/** The sent group parsed with the creative's own type schema, the stored one when omitted, else `null`. */
const parseGroup = <T>(schema: z.ZodType<T>, sent: unknown, stored: T): T | null => {
  if (sent === undefined) return stored;
  const parsed = schema.safeParse(sent);
  return parsed.success ? parsed.data : null;
};

/**
 * The patched `content` and `styling`, checked against the creative's own type. The request schema
 * accepts either type's shape, since a patch doesn't name the type; this is where the wrong one stops.
 */
const patchTypedGroups = (
  current: TCreativeState,
  patch: TCreativePatchInput
): { ok: true; groups: TCreativeTypedGroups } | { ok: false; invalidParams: InvalidParam[] } => {
  const mismatches = (content: unknown, styling: unknown): InvalidParam[] => [
    ...(content === null ? [typeMismatch("content", current.type)] : []),
    ...(styling === null ? [typeMismatch("styling", current.type)] : []),
  ];

  if (current.type === "feedbackButton") {
    const { content: contentSchema, styling: stylingSchema } = CREATIVE_TYPE_SCHEMAS.feedbackButton;
    const content = parseGroup(contentSchema, patch.content, current.content);
    const styling = parseGroup(stylingSchema, patch.styling, current.styling);
    if (content === null || styling === null)
      return { ok: false, invalidParams: mismatches(content, styling) };
    return { ok: true, groups: { type: "feedbackButton", content, styling } };
  }

  if (current.type === "banner") {
    const { content: contentSchema, styling: stylingSchema } = CREATIVE_TYPE_SCHEMAS.banner;
    const content = parseGroup(contentSchema, patch.content, current.content);
    const styling = parseGroup(stylingSchema, patch.styling, current.styling);
    if (content === null || styling === null)
      return { ok: false, invalidParams: mismatches(content, styling) };
    return { ok: true, groups: { type: "banner", content, styling } };
  }

  const { content: contentSchema, styling: stylingSchema } = CREATIVE_TYPE_SCHEMAS.popup;
  const content = parseGroup(contentSchema, patch.content, current.content);
  const styling = parseGroup<TPopupStyling>(stylingSchema, patch.styling, current.styling);
  if (content === null || styling === null) return { ok: false, invalidParams: mismatches(content, styling) };
  // A styling sent without its kit keeps the stored one: the kit never changes unless a write names it.
  const brandKitId = styling.brandKitId ?? current.styling.brandKitId;
  return {
    ok: true,
    groups: { type: "popup", content, styling: brandKitId ? { ...styling, brandKitId } : styling },
  };
};

/** Each group the patch sends replaces the stored one as a whole; an omitted group stays as it is. */
export const applyCreativePatch = (
  current: TCreativeState,
  patch: TCreativePatchInput,
  now: Date
): TPlanResult => {
  const groups = patchTypedGroups(current, patch);
  if (!groups.ok) return groups;

  return {
    ok: true,
    state: withPublishedAt(
      {
        ...current,
        ...groups.groups,
        name: patch.name ?? current.name,
        status: patch.status ?? current.status,
        defaultLanguage: patch.defaultLanguage ?? current.defaultLanguage,
        languages: patch.languages ?? current.languages,
        autoSelectLanguage:
          patch.autoSelectLanguage === undefined ? current.autoSelectLanguage : patch.autoSelectLanguage,
        destination: patch.destination === undefined ? current.destination : patch.destination,
        distribution: patch.distribution ? toDistribution(patch.distribution) : current.distribution,
        schedule: patch.schedule ? toSchedule(patch.schedule) : current.schedule,
      },
      now
    ),
  };
};

type TTextMap = { path: string; keys: string[] };

const getTextMaps = (groups: TCreativeTypedGroups): TTextMap[] =>
  groups.type === "popup"
    ? getPopupTextMaps(groups.content).map(({ path, map }) => ({ path, keys: Object.keys(map) }))
    : CREATIVE_TEXTS[groups.type].flatMap((text) => {
        const map = readCreativeTextMap(groups.content, text);
        return map ? [{ path: `content.${getCreativeTextPath(text)}`, keys: Object.keys(map) }] : [];
      });

const getLanguageProblems = (state: TCreativeState): InvalidParam[] => {
  const problems: InvalidParam[] = [];
  const seen = new Set<string>();
  state.languages.forEach(({ code }, index) => {
    if (seen.has(code)) {
      problems.push({
        name: `languages[${index}].code`,
        reason: `The language ${code} is listed more than once.`,
        code: "duplicate_locale",
      });
    }
    seen.add(code);
  });

  const declared = new Set([state.defaultLanguage, ...seen]);
  for (const { path, keys } of getTextMaps(state)) {
    if (!keys.includes(state.defaultLanguage)) {
      problems.push({
        name: path,
        reason: `Must hold the default language ${state.defaultLanguage}.`,
        code: "missing_translation",
      });
    }
    for (const key of keys.filter((candidate) => !declared.has(candidate))) {
      problems.push({
        name: `${path}.${key}`,
        reason: `The language ${key} isn't declared in languages.`,
        code: "unsupported_locale",
      });
    }
  }
  return problems;
};

const getDistributionProblems = (
  type: TCreativeState["type"],
  { showOn, triggers, delaySeconds }: TCreativeDistribution
): InvalidParam[] => {
  const problems: InvalidParam[] = [];
  if (showOn === "pageView" && triggers.length > 0) {
    problems.push({
      name: "distribution.triggers",
      reason: "Triggers apply only when showOn is action; send an empty list with pageView.",
    });
  }
  if (showOn === "creative") {
    if (type !== "popup") {
      problems.push({
        name: "distribution.showOn",
        reason: "Only a Pop-up can show only when a creative opens it; use pageView or action.",
      });
    }
    if (triggers.length > 0) {
      problems.push({
        name: "distribution.triggers",
        reason: "A Pop-up a creative opens has no triggers; send an empty list with showOn creative.",
      });
    }
    if (delaySeconds !== 0) {
      problems.push({
        name: "distribution.delaySeconds",
        reason: "A Pop-up a creative opens shows at once; send delaySeconds 0 with showOn creative.",
      });
    }
  } else if (type !== "popup" && delaySeconds !== 0) {
    problems.push({
      name: "distribution.delaySeconds",
      reason: "Only a Pop-up waits before it shows; send delaySeconds 0 for a feedback button or a banner.",
    });
  }
  const seen = new Set<string>();
  triggers.forEach(({ actionClassId }, index) => {
    if (seen.has(actionClassId)) {
      problems.push({
        name: `distribution.triggers[${index}].actionClassId`,
        reason: "This action is listed more than once.",
        code: "duplicate_identifier",
      });
    }
    seen.add(actionClassId);
  });
  return problems;
};

/**
 * What publishing a Pop-up needs of its content: something to show, a survey for its Survey item, a
 * label for its Button (its Destination is checked with the other types'), a file for each uploaded
 * Image, and a name for the dialog: a default-language Headline or accessible name.
 */
const missingField = (name: string, reason: string): InvalidParam => ({
  name,
  reason,
  code: "missing_required_field",
});

/** What one content item lacks to be published, if anything. */
const getPopupItemPublishProblem = (
  { item, path }: ReturnType<typeof getPopupItems>[number],
  language: string
): InvalidParam | null => {
  if (item.type === "survey" && item.surveyId === null) {
    return missingField(`${path}.surveyId`, "Publishing needs a survey for the Survey item.");
  }
  if (item.type === "button" && isBlankCreativeText(item.label[language])) {
    return missingField(
      `${path}.label.${language}`,
      "Publishing needs a button label in the default language."
    );
  }
  if (item.type === "image" && item.source === "upload" && item.url === null) {
    return missingField(`${path}.url`, "Publishing needs a file for an uploaded image.");
  }
  return null;
};

const getPopupPublishProblems = (content: TPopupContent, language: string): InvalidParam[] => {
  const items = getPopupItems(content);
  const problems: InvalidParam[] =
    items.length === 0
      ? [missingField("content.sections", "Publishing a Pop-up needs at least one content item.")]
      : [];
  problems.push(...items.flatMap((located) => getPopupItemPublishProblem(located, language) ?? []));
  const hasHeadline = items.some(
    ({ item }) => item.type === "headline" && !isBlankCreativeText(item.text[language])
  );
  if (!hasHeadline && isBlankCreativeText(content.accessibleName?.[language])) {
    problems.push(
      missingField(
        `content.accessibleName.${language}`,
        "Publishing a Pop-up needs a name for screen readers: a headline or an accessible name in the default language."
      )
    );
  }
  return problems;
};

/** What publishing needs on top of a valid state: the rules any status but Draft must meet. */
const getPublishProblems = (state: TCreativeState): InvalidParam[] => {
  const problems: InvalidParam[] = [];
  const language = state.defaultLanguage;
  const missing = (name: string, reason: string): InvalidParam => ({
    name,
    reason,
    code: "missing_required_field",
  });

  if (needsDestination(state) && state.destination === null) {
    problems.push(missing("destination", "Publishing needs a Destination: the survey or link this opens."));
  }
  if (state.type === "popup") {
    problems.push(...getPopupPublishProblems(state.content, language));
  } else {
    for (const text of CREATIVE_TEXTS[state.type]) {
      const map = readCreativeTextMap(state.content, text);
      if (text.publish && map && isBlankCreativeText(map[language])) {
        problems.push(
          missing(
            `content.${getCreativeTextPath(text)}.${language}`,
            `Publishing needs a ${text.publish.name} in the default language.`
          )
        );
      }
    }
  }
  if (state.distribution.showOn === "action" && state.distribution.triggers.length === 0) {
    problems.push(
      missing("distribution.triggers", "Publishing a creative that shows on an action needs an action.")
    );
  }
  return problems;
};

/** What a creative's Destination may be, by its type and content; references are the service's. */
const getDestinationProblems = (state: TCreativeState): InvalidParam[] => {
  const { destination } = state;
  if (destination === null) return [];
  if (state.type === "banner" && state.content.button === null) {
    return [
      {
        name: "destination",
        reason: "A banner without a button opens nothing: set destination to null, or add a button.",
      },
    ];
  }
  if (state.type !== "popup") return [];
  if (destination.type === "popup") {
    return [
      {
        name: "destination.type",
        reason: "A Pop-up's button opens a survey or a link, never another Pop-up.",
      },
    ];
  }
  if (popupHasSurveyItem(state.content)) {
    return [
      {
        name: "destination",
        reason:
          "A Pop-up that holds a survey opens nothing: set destination to null. The survey goes in the Survey item.",
      },
    ];
  }
  if (!popupHasButton(state.content)) {
    return [
      {
        name: "destination",
        reason: "A Pop-up without a button opens nothing: set destination to null, or add a button.",
      },
    ];
  }
  return [];
};

const textLength = (runs: readonly { text: string }[]): number =>
  runs.reduce((total, { text }) => total + text.length, 0);

/**
 * What a Pop-up's content must be in any status: one Survey item or one Button at most, never both;
 * ids unique across Sections and items; a brand kit logo without a URL; a Text within its characters.
 */
const getPopupContentProblems = (content: TPopupContent): InvalidParam[] => {
  const problems: InvalidParam[] = [];
  const items = getPopupItems(content);
  const surveyItems = items.filter(({ item }) => item.type === "survey");
  const buttons = items.filter(({ item }) => item.type === "button");
  surveyItems.slice(1).forEach(({ path }) => {
    problems.push({ name: path, reason: "A Pop-up holds at most one survey: remove this Survey item." });
  });
  buttons.slice(1).forEach(({ path }) => {
    problems.push({ name: path, reason: "A Pop-up has at most one button: remove this Button." });
  });
  if (surveyItems.length > 0 && buttons.length > 0) {
    problems.push({
      name: buttons[0].path,
      reason: "A Pop-up holds a survey or has a button, never both: remove the Button or the Survey item.",
    });
  }

  const seen = new Set<string>();
  const checkId = (id: string, name: string) => {
    if (seen.has(id)) {
      problems.push({
        name,
        reason: `The id ${id} is used more than once; Section and item ids must be unique in the Pop-up.`,
        code: "duplicate_identifier",
      });
    }
    seen.add(id);
  };
  content.sections.forEach((section, sectionIndex) => {
    checkId(section.id, `content.sections[${sectionIndex}].id`);
  });
  for (const { item, path } of items) {
    checkId(item.id, `${path}.id`);
    if (item.type === "image" && item.source === "brandKitLogo" && item.url !== null) {
      problems.push({
        name: `${path}.url`,
        reason: "An image that shows the brand kit logo has no URL of its own: send url null.",
      });
    }
    if (item.type === "text") {
      for (const [locale, runs] of Object.entries(item.text)) {
        if (textLength(runs) > POPUP_MAX_TEXT_LENGTH) {
          problems.push({
            name: `${path}.text.${locale}`,
            reason: `A Text holds at most ${POPUP_MAX_TEXT_LENGTH} characters per language, across all its runs.`,
          });
        }
      }
    }
  }
  return problems;
};

/**
 * Whether the change pauses or closes a published creative and does nothing else. That takes it down,
 * which needs none of the publish rules: a creative can stop meeting them through no edit of its own
 * (its last action deleted, its survey unlinked by an archive purge), and taking it down must not wait
 * on repairs first. Anything changed alongside the status, and
 * a Draft being paused or closed (which publishes it), is checked as usual.
 */
const isTakedown = (next: TCreativeState, previous: TCreativeState | null): boolean =>
  previous !== null &&
  previous.status !== "draft" &&
  (next.status === "paused" || next.status === "completed") &&
  JSON.stringify({ ...next, status: previous.status }) === JSON.stringify(previous);

/**
 * Everything wrong with `next`, as `invalid_params`. `previous` is the stored state on a patch, where
 * a published creative may not go back to Draft, and pausing or closing it needs no publish rules
 * (`isTakedown`). References that need the database (the survey, the action classes) are checked by
 * the service inside the write's transaction.
 */
export const validateCreativeState = (
  next: TCreativeState,
  previous: TCreativeState | null = null
): InvalidParam[] => {
  const problems = [
    ...getLanguageProblems(next),
    ...getDistributionProblems(next.type, next.distribution),
    ...getDestinationProblems(next),
    ...(next.type === "popup" ? getPopupContentProblems(next.content) : []),
  ];
  const { startAt, endAt } = next.schedule;
  if (startAt && endAt && endAt <= startAt) {
    problems.push({ name: "schedule.endAt", reason: "The end must be after the start." });
  }
  if (previous && previous.status !== "draft" && next.status === "draft") {
    problems.push({
      name: "status",
      reason: "A published creative can't go back to Draft: pause or close it instead.",
    });
  }
  if (next.status !== "draft" && !isTakedown(next, previous)) problems.push(...getPublishProblems(next));
  return problems;
};

/** Why a Pop-up can't be a feedback button's or banner's Destination, found inside the write. */
export type TDestinationPopupIssue = "notFound" | "notPopup" | "archived" | "self";

const DESTINATION_POPUP_ISSUE_REASONS: Record<TDestinationPopupIssue, string> = {
  notFound: "No creative with this id exists in the creative's workspace.",
  notPopup: "This creative isn't a Pop-up: only a Pop-up can be opened as a Destination.",
  archived: "This Pop-up is archived. Restore it, or choose another Pop-up.",
  self: "A creative can't open itself.",
};

/** Why a Pop-up's brand kit can't be used, as `lockBrandKitsForUse` answers. */
export type TBrandKitIssue = "not_found" | "not_available";

const BRAND_KIT_ISSUE_REASONS: Record<TBrandKitIssue, string> = {
  not_found: "No brand kit with this id exists in the creative's organization.",
  not_available: "This brand kit isn't available in the creative's workspace.",
};

/** Where the write names its linked survey: the Destination, or the Survey item of a Pop-up. */
const getLinkedSurveyParam = (state: TCreativeState): string => {
  if (state.type === "popup") {
    const surveyItem = getPopupItems(state.content).find(({ item }) => item.type === "survey");
    if (surveyItem) return `${surveyItem.path}.surveyId`;
  }
  return "destination.surveyId";
};

/** The references a write's state makes that the database refused, as `invalid_params`. */
export const getCreativeReferenceProblems = ({
  state,
  destinationIssue,
  popupIssue = null,
  brandKitIssue = null,
  invalidUploadParams = [],
  wrongTypeUploadParams = [],
  missingActionClassIds,
}: {
  state: TCreativeState;
  /** The linked survey's: the Destination survey, or the survey a Pop-up's Survey item holds. */
  destinationIssue: TDestinationSurveyIssue | null;
  popupIssue?: TDestinationPopupIssue | null;
  brandKitIssue?: TBrandKitIssue | null;
  /** The `invalid_params` names of the Pop-up's file URLs that aren't this workspace's uploads. */
  invalidUploadParams?: readonly string[];
  /** The `invalid_params` names of the Pop-up's uploads whose bytes aren't an image of their name's type. */
  wrongTypeUploadParams?: readonly string[];
  missingActionClassIds: ReadonlySet<string>;
}): InvalidParam[] => {
  const problems: InvalidParam[] = [];
  if (destinationIssue) {
    problems.push({
      name: getLinkedSurveyParam(state),
      reason: DESTINATION_SURVEY_ISSUE_REASONS[destinationIssue],
      code: "invalid_reference",
    });
  }
  if (popupIssue) {
    problems.push({
      name: "destination.popupId",
      reason: DESTINATION_POPUP_ISSUE_REASONS[popupIssue],
      code: "invalid_reference",
    });
  }
  if (brandKitIssue) {
    problems.push({
      name: "styling.brandKitId",
      reason: BRAND_KIT_ISSUE_REASONS[brandKitIssue],
      code: "invalid_reference",
    });
  }
  for (const name of invalidUploadParams) {
    problems.push({
      name,
      reason:
        "Must be a file uploaded to this Formbricks instance for the creative's workspace; external and data: URLs aren't allowed.",
      code: "invalid_reference",
    });
  }
  for (const name of wrongTypeUploadParams) {
    problems.push({
      name,
      reason:
        "Must be a PNG, JPEG, WebP or GIF image of the type its file name says; this file's content is not.",
      code: "invalid_reference",
    });
  }
  state.distribution.triggers.forEach(({ actionClassId }, index) => {
    if (missingActionClassIds.has(actionClassId)) {
      problems.push({
        name: `distribution.triggers[${index}].actionClassId`,
        reason: "No action with this id exists in the creative's workspace.",
        code: "invalid_reference",
      });
    }
  });
  return problems;
};

/**
 * The state without a linked survey that can no longer be linked: a Destination survey becomes no
 * Destination, a Pop-up's held survey leaves its Survey item empty.
 */
const withoutIneligibleSurvey = (
  state: TCreativeState,
  destinationIssue: TDestinationSurveyIssue | null
): TCreativeState => {
  if (!destinationIssue) return state;
  if (state.destination?.type === "survey") return { ...state, destination: null };
  if (state.type === "popup" && getPopupHeldSurveyId(state.content) !== null) {
    return {
      ...state,
      content: {
        ...state.content,
        sections: state.content.sections.map((section) => ({
          ...section,
          items: section.items.map((item) => (item.type === "survey" ? { ...item, surveyId: null } : item)),
        })),
      },
    };
  }
  return state;
};

/** The state without a Pop-up Destination that can no longer be opened (archived, or gone). */
const withoutIneligiblePopup = (
  state: TCreativeState,
  popupIssue: TDestinationPopupIssue | null
): TCreativeState =>
  popupIssue && state.destination?.type === "popup" ? { ...state, destination: null } : state;

/**
 * An archived creative coming back, always as a Draft, so it never reappears on a site
 * by surprise: its author publishes it again. A survey that can no longer be a Destination (or be held
 * by a Pop-up), and a Pop-up that can no longer be opened, are unlinked. `publishedAt` stays: it records when the creative was first published.
 */
export const planCreativeRestore = (
  state: TCreativeState,
  destinationIssue: TDestinationSurveyIssue | null,
  popupIssue: TDestinationPopupIssue | null = null
): TCreativeState => ({
  ...withoutIneligiblePopup(withoutIneligibleSurvey(state, destinationIssue), popupIssue),
  status: "draft",
  archivedAt: null,
});

/** A copy as a new Draft, never archived; a survey or Pop-up that can no longer be linked is left out. */
export const planCreativeDuplicate = (
  state: TCreativeState,
  destinationIssue: TDestinationSurveyIssue | null,
  popupIssue: TDestinationPopupIssue | null = null
): TCreativeState => ({
  ...withoutIneligiblePopup(withoutIneligibleSurvey(state, destinationIssue), popupIssue),
  name: `${state.name.slice(0, MAX_NAME_LENGTH - COPY_SUFFIX.length)}${COPY_SUFFIX}`,
  status: "draft",
  publishedAt: null,
  archivedAt: null,
});

/**
 * The Pop-up's file URLs that the write adds, with their `invalid_params` names: the ones `previous`
 * doesn't already show. A file already shown is not checked again, so an unrelated edit never fails on it.
 */
export const getAddedPopupUploads = (
  state: TCreativeState,
  previous: TCreativeState | null
): { path: string; url: string }[] => {
  if (state.type !== "popup") return [];
  const shown = new Set(
    previous?.type === "popup" ? getPopupUploadUrls(previous.content).map(({ url }) => url) : []
  );
  return getPopupUploadUrls(state.content).filter(({ url }) => !shown.has(url));
};
