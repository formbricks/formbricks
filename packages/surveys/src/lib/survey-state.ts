import { mergeResponseChoiceIds } from "@formbricks/types/response-choice-ids";
import { TResponseUpdate } from "@formbricks/types/responses";

/** What a survey's state starts with besides its survey: each one optional, `null` when not given. */
export type TSurveyStateOptions = {
  singleUseId?: string | null;
  responseId?: string | null;
  userId?: string | null;
  contactId?: string | null;
  pinAuthToken?: string | null;
  inviteToken?: string | null;
  distributionId?: string | null;
  requestContinueKey?: boolean;
  continueSecret?: string;
};

/** Who a link was opened for. All `null` on a multi-use link, which nothing tells apart. */
export type TRespondent = Readonly<{
  singleUseId: string | null;
  contactId: string | null;
  userId: string | null;
}>;

/**
 * Offline data is stored per survey and browser, so it can come from a different link of the same survey.
 * Only the respondent it was saved for may continue it. An entry without a snapshot
 * counts as saved from a multi-use link.
 */
export const isSameRespondent = (saved: TRespondent | undefined, current: TRespondent): boolean =>
  (saved?.singleUseId ?? "") === (current.singleUseId ?? "") &&
  (saved?.contactId ?? "") === (current.contactId ?? "") &&
  (saved?.userId ?? "") === (current.userId ?? "");

export class SurveyState {
  responseId: string | null = null;
  displayId: string | null = null;
  userId: string | null = null;
  contactId: string | null = null;
  surveyId: string;
  restoredFromProgress = false;
  /**
   * The response id was created by replaying a page nothing tied to this display (ENG-6864): it may
   * hold another offline run's answers, so it is never released to the ending.
   */
  responseOwnerUnproven = false;
  shouldCreateResponseFromState = false;
  responseAcc: TResponseUpdate = { finished: false, data: {}, ttc: {}, variables: {} };
  singleUseId: string | null;
  pinAuthToken: string | null;
  /** The survey invite whose link the survey runs on (ADR 0094); sent with every save. */
  inviteToken: string | null;
  /** The distribution whose link the survey runs on (ADR 0113); sent with every save. */
  distributionId: string | null;
  /** The create asks for a key that lets this browser continue the response later (ADR 0124). */
  requestContinueKey: boolean;
  /** In a mobile app: the secret of that key, which SDK Core already has (ADR 0123). */
  continueSecret?: string;

  constructor(surveyId: string, options: TSurveyStateOptions = {}) {
    this.surveyId = surveyId;
    this.userId = options.userId ?? null;
    this.singleUseId = options.singleUseId ?? null;
    this.responseId = options.responseId ?? null;
    this.contactId = options.contactId ?? null;
    this.pinAuthToken = options.pinAuthToken ?? null;
    this.inviteToken = options.inviteToken ?? null;
    this.distributionId = options.distributionId ?? null;
    this.requestContinueKey = options.requestContinueKey ?? false;
    this.continueSecret = options.continueSecret;
  }

  /**
   * Set the current survey ID
   * @param id - The survey ID
   */
  setSurveyId(id: string) {
    this.surveyId = id;
    this.clear(); // Reset the state when setting a new surveyId
  }
  /**
   * Get a copy of the current state
   */
  copy() {
    const copyInstance = new SurveyState(this.surveyId, {
      singleUseId: this.singleUseId,
      responseId: this.responseId,
      userId: this.userId,
      contactId: this.contactId,
      pinAuthToken: this.pinAuthToken,
      inviteToken: this.inviteToken,
      distributionId: this.distributionId,
      requestContinueKey: this.requestContinueKey,
      continueSecret: this.continueSecret,
    });
    copyInstance.restoredFromProgress = this.restoredFromProgress;
    copyInstance.responseOwnerUnproven = this.responseOwnerUnproven;
    copyInstance.responseAcc = this.responseAcc;
    return copyInstance;
  }

  /**
   * Update the response ID after a successful response creation
   * @param id - The response ID
   */
  updateResponseId(id: string) {
    this.responseId = id;
  }

  /**
   * Update the display ID after a successful display creation
   * @param id - The display ID
   */
  updateDisplayId(id: string | null) {
    this.displayId = id;
  }

  /**
   * Update the user ID
   * @param id - The user ID
   */
  updateUserId(id: string) {
    this.userId = id;
  }

  /**
   * Update the contact ID
   * @param id - The contact ID
   */
  updateContactId(id: string) {
    this.contactId = id;
  }

  enableBootstrapResponseCreate() {
    this.shouldCreateResponseFromState = true;
  }

  disableBootstrapResponseCreate() {
    this.shouldCreateResponseFromState = false;
  }

  /**
   * Accumulate the responses
   * @param responseUpdate - The new response data to add
   */
  accumulateResponse(responseUpdate: TResponseUpdate) {
    const data = { ...this.responseAcc.data, ...responseUpdate.data };
    this.responseAcc = {
      finished: responseUpdate.finished,
      ttc: { ...this.responseAcc.ttc, ...responseUpdate.ttc },
      data,
      choiceIds:
        this.responseAcc.choiceIds === undefined && responseUpdate.choiceIds === undefined
          ? undefined
          : mergeResponseChoiceIds(
              this.responseAcc.choiceIds,
              responseUpdate.data,
              responseUpdate.choiceIds,
              data
            ),
      variables: responseUpdate.variables ?? this.responseAcc.variables,
      displayId: responseUpdate.displayId ?? this.responseAcc.displayId,
      language: responseUpdate.language ?? this.responseAcc.language,
      meta: responseUpdate.meta ?? this.responseAcc.meta,
      hiddenFields: responseUpdate.hiddenFields ?? this.responseAcc.hiddenFields,
      endingId: responseUpdate.endingId,
      // One way (ENG-6933): once a rule marked the response, a create built from this keeps the flag.
      markLowQuality: responseUpdate.markLowQuality ?? this.responseAcc.markLowQuality,
      // The whole current record rides on every update (ENG-6936), so the latest one is the record.
      notShown: responseUpdate.notShown ?? this.responseAcc.notShown,
    };
  }

  /**
   * Check if the current accumulated response is finished
   */
  isResponseFinished() {
    return this.responseAcc.finished;
  }

  /**
   * Clear the current state
   */
  clear() {
    this.responseId = null;
    this.restoredFromProgress = false;
    this.responseOwnerUnproven = false;
    this.shouldCreateResponseFromState = false;
    this.responseAcc = { finished: false, data: {}, ttc: {}, variables: {} };
  }
}
