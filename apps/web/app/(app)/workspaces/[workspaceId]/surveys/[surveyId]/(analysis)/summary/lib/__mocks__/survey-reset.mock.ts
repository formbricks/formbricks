import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import {
  TSurveyElementTypeEnum,
  TSurveyFileUploadElement,
  TSurveySignatureElement,
} from "@formbricks/types/surveys/elements";

export const surveyId = "clq5n7p1q0000m7z0h5p6g3r2";
export const otherSurveyId = "clq5n7p1q0000m7z0h5p6g3r9";
export const workspaceId = "u8qa6u0tlxb6160pi2jb8s4p";
export const organizationId = "clorgreset000000000000000";

export const fileUploadElement: TSurveyFileUploadElement = {
  id: "y3ydd3td2iq09wa599cxo1me",
  type: TSurveyElementTypeEnum.FileUpload,
  headline: { default: "Upload your file" },
  required: false,
  allowMultipleFiles: true,
};

export const signatureElement: TSurveySignatureElement = {
  id: "k2sig3td2iq09wa599cxo1me",
  type: TSurveyElementTypeEnum.Signature,
  headline: { default: "Sign here" },
  required: false,
  allowTypedSignature: true,
};

/** The survey row the reset reads with `FOR KEY SHARE`: its scope and the elements that can hold files. */
export type TResetSurveyRow = {
  workspaceId: string;
  organizationId: string;
  blocks: TSurveyBlock[];
  questions: [];
};

export const resetSurveyRow = (elements: TSurveyBlock["elements"]): TResetSurveyRow => ({
  workspaceId,
  organizationId,
  blocks: [{ id: "wq0m4wvvvhmzrxmnzmr6mkuz", name: "Upload block", elements }],
  questions: [],
});

export const storageUrl = (fileName: string) =>
  `https://example.com/storage/${workspaceId}/private/${fileName}`;

/** A key filed under a survey's own folder, as uploads have been since #8044. */
export const scopedUrl = (elementId: string, fileName: string, survey = surveyId) =>
  storageUrl(`surveys/${survey}/elements/${elementId}/${fileName}`);

/**
 * One picked row as a reset batch returns it. `createdAt` is the keyset text form, and `deleted` is false
 * for a row a concurrent delete took first; a test that doesn't care leaves them out and `makeResetTx`
 * fills them in (deleted).
 */
export type TDeletedRow = { id: string; data: unknown; createdAt?: string; deleted?: boolean };

export const deletedRows = (count: number, prefix = "response"): TDeletedRow[] =>
  Array.from({ length: count }, (_, index) => ({ id: `${prefix}-${index}`, data: {} }));
