import type { TSurveyContinuedResponse } from "@formbricks/types/formbricks-surveys";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type { TResponseData, TResponseTtc, TResponseVariables } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { getNotShownElementIds } from "@formbricks/types/surveys/not-shown-record";
import type { TPreselections } from "@formbricks/types/surveys/preselect-answer";
import { getFittingAnswers } from "@/lib/answer-fit";
import { advanceFromBlock, enterBlock, getPageVisibility } from "@/lib/block-flow";
import {
  type TNotShownStep,
  appendNotShownStep,
  buildNotShownRecord,
  mergeSubmittedAnswers,
} from "@/lib/not-shown-record";
import { isPrefilled } from "@/lib/prefill";
import {
  type TPreselectionState,
  addPreselections,
  createPreselectionState,
  openPage,
  recordSubmit,
} from "@/lib/preselection-state";
import { getEntryBlockId } from "@/lib/survey-navigation";

/**
 * Continuing an unfinished response: a survey invite's (ADR 0090), or one of Finish later (ADR 0121). A
 * response stores answers, not the block the respondent stopped on, the path to it or the Back history. So
 * before the first block is drawn the survey replays itself from the start over the earlier answers, with the
 * function the Next button uses (`advanceFromBlock`), and opens on the first block on that path that was never
 * submitted. Nothing is drawn while it runs and nothing is saved: the result is the state the survey opens
 * with, as if the respondent had answered up to there on this page.
 *
 * The replay runs on the survey as it is now. The answer to a removed question is ignored, and an answer
 * that no longer fits its question (`answer-fit.ts`) counts as not given.
 */

/** False for a response Restart emptied: there is nothing to replay, so the survey opens as new. */
export const hasEarlierAnswers = ({ data, ttc }: Pick<TSurveyContinuedResponse, "data" | "ttc">): boolean =>
  Object.keys(data).length > 0 || Object.keys(ttc).length > 0;

export interface TContinueResponseInput {
  survey: TJsWorkspaceStateSurvey;
  continued: Pick<TSurveyContinuedResponse, "data" | "ttc">;
  /**
   * The answers a new click in an email embed brings (ADR 0124), which replace the earlier ones. The link page
   * checked them against the survey, as it does for a first click.
   */
  linkAnswers?: TResponseData;
  /** What the survey loaded with: the hidden fields, and an invite's Embedded Data, after the ingest contract. */
  responseData: TResponseData;
  /** The computed fields after the rules before the first question (`startSurvey`). */
  variables: TResponseVariables;
  /** The language the response was started in, as the renderer names it (`getContinuedLanguage`). */
  selectedLanguage: string;
  reservedFieldValues: Record<string, string | number>;
  /** The block a rule before the first question jumped to (`startSurvey`), if any. */
  startBlockId: string | undefined;
  /** What the rules before the first question pre-selected (`startSurvey`). */
  preselections: TPreselections;
}

export interface TContinueResponseResult {
  /** The block the survey opens on. */
  blockId: string;
  /** The blocks submitted on the way, which Back walks. */
  history: string[];
  /** The answers the survey holds: the loaded values, then the earlier answers that still fit. */
  responseData: TResponseData;
  /** The time per question, so a revisited question adds to its time. */
  ttc: TResponseTtc;
  variables: TResponseVariables;
  /** The values before each submit, one per entry of `history`, which Back returns to. */
  variableStack: { questionId: string; variables: TResponseVariables }[];
  /** Every question a rule made required on the way. */
  requiredQuestionIds: string[];
  /** Per block, by its first question, the questions its rules made required (Back reverts them). */
  requiredQuestionIdsBy: Record<string, string[]>;
  notShownSteps: TNotShownStep[];
  entryNotShownStep: TNotShownStep | null;
  /** See `getEntryBlockId`. */
  entryBlockId: string | undefined;
  preselectionState: TPreselectionState;
  /** A rule on the way marked the response Low quality. */
  markLowQuality: boolean;
  /** The link's answers on the pages passed on the way. No page submits them again, so the survey saves them. */
  submittedLinkAnswers: TResponseData;
  /** The link's other answers: the page they are on takes them when it opens, as on a first click. */
  openLinkAnswers: TResponseData;
}

type TSurveyBlock = TJsWorkspaceStateSurvey["blocks"][number];

const pick = <TValue>(record: Record<string, TValue>, keys: readonly string[]): Record<string, TValue> =>
  Object.fromEntries(keys.filter((key) => Object.hasOwn(record, key)).map((key) => [key, record[key]]));

