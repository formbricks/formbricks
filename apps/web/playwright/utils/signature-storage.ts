import { type APIRequestContext, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Puts a signature PNG into real object storage the way the survey bundle does (`packages/surveys`
 * `api-client.ts` `uploadFile`): ask the client storage route for a presigned POST, then post the file to
 * storage. Returns the relative private URL a Signature answer stores, so a spec that needs a signed
 * response only as a precondition can seed it with `seedResponse` instead of drawing in a browser.
 *
 * The file is a small public PNG, not the pad's 900x300 export: a spec that checks the exported image
 * itself has to get it from a respondent who signs.
 */

const SEEDED_SIGNATURE_PNG = path.resolve(__dirname, "../../public/favicon/favicon-32x32.png");

/** The name the runtime gives its export (`SIGNATURE_PNG_FILE_NAME`); the route refuses any other. */
const SIGNATURE_FILE_NAME = "signature.png";

export const seedSignaturePng = async (
  request: APIRequestContext,
  target: { workspaceId: string; surveyId: string; elementId: string }
): Promise<string> => {
  const signed = await request.post(`/api/v1/client/${target.workspaceId}/storage`, {
    data: {
      fileName: SIGNATURE_FILE_NAME,
      fileType: "image/png",
      surveyId: target.surveyId,
      elementId: target.elementId,
    },
  });
  expect(signed.status(), await signed.text()).toBe(200);
  const { data } = (await signed.json()) as {
    data: { signedUrl: string; fileUrl: string; presignedFields: Record<string, string> };
  };

  // S3 reads the policy fields first and the file last, as the bundle's FormData sends them.
  const upload = await request.post(data.signedUrl, {
    multipart: {
      ...data.presignedFields,
      file: {
        name: SIGNATURE_FILE_NAME,
        mimeType: "image/png",
        buffer: await readFile(SEEDED_SIGNATURE_PNG),
      },
    },
  });
  expect(upload.ok(), await upload.text()).toBe(true);

  return data.fileUrl;
};
