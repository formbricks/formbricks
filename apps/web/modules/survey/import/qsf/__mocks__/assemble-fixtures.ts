import type { TSurveyImportDraftElement } from "../../core/draft";
import { loadQsfFixture } from "../__fixtures__/load-fixture";
import { loadRecordedPlan, recordedGenerate } from "../__fixtures__/recorded-plans";
import { planQsfImport } from "../ai-plan";
import { assembleQsfDraft } from "../assemble";
import type { TQsfCheckedPlan } from "../plan-checks";
import type { TQsfSurvey } from "../qsf-model";
import { readQsf } from "../read-qsf";
import { sanitizeQsfTexts } from "../sanitize-text";

export const WORKSPACE_ID = "clxx1234567890123456789012";

export const assembleFixture = async (
  fixture: string,
  options: {
    allowExternalUrls?: boolean;
    excludedRefs?: Set<string>;
    editSurvey?: (survey: TQsfSurvey) => void;
    editPlan?: (plan: TQsfCheckedPlan) => void;
  } = {}
) => {
  const survey = readQsf(loadQsfFixture(fixture));
  options.editSurvey?.(survey);
  const texts = await sanitizeQsfTexts(survey, new AbortController().signal);
  const { plan } = await planQsfImport({
    survey,
    texts,
    generate: recordedGenerate(loadRecordedPlan(fixture)),
    signal: new AbortController().signal,
    deadline: performance.now() + 120_000,
  });
  options.editPlan?.(plan);
  const assembly = await assembleQsfDraft({
    survey,
    texts,
    plan,
    workspaceId: WORKSPACE_ID,
    // The pipeline names the draft in the user's language; English here.
    name: `${survey.name} (imported)`,
    allowExternalUrls: options.allowExternalUrls ?? true,
    excludedRefs: options.excludedRefs,
  });
  return { survey, ...assembly };
};

export const elements = (document: { blocks: { elements: TSurveyImportDraftElement[] }[] }) =>
  document.blocks.flatMap((block) => block.elements);

/** An element by its export tag, which its question code is, lowercased (ADR 0106): ids are random. */
export const element = (document: { blocks: { elements: TSurveyImportDraftElement[] }[] }, tag: string) => {
  const found = elements(document).find((candidate) => candidate.code === tag.toLowerCase());
  if (!found) throw new Error(`No element coded ${tag}`);
  return found;
};
