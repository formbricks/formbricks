/** Excel's own limit on a sheet's name. */
const MAX_SHEET_NAME_LENGTH = 31;

/** `text` cut to `max` UTF-16 units, which Excel counts in, without splitting a character in two. */
const cut = (text: string, max: number): string => {
  let result = "";
  for (const character of text) {
    if (result.length + character.length > max) break;
    result += character;
  }
  return result.trimEnd();
};

/** What reads as cut off when it stands right before "…". */
const DANGLING = new Set([" ", ",", ";", "–", "-"]);

const trimDangling = (text: string): string => {
  let end = text.length;
  while (DANGLING.has(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
};

/** `text` in `max` units at most: cut after a whole word where there is one, and marked with "…". */
const shorten = (text: string, max: number): string => {
  if (text.length <= max) return text;
  const start = cut(text, max - 1);
  const lastSpace = start.lastIndexOf(" ");
  const endsOnWord = text[start.length] === " ";
  const words = endsOnWord || lastSpace <= 0 ? start : start.slice(0, lastSpace);
  return `${trimDangling(words)}…`;
};

const isEdgeCharacter = (character: string | undefined): boolean => character === "'" || character === " ";

/** `text` without the apostrophes and spaces at either end. */
const trimEdges = (text: string): string => {
  let start = 0;
  let end = text.length;
  while (isEdgeCharacter(text[start])) start += 1;
  while (end > start && isEdgeCharacter(text[end - 1])) end -= 1;
  return text.slice(start, end);
};

/** A name of any length. Excel refuses `\ / ? * [ ] :` in a name, one that starts or ends with an apostrophe, and "History". */
const cleanSheetName = (name: string, fallback: string): string => {
  const readable = name
    // eslint-disable-next-line no-control-regex -- control characters cannot stand in a sheet name
    .replaceAll(/[\\/?*[\]:\u0000-\u001F]/g, " ")
    .replaceAll(/\s+/g, " ");
  const cleaned = trimEdges(readable);
  if (cleaned === "") return fallback;
  return cleaned.toLowerCase() === "history" ? `${cleaned} 1` : cleaned;
};

/**
 * One valid sheet name per name, in order: Excel takes a name once, whatever its case, so a second "NPS" is
 * "NPS (2)". `fallback` stands in for a name with nothing Excel can show.
 */
export const toSheetNames = (names: readonly string[], fallback: string): string[] => {
  const taken = new Set<string>();
  return names.map((name) => {
    const base = cleanSheetName(name, fallback);
    let candidate = shorten(base, MAX_SHEET_NAME_LENGTH);
    let count = 2;
    while (taken.has(candidate.toLowerCase())) {
      const suffix = ` (${count})`;
      candidate = `${shorten(base, MAX_SHEET_NAME_LENGTH - suffix.length)}${suffix}`;
      count += 1;
    }
    taken.add(candidate.toLowerCase());
    return candidate;
  });
};
