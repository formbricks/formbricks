import {
  V3_SURVEY_GENERATE_PROMPT_DETAIL_MIN_LENGTH,
  V3_SURVEY_GENERATE_PROMPT_DETAIL_MIN_WORDS,
} from "./constants";

// Scripts written without spaces between words. A run of them is split into words by the ICU word
// dictionary, so "了解用户为什么取消订阅" counts as 5 words rather than 1 (ENG-7512).
const UNSPACED_SCRIPT_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

// Chinese and Japanese characters: one carries about what three Latin letters do, so each counts as
// three characters toward the length rule. "衡量产品市场契合度，了解用户最舍不得失去的功能" (23
// characters) then says enough, and "用户满意度" ("user satisfaction") still does not.
const DENSE_SCRIPT_CHARACTER_PATTERN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const DENSE_SCRIPT_CHARACTER_WEIGHT = 3;

const wordSegmenter =
  typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "word" }) : null;

const countWords = (token: string): number => {
  if (!wordSegmenter || !UNSPACED_SCRIPT_PATTERN.test(token)) return 1;

  let words = 0;
  for (const segment of wordSegmenter.segment(token)) {
    if (segment.isWordLike) words++;
  }
  return Math.max(words, 1);
};

const getPromptLength = (prompt: string): number => {
  const denseCharacters = prompt.match(DENSE_SCRIPT_CHARACTER_PATTERN)?.length ?? 0;
  return prompt.length + denseCharacters * (DENSE_SCRIPT_CHARACTER_WEIGHT - 1);
};

/**
 * Whether a prompt says enough to generate a survey from: at least 24 characters and 4 words once
 * trimmed. Words are split on whitespace, and runs of a script without spaces (Chinese, Japanese,
 * Thai, …) are split by `Intl.Segmenter`. Chinese and Japanese characters count three times toward the
 * length. The one copy of the rule. The generate routes refuse a prompt that fails it before any AI
 * call, and the Create with AI form gates its Create button on it (ENG-2187), so the two cannot drift.
 */
export const isV3SurveyGeneratePromptDetailed = (prompt: string): boolean => {
  const normalizedPrompt = prompt.trim();
  const wordCount = normalizedPrompt
    .split(/\s+/)
    .filter(Boolean)
    .reduce((count, token) => count + countWords(token), 0);

  return (
    getPromptLength(normalizedPrompt) >= V3_SURVEY_GENERATE_PROMPT_DETAIL_MIN_LENGTH &&
    wordCount >= V3_SURVEY_GENERATE_PROMPT_DETAIL_MIN_WORDS
  );
};
