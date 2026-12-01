import { TSegment } from "@formbricks/types/segment";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurvey, ZSurveyEndScreenCard, ZSurveyRedirectUrlCard } from "@formbricks/types/surveys/types";
import { TSurveyDraft } from "@/modules/survey/editor/types/survey";

/** The editor-only `isDraft` flag on elements is not part of the survey; it must not reach the server. */
export const removeDraftFlagsFromBlocks = (blocks: TSurveyBlock[]): TSurveyBlock[] =>
  blocks.map((block) => ({
    ...block,
    elements: block.elements.map((element) => {
      const { isDraft: _isDraft, ...rest } = element;
      return rest;
    }),
  }));

/** Parses each ending with the schema of its own type, dropping anything the schema does not know. */
export const parseSurveyEndings = (endings: TSurvey["endings"]): TSurvey["endings"] =>
  endings.map((ending) =>
    ending.type === "redirectToUrl"
      ? ZSurveyRedirectUrlCard.parse(ending)
      : ZSurveyEndScreenCard.parse(ending)
  );

/**
 * The editor's save payload strips block draft flags and parses endings.
 * Surveys without blocks still store their content in legacy questions.
 */
export const buildSurveySavePayload = (survey: TSurvey): TSurvey => ({
  ...survey,
  blocks: survey.blocks ? removeDraftFlagsFromBlocks(survey.blocks) : survey.blocks,
  questions: survey.blocks?.length ? [] : survey.questions,
  endings: parseSurveyEndings(survey.endings),
});

/**
 * What saving a survey as a draft writes ("Save as draft", or "Save without scheduling" once a publish
 * date is set). A draft is never scheduled: the publish date is cleared, and the close date with it
 * when the two were set together, so the survey does not go live on its own later.
 */
export const buildDraftSurveyToPersist = (draftSurvey: TSurvey, segment: TSegment | null): TSurveyDraft => ({
  ...draftSurvey,
  closeOn: draftSurvey.publishOn ? null : draftSurvey.closeOn,
  publishOn: null,
  segment,
  status: "draft",
});
