import { fileUploadQuestion, openTextQuestion, responseData, workspaceId } from "./__mocks__/utils.mock";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Response, Survey } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { okVoid } from "@formbricks/types/error-handlers";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { findWorkspaceByIdOrLegacyEnvId } from "@/lib/utils/resolve-client-id";
import { deleteFile } from "@/modules/storage/service";
import { findAndDeleteUploadedFilesInResponse } from "../utils";

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
  },
}));

vi.mock("@/lib/utils/resolve-client-id", () => ({
  findWorkspaceByIdOrLegacyEnvId: vi.fn(),
}));

vi.mock("@/modules/storage/service", () => ({
  deleteFile: vi.fn(),
}));

// The delete helper takes a survey shape ({ blocks, questions }); most cases here only use questions.
const questionsSurvey = (questions: Survey["questions"]) => ({ questions, blocks: [] });
const surveyId = "kbr8tnr2q2vgztyrfnqlgfjt";

describe("findAndDeleteUploadedFilesInResponse", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: every storage id resolves back to the survey's own workspace, so deletion is authorized.
    vi.mocked(findWorkspaceByIdOrLegacyEnvId).mockResolvedValue({
      id: workspaceId,
      organizationId: "org-1",
    });
    vi.mocked(deleteFile).mockResolvedValue({ ok: true, data: undefined });
  });

  test("delete files for file upload questions and return okVoid", async () => {
    const result = await findAndDeleteUploadedFilesInResponse(
      responseData,
      questionsSurvey([fileUploadQuestion]),
      surveyId,
      workspaceId
    );

    expect(deleteFile).toHaveBeenCalledTimes(2);
    expect(deleteFile).toHaveBeenCalledWith(workspaceId, "private", "file1.png", workspaceId);
    expect(deleteFile).toHaveBeenCalledWith(workspaceId, "private", "file2.pdf", workspaceId);
    expect(result).toEqual(okVoid());
  });

  // File uploads can live in blocks instead of questions; this path used to key off questions only, so
  // it silently deleted nothing for block-based surveys and leaked their uploads.
  test("delete files for block-based file-upload elements", async () => {
    const elementId = "block-file-upload-element";
    const blockSurvey: Pick<Survey, "questions" | "blocks"> = {
      questions: [],
      blocks: [
        {
          id: "block-1",
          name: "Block 1",
          elements: [
            {
              id: elementId,
              type: TSurveyElementTypeEnum.FileUpload,
              headline: { default: "Upload a file" },
              required: false,
              allowMultipleFiles: false,
            },
          ],
        },
      ],
    };
    const blockResponseData = {
      [elementId]: [`https://example.com/storage/${workspaceId}/private/block-file.png`],
    };

    const result = await findAndDeleteUploadedFilesInResponse(
      blockResponseData,
      blockSurvey,
      surveyId,
      workspaceId
    );

    expect(deleteFile).toHaveBeenCalledTimes(1);
    expect(deleteFile).toHaveBeenCalledWith(workspaceId, "private", "block-file.png", workspaceId);
    expect(result).toEqual(okVoid());
  });

  // Before ENG-2547 this path cast a matching answer straight to string[], so a non-array value became
  // a delete target: a bare string holding a valid same-workspace URL was deleted off malformed data.
  test("not call deleteFile for a non-array answer under a file-upload key", async () => {
    // A plain string is a valid TResponseData value, so this needs no cast — which is exactly why the
    // old `as string[]` cast was unsafe.
    const malformedData: Response["data"] = {
      [fileUploadQuestion.id]: `https://example.com/storage/${workspaceId}/private/file1.png`,
    };

    const result = await findAndDeleteUploadedFilesInResponse(
      malformedData,
      questionsSurvey([fileUploadQuestion]),
      surveyId,
      workspaceId
    );

    expect(deleteFile).not.toHaveBeenCalled();
    expect(result).toEqual(okVoid());
  });

  // The survey's only upload element was deleted, so no current element id matches the answer it left.
  // Its key is filed under this survey, which is what makes the file this response's to delete.
  test("delete an upload left by a removed element of the response's own survey", async () => {
    const fileName = `surveys/${surveyId}/elements/removed-upload/a.png`;
    const removedElementData: Response["data"] = {
      "removed-upload": [`https://example.com/storage/${workspaceId}/private/${fileName}`],
    };

    const result = await findAndDeleteUploadedFilesInResponse(
      removedElementData,
      questionsSurvey([openTextQuestion]),
      surveyId,
      workspaceId
    );

    expect(deleteFile).toHaveBeenCalledTimes(1);
    expect(deleteFile).toHaveBeenCalledWith(workspaceId, "private", fileName, workspaceId);
    expect(result).toEqual(okVoid());
  });

  test("not call deleteFile if no file upload questions match response data", async () => {
    const result = await findAndDeleteUploadedFilesInResponse(
      responseData,
      questionsSurvey([openTextQuestion]),
      surveyId,
      workspaceId
    );

    expect(deleteFile).not.toHaveBeenCalled();
    expect(result).toEqual(okVoid());
  });

  // A planted URL pointing into another tenant's storage prefix must not be deleted, even though the
  // survey now lists a file-upload question whose id matches the planted response key (the TOCTOU).
  test("refuse to delete a file whose storage id belongs to a different workspace", async () => {
    const foreignWorkspaceId = "foreign-workspace-id";
    vi.mocked(findWorkspaceByIdOrLegacyEnvId).mockResolvedValue({
      id: foreignWorkspaceId,
      organizationId: "org-2",
    });

    const plantedData = {
      [fileUploadQuestion.id]: [`https://example.com/storage/${foreignWorkspaceId}/public/victim.png`],
    };

    const result = await findAndDeleteUploadedFilesInResponse(
      plantedData,
      questionsSurvey([fileUploadQuestion]),
      surveyId,
      workspaceId
    );

    expect(deleteFile).not.toHaveBeenCalled();
    expect(result).toEqual(okVoid());
  });

  test("handle invalid file URLs and log errors", async () => {
    const invalidFileUrl = "https://example.com/invalid-url";
    const invalidResponseData = {
      [fileUploadQuestion.id]: [invalidFileUrl],
    };

    const loggerSpy = vi.spyOn(logger, "error");

    const result = await findAndDeleteUploadedFilesInResponse(
      invalidResponseData,
      questionsSurvey([fileUploadQuestion]),
      surveyId,
      workspaceId
    );

    expect(deleteFile).not.toHaveBeenCalled();
    expect(loggerSpy).toHaveBeenCalled();
    expect(result).toEqual(okVoid());

    loggerSpy.mockRestore();
  });

  test("process multiple file URLs", async () => {
    const result = await findAndDeleteUploadedFilesInResponse(
      responseData,
      questionsSurvey([fileUploadQuestion]),
      surveyId,
      workspaceId
    );

    expect(deleteFile).toHaveBeenCalledTimes(2);
    expect(deleteFile).toHaveBeenCalledWith(workspaceId, "private", "file1.png", workspaceId);
    expect(deleteFile).toHaveBeenCalledWith(workspaceId, "private", "file2.pdf", workspaceId);
    expect(result).toEqual(okVoid());
  });
});
