import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TSurveyText } from "@/modules/survey/lib/survey-texts";
import { isRichTextProperty, walkSurveyTexts } from "@/modules/survey/lib/survey-texts";

/**
 * The translations workbook's visible row identifier (ENG-4009). A locator names the text by the ids of
 * what holds it, never by position, so sorting the sheet or reordering the survey does not move a row to
 * another text:
 *
 *   survey > welcomeCard > headline
 *   survey > blocks[block-1] > buttonLabel
 *   survey > elements[open] > headline
 *   survey > elements[single] > choices[no] > label
 *   survey > elements[matrix] > rows[row-price] > label
 *   survey > elements[address] > addressLine1 > placeholder
 *   survey > elements[form] > fields[field-name] > label
 *   survey > endings[ending-thanks] > headline
 *
 * `>` separates segments and `[id]` selects by id. Spaces around `>` are optional; the canonical form
 * writes one space on each side. Ids are percent-encoded inside the brackets, so an id that somehow holds
 * `]` or `>` cannot end a segment early.
 */

export const TRANSLATIONS_LOCATOR_ROOT = "survey";

const SEGMENT_SEPARATOR = " > ";

const encodeId = (id: string): string => encodeURIComponent(id);

const decodeId = (id: string): string | null => {
  try {
    return decodeURIComponent(id);
  } catch {
    return null;
  }
};

type TLocatorSegment = { name: string; id: string | null };

const locatorSegment = (name: string, id?: string): TLocatorSegment => ({
  name,
  id: id === undefined ? null : encodeId(id),
});

const renderSegment = ({ name, id }: TLocatorSegment): string => (id === null ? name : `${name}[${id}]`);

const fieldLocator = (field: TSurveyText["field"]): TLocatorSegment[] => {
  switch (field.kind) {
    case "property":
      return [locatorSegment(field.property)];
    case "choice":
      return [locatorSegment("choices", field.choiceId), locatorSegment(field.property)];
    case "matrixRow":
      return [locatorSegment("rows", field.rowId), locatorSegment("label")];
    case "matrixColumn":
      return [locatorSegment("columns", field.columnId), locatorSegment("label")];
    case "subField":
      return [locatorSegment(field.subField), locatorSegment("placeholder")];
    case "formField":
      return [locatorSegment("fields", field.fieldId), locatorSegment(field.property)];
  }
  throw new Error("Unhandled survey text field", { cause: field satisfies never });
};

/** The visible locator of one walked text, in canonical form. */
export const locatorOf = (text: TSurveyText): string => {
  const owner = text.owner;
  const segments: TLocatorSegment[] = [locatorSegment(TRANSLATIONS_LOCATOR_ROOT)];

  switch (owner.kind) {
    case "welcomeCard":
      segments.push(locatorSegment("welcomeCard"));
      break;
    case "block":
      segments.push(locatorSegment("blocks", owner.blockId));
      break;
    case "element":
      segments.push(locatorSegment("elements", owner.element.id));
      break;
    case "ending":
      segments.push(locatorSegment("endings", owner.endingId));
      break;
  }

  segments.push(...fieldLocator(text.field));
  return segments.map(renderSegment).join(SEGMENT_SEPARATOR);
};

const SEGMENT_PATTERN = /^([A-Za-z][A-Za-z0-9]*)(?:\[([^\]]*)\])?$/;

const parseSegment = (raw: string): TLocatorSegment | null => {
  const match = SEGMENT_PATTERN.exec(raw.trim());
  if (!match) return null;
  const [, name, encodedId] = match;
  if (!name) return null;
  if (encodedId === undefined) return { name, id: null };
  // The id is kept exactly as decoded, whitespace included: a survey id can be any string, and `[%20]` names
  // an id of one space. The pattern's `[^\]]*` keeps a literal `]` out of the id, so an encoded one (`%5D`)
  // round-trips without ending the segment early, and a malformed escape is refused by `decodeId`.
  const id = decodeId(encodedId);
  if (id === null) return null;
  return { name, id: encodeId(id) };
};

const COLLECTION_SEGMENTS = new Set(["choices", "rows", "columns", "fields"]);

const isFieldSegment = (segment: TLocatorSegment | undefined): boolean => segment?.id === null;

const isValidElementRest = (rest: TLocatorSegment[]): boolean => {
  if (rest.length === 1) return isFieldSegment(rest[0]);
  if (rest.length !== 2) return false;
  const [second, third] = rest;
  if (!second || !third || !isFieldSegment(third)) return false;
  const collection = second.id !== null && COLLECTION_SEGMENTS.has(second.name);
  const subField = second.id === null && third.name === "placeholder";
  return collection || subField;
};

const isValidLocatorShape = (holder: TLocatorSegment | undefined, rest: TLocatorSegment[]): boolean => {
  if (!holder || rest.length === 0) return false;
  if (holder.name === "welcomeCard")
    return holder.id === null && rest.length === 1 && isFieldSegment(rest[0]);
  if (holder.name === "blocks" || holder.name === "endings") {
    return holder.id !== null && rest.length === 1 && isFieldSegment(rest[0]);
  }
  if (holder.name === "elements") return holder.id !== null && isValidElementRest(rest);
  return false;
};

/** A locator in the canonical spelling, or `null` when it is not shaped like one. */
export const canonicalLocator = (locator: string): string | null => {
  const parts = locator.split(">").map((part) => part.trim());
  if (parts.length < 3 || parts.includes("")) return null;
  if (parts[0]?.toLowerCase() !== TRANSLATIONS_LOCATOR_ROOT) return null;

  const segments: TLocatorSegment[] = [locatorSegment(TRANSLATIONS_LOCATOR_ROOT)];
  for (const part of parts.slice(1)) {
    const segment = parseSegment(part);
    if (!segment) return null;
    segments.push(segment);
  }

  const [holder, ...rest] = segments.slice(1);
  if (!isValidLocatorShape(holder, rest)) return null;
  return segments.map(renderSegment).join(SEGMENT_SEPARATOR);
};

export interface TTranslationsLocatorIndex {
  byLocator: Map<string, TSurveyText>;
  /** Locators more than one walked text produced: an id collides, so no row can say which text it means. */
  duplicates: ReadonlySet<string>;
}

/**
 * Every text the survey can show, indexed by its locator. A locator two texts share is left out of the
 * index: a row naming it would otherwise write to whichever text the walk happened to reach first.
 */
export const indexSurveyTextsByLocator = (survey: TSurvey): TTranslationsLocatorIndex => {
  const byLocator = new Map<string, TSurveyText>();
  const duplicates = new Set<string>();
  for (const text of walkSurveyTexts(survey)) {
    const locator = locatorOf(text);
    if (byLocator.has(locator)) {
      byLocator.delete(locator);
      duplicates.add(locator);
      continue;
    }
    if (duplicates.has(locator)) continue;
    byLocator.set(locator, text);
  }
  return { byLocator, duplicates };
};

/**
 * Whether a locator names a stored rich text. A locator ends with the text's own property name, so this
 * is the same rule `walkSurveyTexts` sets `isRichText` by: the server picks the sanitizer from it.
 */
export const isRichTextLocator = (locator: string): boolean =>
  isRichTextProperty(locator.split(">").at(-1)?.trim() ?? "");
