import type { InvalidParam } from "@/app/api/v3/lib/response";
import type { TCreativeState } from "./creative";
import { isBlankCreativeText } from "./creative-texts";
import { type TPopupContent, getPopupItems, getPopupUploadUrls } from "./popup";
import { POPUP_MAX_TEXT_LENGTH } from "./popup-limits";

/**
 * The write rules that only a Pop-up's content has (`write-rules.ts` runs them): what it must be in any
 * status, what publishing needs of it, and which of its files a write adds. Pure functions over the
 * state; nothing here touches storage.
 */

/** A field publishing needs, as `invalid_params`. */
export const missingField = (name: string, reason: string): InvalidParam => ({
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

/**
 * What publishing a Pop-up needs of its content: something to show, a survey for its Survey item, a
 * label for its Button (its Destination is checked with the other types'), a file for each uploaded
 * Image, and a name for the dialog: a default-language Headline or accessible name.
 */
export const getPopupPublishProblems = (content: TPopupContent, language: string): InvalidParam[] => {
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

const textLength = (runs: readonly { text: string }[]): number =>
  runs.reduce((total, { text }) => total + text.length, 0);

/**
 * What a Pop-up's content must be in any status: one Survey item or one Button at most, never both;
 * ids unique across Sections and items; a brand kit logo without a URL; a Text within its characters.
 */
export const getPopupContentProblems = (content: TPopupContent): InvalidParam[] => {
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
