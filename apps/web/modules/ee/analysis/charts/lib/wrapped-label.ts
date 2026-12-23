import { TOPIC_PATH_SEPARATOR } from "@/modules/ee/analysis/lib/topic-field-definitions";
import { AXIS_CHAR_WIDTH, ELLIPSIS, headOf } from "./chart-utils";

/**
 * Han, kana, Hangul and full-width forms. A browser may wrap between any two of them, as Chinese, Japanese
 * and Korean are written without spaces, and each is about two Latin letters wide.
 */
const WIDE_CHAR_CLASS = String.raw`[\u1100-\u11FF\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFF60]`;
const WIDE_CHARS = new RegExp(WIDE_CHAR_CLASS, "g");
const AROUND_WIDE_CHAR = new RegExp(`(?<=${WIDE_CHAR_CLASS})|(?=${WIDE_CHAR_CLASS})`);

/**
 * The breakable pieces of a word: a browser wraps after a hyphen, so "Two-factor" is "Two-", "factor", and
 * around every wide character, so "返金の遅れ" is five pieces.
 */
const wordPieces = (word: string): string[] =>
  word
    .split(/(?<=-)(?=.)/)
    .flatMap((piece) => piece.split(AROUND_WIDE_CHAR))
    .filter((piece) => piece.length > 0);

/** Width of `text` in Latin characters: a wide character counts two. Each is one UTF-16 unit. */
const textUnits = (text: string): number => text.length + (text.match(WIDE_CHARS)?.length ?? 0);

/** `text` with each piece of a word wider than `cap` characters cut to fit, ending in the mark. */
const clampWords = (text: string, cap: number): string =>
  text
    .split(" ")
    .map((word) =>
      wordPieces(word)
        .map((piece) =>
          textUnits(piece) > cap ? headOf(piece, Math.max(1, cap - ELLIPSIS.length)) + ELLIPSIS : piece
        )
        .join("")
    )
    .join(" ");

/**
 * Lines `text` takes when wrapped greedily at spaces, after hyphens and around wide characters, `cap` Latin
 * characters to a line.
 */
const countWrappedLines = (text: string, cap: number): number => {
  let lines = 1;
  let used = 0;
  text.split(" ").forEach((word) => {
    wordPieces(word).forEach((piece, pieceIndex) => {
      // A space only separates words; the pieces of one word join directly.
      const gap = used > 0 && pieceIndex === 0 ? 1 : 0;
      const width = textUnits(piece);
      if (used > 0 && used + gap + width > cap) {
        lines += 1;
        used = width;
      } else used += gap + width;
    });
  });
  return lines;
};

/**
 * The most UTF-16 units a text that fits `lines` lines of `cap` can have: every piece is at most `cap` wide
 * once `clampWords` has cut it, and a line break drops at most one space. The scans below start there, so
 * a label thousands of characters long costs no more than one that fills the slot.
 */
const longestFitting = (cap: number, lines: number): number => Math.ceil(lines) * (cap + 1);

/** A "Topic › Subtopic" label with the end of its topic cut until `fits`, the subtopic whole. */
const fitTopicPath = (
  label: string,
  cap: number,
  lines: number,
  fits: (text: string) => boolean
): string | undefined => {
  const at = label.indexOf(TOPIC_PATH_SEPARATOR);
  if (at <= 0) return undefined;
  const tail = clampWords(label.slice(at), cap);
  for (let kept = Math.min(at - 1, longestFitting(cap, lines) - tail.length); kept >= 1; kept--) {
    const head = clampWords(headOf(label, kept).trimEnd(), cap);
    // A word already cut to the slot carries the mark; a second would read as two.
    const candidate = (head.endsWith(ELLIPSIS) ? head : head + ELLIPSIS) + tail;
    if (fits(candidate)) return candidate;
  }
  return undefined;
};

/**
 * A wrapping x-axis label cut to what `lines` lines of a `boxWidth` slot can show, so the CSS line clamp
 * is not what the reader meets: it clips a long word mid-letter and can leave two dots where its mark
 * meets the label's own. A word wider than the slot is cut with the mark; a label with too many lines
 * loses its end, or, for a "Topic › Subtopic" path, the end of its topic so the subtopic stays whole.
 */
export const fitWrappedLabel = (label: string, boxWidth: number, lines: number): string => {
  if (!Number.isFinite(boxWidth) || !Number.isFinite(lines) || boxWidth <= 0 || lines <= 0) return label;
  const cap = Math.max(2, Math.floor(boxWidth / AXIS_CHAR_WIDTH));
  const fits = (text: string) => countWrappedLines(text, cap) <= lines;
  const clamped = clampWords(label, cap);
  if (fits(clamped)) return clamped;

  const pathFit = fitTopicPath(label, cap, lines, fits);
  if (pathFit) return pathFit;
  for (let kept = Math.min(clamped.length - 1, longestFitting(cap, lines)); kept >= 1; kept--) {
    const head = headOf(clamped, kept).trimEnd();
    const candidate = head.endsWith(ELLIPSIS) ? head : head + ELLIPSIS;
    if (fits(candidate)) return candidate;
  }
  return headOf(clamped, 1) + ELLIPSIS;
};