/**
 * Whether the respondent submitted this page: every question it shows has an answer, or has a recorded
 * time and isn't required (an optional question they skipped). A question added since, or one whose
 * answer no longer fits and that must be answered, keeps the page open.
 */
const wasSubmitted = (
  block: TSurveyBlock,
  visibleElementIds: readonly string[],
  answers: TResponseData,
  ttc: TResponseTtc,
  required: ReadonlySet<string>
): boolean =>
  block.elements
    .filter((element) => visibleElementIds.includes(element.id))
    .every(
      (element) =>
        answers[element.id] !== undefined ||
        (ttc[element.id] !== undefined && !element.required && !required.has(element.id))
    );

/** The earlier answers with the link's on top. A form is replaced field by field: a link can fill some only. */
const replaceAnswers = (
  elements: TSurveyBlock["elements"],
  earlier: TResponseData,
  linkAnswers: TResponseData
): TResponseData => {
  const answers = { ...earlier };
  for (const { id, type } of elements) {
    const linkAnswer = linkAnswers[id];
    if (linkAnswer === undefined) continue;
    answers[id] =
      type === TSurveyElementTypeEnum.FormFields
        ? {
            ...(earlier[id] as Record<string, string> | undefined),
            ...(linkAnswer as Record<string, string>),
          }
        : linkAnswer;
  }
  return answers;
};

/** What the replay has built so far: what the survey holds after the blocks it passed. */
type TReplayState = Omit<
  TContinueResponseResult,
  | "blockId"
  | "responseData"
  | "ttc"
  | "requiredQuestionIds"
  | "entryBlockId"
  | "submittedLinkAnswers"
  | "openLinkAnswers"
> & {
  data: TResponseData;
  required: Set<string>;
  /** The answers the not-shown record keeps from the respondent, after the last submit. */
  droppedElementIds: string[];
};

/**
 * The submit of `block` with its earlier answers, as the Next button would make it; `null` where the
 * replay stops: a page that was never submitted, or the last block on the path (its submit would
 * complete the response, which only the respondent does).
 */
const replaySubmit = (
  input: TContinueResponseInput,
  state: TReplayState,
  block: TSurveyBlock,
  pageAnswers: TResponseData,
  ttc: TResponseTtc
): ReturnType<typeof advanceFromBlock> | null => {
  const { survey, selectedLanguage, reservedFieldValues, startBlockId } = input;
  const page = getPageVisibility({
    survey,
    blockId: block.id,
    responseData: { ...state.data, ...pageAnswers },
    variables: state.variables,
    selectedLanguage,
    reservedFieldValues,
  });
  if (!wasSubmitted(block, page.visibleElementIds, pageAnswers, ttc, state.required)) return null;
  // A form the link filled with something a field refuses stays open, as on a first click.
  const isLinkAnswerOpen = block.elements.some(
    (element) =>
      input.linkAnswers?.[element.id] !== undefined && !isPrefilled(element, pageAnswers[element.id])
  );
  if (isLinkAnswerOpen) return null;

  const next = advanceFromBlock({
    survey,
    blockId: block.id,
    responseData: state.data,
    submittedData: pageAnswers,
    variables: state.variables,
    selectedLanguage,
    reservedFieldValues,
    startBlockId,
  });
  return next.finished ? null : next;
};

/** Keeps what a replayed submit decided, as the survey keeps what a submit decides (`survey.tsx`). */
const recordReplayedSubmit = (
  input: TContinueResponseInput,
  state: TReplayState,
  block: TSurveyBlock,
  pageAnswers: TResponseData,
  next: ReturnType<typeof advanceFromBlock>
): void => {
  const { survey, selectedLanguage } = input;
  const elementIds = block.elements.map((element) => element.id);

  if (next.requiredQuestionIds.length > 0) {
    if (elementIds[0]) state.requiredQuestionIdsBy[elementIds[0]] = next.requiredQuestionIds;
    for (const elementId of next.requiredQuestionIds) state.required.add(elementId);
  }
  state.notShownSteps = appendNotShownStep(state.notShownSteps, state.history.length, {
    blockId: block.id,
    hiddenElementIds: next.hiddenElementIds,
    skippedBlockIds: next.skippedBlockIds,
    optionsNotShown: next.optionsNotShown,
  });
  const notShown = buildNotShownRecord(
    survey,
    state.entryNotShownStep ? [state.entryNotShownStep, ...state.notShownSteps] : state.notShownSteps
  );
  state.droppedElementIds = [...next.hiddenElementIds, ...getNotShownElementIds(notShown, survey.blocks)];
  // The page opened with its pre-selections, and what it submitted is what the response stores.
  const opened = openPage(
    state.preselectionState,
    block,
    { ...state.data, ...pageAnswers },
    selectedLanguage
  );
  state.preselectionState = recordSubmit(opened.state, elementIds, next.preselections);
  state.data = mergeSubmittedAnswers(state.data, next.submittedData, state.droppedElementIds);
  state.variableStack.push({ questionId: Object.keys(pageAnswers)[0], variables: state.variables });
  state.variables = next.variables;
  state.markLowQuality ||= next.markLowQuality;
  state.history.push(block.id);
};

