import type { z } from "zod";
import type { CreateCreativeRequestZodType, PatchCreativeRequestZodType } from "@formbricks/api-v3-schemas";
import { ZShowConditions } from "@formbricks/types/show-conditions";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import {
  CREATIVE_TYPE_SCHEMAS,
  DEFAULT_CREATIVE_DISTRIBUTION,
  DEFAULT_CREATIVE_STYLING,
  type TCreativeDistribution,
  type TCreativeSchedule,
  type TCreativeState,
  type TCreativeTypedGroups,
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
  type TPopupStyling,
  getPopupTextMaps,
  popupHasButton,
  popupHasSurveyItem,
} from "./popup";
import { getPopupContentProblems, getPopupPublishProblems, missingField } from "./popup-write-rules";

/**
 * The rules every creative write follows, as pure functions over `TCreativeState`: what a create
 * builds, how a patch replaces groups, and what a state must satisfy (always, and to be published). A
 * Pop-up's own content rules are in `popup-write-rules.ts`; references, restore and duplicate in
 * `reference-rules.ts`. The service runs them; nothing here touches storage.
 */

export type TCreativeCreateInput = CreateCreativeRequestZodType;
export type TCreativePatchInput = PatchCreativeRequestZodType;

type TPlanResult = { ok: true; state: TCreativeState } | { ok: false; invalidParams: InvalidParam[] };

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

/** What publishing needs on top of a valid state: the rules any status but Draft must meet. */
const getPublishProblems = (state: TCreativeState): InvalidParam[] => {
  const problems: InvalidParam[] = [];
  const language = state.defaultLanguage;

  if (needsDestination(state) && state.destination === null) {
    problems.push(
      missingField("destination", "Publishing needs a Destination: the survey or link this opens.")
    );
  }
  if (state.type === "popup") {
    problems.push(...getPopupPublishProblems(state.content, language));
  } else {
    for (const text of CREATIVE_TEXTS[state.type]) {
      const map = readCreativeTextMap(state.content, text);
      if (text.publish && map && isBlankCreativeText(map[language])) {
        problems.push(
          missingField(
            `content.${getCreativeTextPath(text)}.${language}`,
            `Publishing needs a ${text.publish.name} in the default language.`
          )
        );
      }
    }
  }
  if (state.distribution.showOn === "action" && state.distribution.triggers.length === 0) {
    problems.push(
      missingField("distribution.triggers", "Publishing a creative that shows on an action needs an action.")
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
