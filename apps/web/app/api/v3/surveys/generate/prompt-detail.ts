import {
  V3_SURVEY_GENERATE_PROMPT_DETAIL_CJK_CHARACTERS_PER_WORD,
  V3_SURVEY_GENERATE_PROMPT_DETAIL_CJK_CHARACTER_WEIGHT,
  V3_SURVEY_GENERATE_PROMPT_DETAIL_MIN_LENGTH,
  V3_SURVEY_GENERATE_PROMPT_DETAIL_MIN_WORDS,
} from "./constants";

// Characters used by Chinese or Japanese: Han, Hiragana and Katakana, including the shared
// prolonged-sound mark "ー" and CJK punctuation such as "、" and "。".
const CJK_CHARACTER_PATTERN = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]/gu;
const LETTER_OR_NUMBER_PATTERN = /[\p{L}\p{N}]/u;
// What separates words in such a prompt: those characters, plus the full-width punctuation ("，", "：")
// written between them, which would otherwise count as a word of its own.
const CJK_WORD_SEPARATOR_PATTERN =
  /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\uFF01-\uFF0F\uFF1A-\uFF20]/gu;

/**
 * Whether a prompt says enough to generate a survey from: at least 24 characters and 4 words once
 * trimmed. The one copy of the rule. The generate routes refuse a prompt that fails it before any AI
 * call, and the Create with AI form gates its Create button on it (ENG-2187), so the two cannot drift.
 *
 * Chinese and Japanese put no spaces between words, so their letters are counted apart from the
 * whitespace-separated words: each counts three times toward the length, and every two make a word
 * (ENG-7512). Plain arithmetic rather than `Intl.Segmenter`, whose word splits depend on the runtime's
 * ICU data and which browsers in Next's targets (Firefox before 125) lack, so the form and the routes
 * give the same answer.
 */
export const isV3SurveyGeneratePromptDetailed = (prompt: string): boolean => {
  const normalizedPrompt = prompt.trim();
  const cjkLetterCount = (normalizedPrompt.match(CJK_CHARACTER_PATTERN) ?? []).filter((character) =>
    LETTER_OR_NUMBER_PATTERN.test(character)
  ).length;

  const spacedWordCount = normalizedPrompt
    .replace(CJK_WORD_SEPARATOR_PATTERN, " ")
    .split(/\s+/)
    .filter(Boolean).length;
  const wordCount =
    spacedWordCount + Math.ceil(cjkLetterCount / V3_SURVEY_GENERATE_PROMPT_DETAIL_CJK_CHARACTERS_PER_WORD);
  const length =
    normalizedPrompt.length + cjkLetterCount * (V3_SURVEY_GENERATE_PROMPT_DETAIL_CJK_CHARACTER_WEIGHT - 1);

  return (
    length >= V3_SURVEY_GENERATE_PROMPT_DETAIL_MIN_LENGTH &&
    wordCount >= V3_SURVEY_GENERATE_PROMPT_DETAIL_MIN_WORDS
  );
};
