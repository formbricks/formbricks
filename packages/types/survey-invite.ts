import { z } from "zod";

/**
 * The token of the survey invite whose link the survey runs on (ADR 0071), as the public calls of an invite
 * link carry it: the open call, the client response calls beside the PIN pass, and the upload call. The
 * server ties the response to the invite and takes its contact and Embedded Data from it. A token is 22
 * letters and digits (ADR 0068), checked before any read; this only bounds the input. Never on the
 * management inputs: the API can't name an invite.
 */
export const SURVEY_INVITE_TOKEN_INPUT_MAX_LENGTH = 64;

export const ZSurveyInviteToken = z.string().max(SURVEY_INVITE_TOKEN_INPUT_MAX_LENGTH);
