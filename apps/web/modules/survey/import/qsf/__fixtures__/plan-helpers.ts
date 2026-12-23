import { AIOutputTokenLimitError } from "@formbricks/ai";
import { SURVEY_IMPORT_AI_MAX_OUTPUT_TOKENS_PER_CALL } from "../../limits";
import { type TQsfPlanGenerate, planQsfImport } from "../ai-plan";
import { readQsf } from "../read-qsf";
import { sanitizeQsfTexts } from "../sanitize-text";
import { loadQsfFixture } from "./load-fixture";

const prepare = async (fixture: string) => {
  const survey = readQsf(loadQsfFixture(fixture));
  const texts = await sanitizeQsfTexts(survey, new AbortController().signal);
  return { survey, texts };
};

const plan = async (
  fixture: string,
  generate: TQsfPlanGenerate,
  options: { signal?: AbortSignal; deadlineInMs?: number; callTimeoutMs?: number } = {}
) => {
  const { survey, texts } = await prepare(fixture);
  return planQsfImport({
    survey,
    texts,
    generate,
    signal: options.signal ?? new AbortController().signal,
    deadline: performance.now() + (options.deadlineInMs ?? 120_000),
    callTimeoutMs: options.callTimeoutMs,
  });
};

const planSurvey = async (qsf: Record<string, unknown>, generate: TQsfPlanGenerate) => {
  const survey = readQsf(qsf);
  const texts = await sanitizeQsfTexts(survey, new AbortController().signal);
  return planQsfImport({
    survey,
    texts,
    generate,
    signal: new AbortController().signal,
    deadline: performance.now() + 120_000,
  });
};

const tooLong = () =>
  new AIOutputTokenLimitError({
    maxOutputTokens: SURVEY_IMPORT_AI_MAX_OUTPUT_TOKENS_PER_CALL,
    outputTokens: SURVEY_IMPORT_AI_MAX_OUTPUT_TOKENS_PER_CALL,
  });

export { prepare, plan, planSurvey, tooLong };