/**
 * Where an unfinished response continues and what the survey holds there; `null` when the survey has no
 * block to open (every block is hidden now), and the caller starts it as a fresh one would, without the
 * welcome card.
 */
export const continueResponse = (input: TContinueResponseInput): TContinueResponseResult | null => {
  const { survey, selectedLanguage, reservedFieldValues, startBlockId } = input;
  const elements = survey.blocks.flatMap((block) => block.elements);
  const linkAnswers = input.linkAnswers ?? {};
  const answers = replaceAnswers(
    elements,
    getFittingAnswers(elements, input.continued.data, selectedLanguage),
    linkAnswers
  );
  const ttc = pick(
    input.continued.ttc,
    elements.map((element) => element.id)
  );

  // The welcome card is never shown again: the survey enters on the first block, as one without it does.
  const openedBlockId = startBlockId ?? survey.blocks[0]?.id;
  if (!openedBlockId) return null;
  const entry = enterBlock({
    survey,
    blockId: openedBlockId,
    responseData: input.responseData,
    variables: input.variables,
    selectedLanguage,
    reservedFieldValues,
  });
  if (entry.finished || !entry.nextBlockId) return null;

  const state: TReplayState = {
    data: input.responseData,
    variables: entry.variables,
    markLowQuality: entry.markLowQuality,
    preselectionState: addPreselections(createPreselectionState(input.preselections), entry.preselections),
    required: new Set(entry.requiredQuestionIds),
    requiredQuestionIdsBy: {},
    notShownSteps: [],
    entryNotShownStep:
      entry.skippedBlockIds.length > 0
        ? { blockId: "", hiddenElementIds: [], skippedBlockIds: entry.skippedBlockIds }
        : null,
    droppedElementIds: [],
    history: [],
    variableStack: [],
  };

  let blockId = entry.nextBlockId;
  for (;;) {
    const block = survey.blocks.find((candidate) => candidate.id === blockId);
    // A path that comes back to a block it passed opens there rather than going round again.
    if (!block || state.history.includes(block.id)) break;
    const pageAnswers = pick(
      answers,
      block.elements.map((element) => element.id)
    );
    const next = replaySubmit(input, state, block, pageAnswers, ttc);
    if (!next) break;
    recordReplayedSubmit(input, state, block, pageAnswers, next);
    blockId = next.nextCardId;
  }

  // The answers past the stop are shown when the respondent reaches their questions, as after Back.
  const dropped = new Set(state.droppedElementIds);
  const laterAnswers = Object.fromEntries(
    Object.entries(answers).filter(([elementId]) => !dropped.has(elementId))
  );
  const { data, required, droppedElementIds: _dropped, ...kept } = state;

  const passedElementIds = new Set(
    survey.blocks
      .filter((block) => state.history.includes(block.id))
      .flatMap((block) => block.elements.map((element) => element.id))
  );
  const linkElementIds = elements.map(({ id }) => id).filter((id) => linkAnswers[id] !== undefined);
  // From `data`: a passed page submits its answers as the rules rewrite them, and none it hides.
  const submittedLinkAnswers = pick(
    data,
    linkElementIds.filter((id) => passedElementIds.has(id))
  );

  return {
    ...kept,
    blockId,
    responseData: { ...laterAnswers, ...data },
    // No time for a question only the link answered, as when a first click skips it.
    ttc: { ...Object.fromEntries(Object.keys(submittedLinkAnswers).map((id) => [id, 0])), ...ttc },
    submittedLinkAnswers,
    openLinkAnswers: pick(
      answers,
      linkElementIds.filter((id) => !passedElementIds.has(id))
    ),
    requiredQuestionIds: [...required],
    entryBlockId: getEntryBlockId({
      openedBlockId,
      startBlockId,
      nextCardId: entry.nextCardId,
      skippedBlockIds: entry.skippedBlockIds,
    }),
  };
};
