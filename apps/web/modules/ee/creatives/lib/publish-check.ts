import { isWebUrl } from "@formbricks/types/web-url";
import { validateDateTimeRange } from "@/modules/ui/components/date-time-picker/lib/date-time";
import { hasIncompleteConditions } from "./creative-show-conditions";
import { getCreativeFormTexts, isBlankCreativeText, readCreativeFormText } from "./creative-texts";
import { type TCreativeEditorForm, formNeedsDestination } from "./editor-form";
import { type TPopupContentIssue, getPopupContentIssues } from "./popup-editor";

/**
 * What blocks Save and Publish in the editor, and which tab owns the fix. These mirror the v3 rules
 * (`write-rules.ts`) so the author is sent to the field before a request is made; the server stays the
 * judge, and whatever it still refuses is routed to a tab by `getInvalidParamTab`.
 *
 * A draft saves with gaps: only what the API would refuse even for a draft blocks it (no name, a link
 * that isn't one, a Show when condition without its value, an end before the start). Anything published
 * must meet every publish rule on each save.
 */

export type TCreativeEditorTab = "content" | "language" | "styling" | "settings";

export type TPublishIssue =
  | "name_missing"
  | "label_missing"
  | "message_missing"
  | "button_label_missing"
  | "survey_missing"
  | "survey_not_allowed"
  | "popup_missing"
  | "link_invalid"
  | "action_missing"
  | "condition_incomplete"
  | "end_before_start"
  | TPopupContentIssue;

/** `null`: the name field in the header, outside the tabs. */
export const PUBLISH_ISSUE_TABS: Record<TPublishIssue, TCreativeEditorTab | null> = {
  name_missing: null,
  label_missing: "content",
  message_missing: "content",
  button_label_missing: "content",
  survey_missing: "content",
  survey_not_allowed: "content",
  popup_missing: "content",
  link_invalid: "content",
  action_missing: "settings",
  condition_incomplete: "settings",
  // The schedule is a card on the Settings tab.
  end_before_start: "settings",
  popup_content_missing: "content",
  popup_name_missing: "content",
  popup_survey_missing: "content",
  popup_image_missing: "content",
  popup_button_label_missing: "content",
};

const MAX_LINK_LENGTH = 2048;

const isBlank = (value: string): boolean => value.trim() === "";

/** The v3 link Destination rule (`CreativeLinkDestinationInput`, `isWebUrl`), so the editor and the API agree. */
export const isValidLink = (url: string): boolean => {
  const trimmed = url.trim();
  return trimmed.length <= MAX_LINK_LENGTH && isWebUrl(trimmed);
};

const getContentIssues = ({ content, languages }: TCreativeEditorForm): TPublishIssue[] => {
  if (content.type === "popup") {
    // Each kind once: the rows that show it are the Content tab's to find (`getPopupContentIssues`).
    return [...new Set(getPopupContentIssues(content, languages.defaultLanguage).map(({ issue }) => issue))];
  }
  return getCreativeFormTexts(content).flatMap(({ field, publish }) =>
    publish && isBlankCreativeText(readCreativeFormText(content, field)) ? [publish.issue] : []
  );
};

/** What publishing knows beyond the form: the picked surveys that can no longer be a Destination. */
export type TPublishContext = Readonly<{ notAllowedSurveyIds?: readonly string[] }>;

const getDestinationIssues = (
  form: TCreativeEditorForm,
  { notAllowedSurveyIds = [] }: TPublishContext
): TPublishIssue[] => {
  if (!formNeedsDestination(form.content)) return [];
  const { destination } = form;
  if (destination.type === "survey") {
    if (!destination.surveyId) return ["survey_missing"];
    return notAllowedSurveyIds.includes(destination.surveyId) ? ["survey_not_allowed"] : [];
  }
  // Which Pop-up may be opened (same workspace, not archived) is the server's to check.
  if (destination.type === "popup") return destination.popupId ? [] : ["popup_missing"];
  return isValidLink(destination.url) ? [] : ["link_invalid"];
};

/** When an action fires needs an action; a condition the card left without its value is refused by the API. */
const getActionIssues = ({ distribution }: TCreativeEditorForm): TPublishIssue[] =>
  distribution.showOn === "action" && distribution.actionClassIds.length === 0 ? ["action_missing"] : [];

const getConditionIssues = ({ distribution }: TCreativeEditorForm): TPublishIssue[] =>
  hasIncompleteConditions(distribution.conditions) ? ["condition_incomplete"] : [];

const getScheduleIssues = ({ schedule }: TCreativeEditorForm): TPublishIssue[] =>
  validateDateTimeRange(schedule.startAt, schedule.endAt) ? ["end_before_start"] : [];

const getNameIssues = ({ name }: TCreativeEditorForm): TPublishIssue[] =>
  isBlank(name) ? ["name_missing"] : [];

export const getPublishIssues = (
  form: TCreativeEditorForm,
  context: TPublishContext = {}
): TPublishIssue[] => [
  ...getNameIssues(form),
  ...getContentIssues(form),
  ...getDestinationIssues(form, context),
  ...getActionIssues(form),
  ...getConditionIssues(form),
  ...getScheduleIssues(form),
];

/** What stops Save: everything Publish needs once published; for a draft, only what the API refuses. */
export const getSaveIssues = (
  form: TCreativeEditorForm,
  { published }: { published: boolean }
): TPublishIssue[] => {
  if (published) return getPublishIssues(form);
  const { destination } = form;
  const hasBrokenLink =
    formNeedsDestination(form.content) &&
    destination.type === "link" &&
    !isBlank(destination.url) &&
    !isValidLink(destination.url);
  return [
    ...getNameIssues(form),
    ...(hasBrokenLink ? (["link_invalid"] as const) : []),
    ...getConditionIssues(form),
    ...getScheduleIssues(form),
  ];
};

const PARAM_GROUP_TABS = new Map<string, TCreativeEditorTab>([
  ["content", "content"],
  ["destination", "content"],
  ["defaultLanguage", "language"],
  ["languages", "language"],
  ["styling", "styling"],
  ["distribution", "settings"],
  ["schedule", "settings"],
]);

/** The tab that edits a field a v3 write refused (its `invalid_params[].name`); `null` for the header. */
export const getInvalidParamTab = (paramName: string): TCreativeEditorTab | null => {
  const [group] = paramName.split(/[.[]/);
  return PARAM_GROUP_TABS.get(group) ?? null;
};
