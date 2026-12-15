import { describe, expect, test } from "vitest";
import { ZUploadPrivateFileRequest } from "@formbricks/types/storage";
import { type TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum, type TSurveyFileUploadElement } from "@formbricks/types/surveys/elements";
import { getUploadElementMaxFileSize } from "./survey-upload-elements";
import {
  collectResponseFileUrls,
  getSurveyUploadElementIds,
  parseStorageFileUrl,
  validateClientFileUploads,
  validateSurveyAllowsUpload,
} from "./utils";

const element: TSurveyFileUploadElement = {
  id: "photo",
  code: "photo",
  type: TSurveyElementTypeEnum.FileUpload,
  headline: { default: "Photo" },
  required: false,
  allowMultipleFiles: true,
  optimizePhotos: true,
  allowedFileExtensions: ["heic" as const],
  maxSizeInMB: 2,
};
const blocks: TSurveyBlock[] = [{ id: "block", name: "Photos", elements: [element] }];
const workspaceId = "clxworkspace123";
const surveyId = "clxsurvey123";
const url = `/storage/${workspaceId}/private/surveys/${surveyId}/elements/photo/optimized-v1/photo--fid--abc.jpg`;
const accepts = (fileUrl: string, config = blocks) =>
  validateClientFileUploads({ data: { photo: [fileUrl] }, workspaceId, surveyId, blocks: config });

describe("optimized photo storage policy", () => {
  test("signs canonical output only for an enabled photo source policy", () => {
    expect(
      validateSurveyAllowsUpload({ fileName: "photo.jpg", elementId: "photo", optimizedPhoto: true, blocks })
    ).toEqual({ ok: true });
    for (const changed of [
      { ...element, optimizePhotos: false },
      { ...element, allowedFileExtensions: ["pdf" as const] },
    ]) {
      expect(
        validateSurveyAllowsUpload({
          fileName: "photo.jpg",
          elementId: "photo",
          optimizedPhoto: true,
          blocks: [{ ...blocks[0], elements: [changed] }],
        }).ok
      ).toBe(false);
    }
    expect(validateSurveyAllowsUpload({ fileName: "photo.jpg", elementId: "photo", blocks }).ok).toBe(false);
    expect(getUploadElementMaxFileSize(element)).toBe(2 * 1024 * 1024);
  });
  test("permits a HEIC selection to request JPEG without relaxing ordinary uploads", () => {
    const body = {
      workspaceId: "a12345678901234567890123b",
      surveyId: "b12345678901234567890123c",
      elementId: "photo",
      fileName: "photo.jpg",
      fileType: "image/jpeg",
      allowedFileExtensions: ["heic"],
    };
    expect(ZUploadPrivateFileRequest.safeParse({ ...body, optimizedPhoto: true }).success).toBe(true);
    expect(ZUploadPrivateFileRequest.safeParse(body).success).toBe(false);
  });
  test("accepts historical optimized answers after disabling optimization and changing filters", () => {
    expect(accepts(url)).toBe(true);
    expect(
      accepts(url, [
        { ...blocks[0], elements: [{ ...element, optimizePhotos: false, allowedFileExtensions: ["pdf"] }] },
      ])
    ).toBe(true);
    expect(accepts(url.replace("/optimized-v1", ""))).toBe(false);
    expect(accepts(url.replace(".jpg", ".pdf"))).toBe(false);
  });
  test("keeps scope exact and refuses unknown directories, tenants and encoded separators", () => {
    for (const invalid of [
      url.replace(workspaceId, "foreign"),
      url.replace(surveyId, "foreign"),
      url.replace("/photo/", "/foreign/"),
      url.replace("optimized-v1", "optimized-v2"),
      url.replace("optimized-v1", "a/optimized-v1"),
      url.replace("photo--fid", "..%2Fphoto--fid"),
      url.replace("photo--fid", "..%5Cphoto--fid"),
    ])
      expect(accepts(invalid)).toBe(false);
  });
  test("keeps download keys and response cleanup bound to the survey", () => {
    expect(parseStorageFileUrl(url)?.fileName).toBe(
      `surveys/${surveyId}/elements/photo/optimized-v1/photo--fid--abc.jpg`
    );
    expect(
      collectResponseFileUrls({ photo: [url] }, getSurveyUploadElementIds({ blocks }), surveyId)
    ).toEqual([url]);
    expect(
      collectResponseFileUrls({ other: [url] }, getSurveyUploadElementIds({ blocks }), surveyId)
    ).toEqual([]);
  });
});
