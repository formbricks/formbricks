import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { MAX_FILE_UPLOAD_SIZES } from "@/lib/constants";
import { generateSurveySingleUseSignature } from "@/lib/utils/single-use-surveys";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import type { getSignedUrlForUpload } from "@/modules/storage/service";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  applyRateLimit: vi.fn(),
  isFeatureOn: vi.fn(),
  getOrganization: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  getSignedUrlForUpload: vi.fn<typeof getSignedUrlForUpload>(),
  getSurvey: vi.fn(),
  resolveClientApiIds: vi.fn(),
  validateSurveyAllowsUpload: vi.fn(),
  verifyLinkSurveyPinToken: vi.fn(),
}));

vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
// The distribution check reads the database; its behaviour is covered by the client write integration tests
// (`distribution.integration.test.ts`). Here every write goes through no distribution.
vi.mock("@/modules/distributions/lib/write-distribution", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/distributions/lib/write-distribution")>()),
  checkWriteDistribution: vi.fn(() => Promise.resolve({ refused: false, distribution: null })),
  checkStoredResponseDistribution: vi.fn(() => Promise.resolve({ refused: false, distribution: null })),
}));

vi.mock("@/app/lib/api/with-api-logging", () => ({
  withV1ApiWrapper: ({ handler }: { handler: unknown }) => handler,
}));
// The real single-use validator runs here, so a refusal below is the production decision and not a
// stub's. Its signing key is mocked in both places it is read.
vi.mock("@/lib/constants", async (importOriginal: () => Promise<typeof import("@/lib/constants")>) => ({
  ...(await importOriginal()),
  ENCRYPTION_KEY: "test-key",
}));
vi.mock("@/lib/env", () => ({ env: { ENCRYPTION_KEY: "test-key" } }));
vi.mock("@/modules/survey/link/lib/pin-token", () => ({
  verifyLinkSurveyPinToken: mocks.verifyLinkSurveyPinToken,
}));
vi.mock("@/lib/survey/service", () => ({ getSurvey: mocks.getSurvey }));
vi.mock("@/lib/organization/service", () => ({ getOrganization: mocks.getOrganization }));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: mocks.getOrganizationIdFromWorkspaceId,
}));
vi.mock("@/lib/utils/resolve-client-id", () => ({ resolveClientApiIds: mocks.resolveClientApiIds }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/entitlements/lib/feature-access", () => ({
  isFeatureOn: mocks.isFeatureOn,
}));
vi.mock("@/modules/storage/service", () => ({ getSignedUrlForUpload: mocks.getSignedUrlForUpload }));
vi.mock("@/modules/storage/utils", () => ({
  getErrorResponseFromStorageError: vi.fn(),
  validateSurveyAllowsUpload: mocks.validateSurveyAllowsUpload,
}));

const STORAGE_URL = "http://localhost/api/v1/client/ws/storage";
const WORKSPACE_ID = "cm0wwwwwwwwwwwwwwwwwwwww1";
const SURVEY_ID = "cm0aaaaaaaaaaaaaaaaaaaaa1";
const SINGLE_USE_ID = "cm0suaaaaaaaaaaaaaaaaaaa1";

const singleUseSurvey = {
  id: SURVEY_ID,
  workspaceId: WORKSPACE_ID,
  type: "link",
  status: "inProgress",
  singleUse: { enabled: true, isEncrypted: false },
};

const validSingleUseLink = `https://x.test/s/${SURVEY_ID}?suId=${SINGLE_USE_ID}&suToken=${generateSurveySingleUseSignature(SURVEY_ID, SINGLE_USE_ID)}`;

const postBody = (body: string) =>
  (POST as unknown as (args: unknown) => Promise<{ response: Response }>)({
    req: new Request(STORAGE_URL, { method: "POST", body }),
    props: { params: Promise.resolve({ workspaceId: WORKSPACE_ID }) },
  });

const callPost = (extra: Record<string, unknown> = {}) =>
  postBody(
    JSON.stringify({
      fileName: "photo.png",
      fileType: "image/png",
      surveyId: SURVEY_ID,
      elementId: "file-el",
      ...extra,
    })
  );

describe("POST /api/v1/client/[workspaceId]/storage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveClientApiIds.mockResolvedValue({ workspaceId: WORKSPACE_ID });
    mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue("org-1");
    mocks.getOrganization.mockResolvedValue({ id: "org-1" });
    mocks.getSurvey.mockResolvedValue({
      id: SURVEY_ID,
      workspaceId: WORKSPACE_ID,
      type: "link",
      status: "inProgress",
    });
    mocks.applyRateLimit.mockResolvedValue(undefined);
    mocks.isFeatureOn.mockResolvedValue(false);
    mocks.verifyLinkSurveyPinToken.mockReturnValue(true);
    mocks.validateSurveyAllowsUpload.mockReturnValue({ ok: true });
    mocks.getSignedUrlForUpload.mockResolvedValue({
      ok: true,
      data: { signedUrl: "https://s3/upload", fileUrl: "/storage/x", presignedFields: {} },
    });
  });

  test("keeps the JSON parser message in the 400 response but out of the upload log", async () => {
    const body = "private-filename";
    const { response } = await postBody(body);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      details: { error: expect.stringContaining(body) },
    });
    expect(logger.error).toHaveBeenCalledWith(
      {
        error: { errName: "SyntaxError", errStack: expect.not.stringContaining(body) },
        url: STORAGE_URL,
      },
      "Error parsing JSON input"
    );
  });

  test("preserves field diagnostics for valid JSON with an invalid upload", async () => {
    const { response } = await postBody("{}");

    expect(response.status).toBe(400);
    const { details } = await response.json();
    expect(details).toHaveProperty("fileName");
    expect(logger.error).toHaveBeenCalledWith(
      { error: details, url: STORAGE_URL },
      "Fields are missing or incorrectly formatted"
    );
  });

  test("refuses a PIN-protected survey when the PIN token does not verify", async () => {
    mocks.getSurvey.mockResolvedValue({
      id: SURVEY_ID,
      workspaceId: WORKSPACE_ID,
      type: "link",
      status: "inProgress",
      pin: "1234",
    });
    mocks.verifyLinkSurveyPinToken.mockReturnValue(false);

    const { response } = await callPost({ pinAuthToken: "bad" });

    expect(response.status).toBe(403);
    expect(mocks.verifyLinkSurveyPinToken).toHaveBeenCalledWith("bad", SURVEY_ID, undefined);
    expect(mocks.getSignedUrlForUpload).not.toHaveBeenCalled();
  });

  test("refuses a file name the element does not accept, before any upload URL is issued", async () => {
    mocks.getSurvey.mockResolvedValue({
      id: SURVEY_ID,
      workspaceId: WORKSPACE_ID,
      type: "link",
      status: "inProgress",
    });
    mocks.validateSurveyAllowsUpload.mockReturnValue({ ok: false, reason: "file_name_not_allowed" });

    const { response } = await callPost({ fileName: "sig.png" });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ message: "File name is not allowed for this element" });
    expect(mocks.getSignedUrlForUpload).not.toHaveBeenCalled();
  });

  test("issues an upload URL for a PIN-protected survey with a valid PIN token", async () => {
    mocks.getSurvey.mockResolvedValue({
      id: SURVEY_ID,
      workspaceId: WORKSPACE_ID,
      type: "link",
      status: "inProgress",
      pin: "1234",
    });

    const { response } = await callPost({ pinAuthToken: "good" });

    expect(response.status).toBe(200);
    expect(mocks.getSignedUrlForUpload).toHaveBeenCalledOnce();
  });

  test("refuses a single-use survey when the request carries no single-use id", async () => {
    mocks.getSurvey.mockResolvedValue(singleUseSurvey);

    const { response } = await callPost();

    expect(response.status).toBe(400);
    expect(mocks.getSignedUrlForUpload).not.toHaveBeenCalled();
  });

  test("refuses a single-use survey when the link signature does not match the survey", async () => {
    mocks.getSurvey.mockResolvedValue(singleUseSurvey);

    const { response } = await callPost({
      singleUseId: SINGLE_USE_ID,
      url: `https://x.test/s/${SURVEY_ID}?suId=${SINGLE_USE_ID}&suToken=forged`,
    });

    expect(response.status).toBe(400);
    expect(mocks.getSignedUrlForUpload).not.toHaveBeenCalled();
  });

  test("issues an upload URL for a single-use survey with a validly signed link", async () => {
    mocks.getSurvey.mockResolvedValue(singleUseSurvey);

    const { response } = await callPost({ singleUseId: SINGLE_USE_ID, url: validSingleUseLink });

    expect(response.status).toBe(200);
    expect(mocks.getSignedUrlForUpload).toHaveBeenCalledOnce();
  });

  test("a survey with neither PIN nor single-use behaves as before", async () => {
    const { response } = await callPost();

    expect(response.status).toBe(200);
    expect(mocks.verifyLinkSurveyPinToken).not.toHaveBeenCalled();
    expect(mocks.getSignedUrlForUpload).toHaveBeenCalledOnce();
  });

  describe("the upload size ceiling", () => {
    const MB = 1024 * 1024;
    const surveyWithUploads = {
      id: SURVEY_ID,
      workspaceId: WORKSPACE_ID,
      type: "link",
      status: "inProgress",
      blocks: [
        {
          id: "block-1",
          name: "Block 1",
          elements: [
            { id: "file-el", type: "fileUpload" },
            { id: "sig-el", type: "signature" },
          ],
        },
      ],
      questions: [],
    };
    const maxSizeOfIssuedUpload = () => mocks.getSignedUrlForUpload.mock.calls[0][3];

    beforeEach(() => {
      mocks.getSurvey.mockResolvedValue(surveyWithUploads);
    });

    test("caps a Signature upload at 1 MB without the bigger-upload license", async () => {
      await callPost({ elementId: "sig-el", fileName: "signature.png" });

      expect(maxSizeOfIssuedUpload()).toBe(1 * MB);
    });

    // The cap is the kind's, so the license that lifts File upload to 1 GB must not lift a Signature.
    test("caps a Signature upload at 1 MB with the bigger-upload license", async () => {
      mocks.isFeatureOn.mockResolvedValue(true);

      await callPost({ elementId: "sig-el", fileName: "signature.png" });

      expect(maxSizeOfIssuedUpload()).toBe(1 * MB);
    });

    test("leaves a File upload at the general limits", async () => {
      await callPost({ elementId: "file-el" });
      expect(maxSizeOfIssuedUpload()).toBe(10 * MB);

      vi.clearAllMocks();
      mocks.isFeatureOn.mockResolvedValue(true);
      mocks.getSignedUrlForUpload.mockResolvedValue({
        ok: true,
        data: { signedUrl: "https://s3/upload", fileUrl: "/storage/x", presignedFields: {} },
      });
      mocks.getOrganization.mockResolvedValue({ id: "org-1" });
      mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue("org-1");
      mocks.resolveClientApiIds.mockResolvedValue({ workspaceId: WORKSPACE_ID });
      mocks.getSurvey.mockResolvedValue(surveyWithUploads);

      await callPost({ elementId: "file-el" });
      expect(maxSizeOfIssuedUpload()).toBe(1024 * MB);
    });

    test("reads the cap from a legacy Signature question too", async () => {
      mocks.getSurvey.mockResolvedValue({
        ...surveyWithUploads,
        blocks: [],
        questions: [{ id: "sig-el", type: "signature" }],
      });

      await callPost({ elementId: "sig-el", fileName: "signature.png" });

      expect(maxSizeOfIssuedUpload()).toBe(1 * MB);
    });
  });
});

/**
 * The public upload endpoint hands an anonymous caller a presigned URL. It used to do so for any
 * survey that existed in the workspace, whatever its status — so a survey closed for good still wrote
 * objects into the bucket, under a prefix no response could ever point at (ENG-4044).
 *
 * `withV1ApiWrapper` is reduced to its handler: the IP rate limit and audit logging it adds are
 * orthogonal to what is proved here.
 */
const workspaceId = "lygo31gfsexlr4lh6rq8dxyl";
const surveyId = "cgt5e6dw1vsf1bv2ki5gj845";
const elementId = "element-1";

const uploadBody = { fileName: "file.png", fileType: "image/png", surveyId, elementId };

const getSurveyWith = (overrides: Record<string, unknown>) => ({
  id: surveyId,
  workspaceId,
  status: "inProgress",
  archivedAt: null,
  blocks: [{ id: "block_1", elements: [{ id: elementId }] }],
  questions: [],
  ...overrides,
});

const postUpload = async () => {
  const req = new Request(`https://api.test/api/v1/client/${workspaceId}/storage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(uploadBody),
  });

  return (POST as unknown as (params: unknown) => Promise<{ response: Response }>)({
    req,
    props: { params: Promise.resolve({ workspaceId }) },
  });
};

const expectRefusedBeforeSigning = async (result: { response: Response }) => {
  expect(result.response.status).toBe(403);
  await expect(result.response.json()).resolves.toEqual({
    code: "forbidden",
    message: "Survey is not accepting submissions",
    details: { surveyId },
  });
  // No URL is signed and no licence lookup runs: the refusal has to land before either.
  expect(mocks.getSignedUrlForUpload).not.toHaveBeenCalled();
  expect(mocks.isFeatureOn).not.toHaveBeenCalled();
  // A refused request does not spend the workspace's upload quota, so a closed survey cannot be used
  // to drain the budget its workspace's open surveys rely on.
  expect(mocks.applyRateLimit).not.toHaveBeenCalled();
  // The element and file-type checks are skipped rather than answered, so a closed survey cannot be
  // probed for which elements it carries.
  expect(mocks.validateSurveyAllowsUpload).not.toHaveBeenCalled();
};

describe("POST /api/v1/client/[workspaceId]/storage — survey lifecycle gates (ENG-4044)", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.resolveClientApiIds.mockResolvedValue({ workspaceId });
    mocks.getSurvey.mockResolvedValue(getSurveyWith({}));
    mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue("org_1");
    mocks.getOrganization.mockResolvedValue({ id: "org_1" });
    mocks.applyRateLimit.mockResolvedValue(undefined);
    mocks.validateSurveyAllowsUpload.mockReturnValue({ ok: true });
    mocks.isFeatureOn.mockResolvedValue(false);
    mocks.getSignedUrlForUpload.mockResolvedValue({
      ok: true,
      data: {
        signedUrl: "https://s3.test/signed",
        fileUrl: "/storage/survey/private/file.png",
        presignedFields: {},
      },
    });
  });

  test.each(["draft", "paused", "completed"] as const)(
    "refuses an upload URL for a %s survey",
    async (status) => {
      mocks.getSurvey.mockResolvedValue(getSurveyWith({ status }));

      await expectRefusedBeforeSigning(await postUpload());
    }
  );

  /**
   * The `archivedAt` read is the second gate, not a restatement of the first. Archiving only forces
   * `paused` on a survey that was `inProgress`, so a survey can carry `archivedAt` under any status,
   * and a publish racing an archive can leave it `inProgress` and archived at once. This seeds that
   * pair directly to prove the route refuses on `archivedAt` alone.
   */
  test("refuses an upload URL for an archived survey that still reads as in progress", async () => {
    mocks.getSurvey.mockResolvedValue(getSurveyWith({ status: "inProgress", archivedAt: new Date() }));

    await expectRefusedBeforeSigning(await postUpload());
  });

  test("returns the workspace upload limit's reset time in Retry-After", async () => {
    mocks.applyRateLimit.mockRejectedValueOnce(new TooManyRequestsError("Rate limit exceeded", 41));

    const { response } = await postUpload();

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("41");
  });

  test("still issues an upload URL for an open survey, scoped to its element", async () => {
    const survey = getSurveyWith({});

    const result = await postUpload();

    expect(result.response.status).toBe(200);
    await expect(result.response.json()).resolves.toEqual({
      data: {
        signedUrl: "https://s3.test/signed",
        fileUrl: "/storage/survey/private/file.png",
        presignedFields: {},
      },
    });
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(
      rateLimitConfigs.storage.uploadPerWorkspace,
      workspaceId
    );
    expect(mocks.validateSurveyAllowsUpload).toHaveBeenCalledWith({
      fileName: uploadBody.fileName,
      elementId,
      blocks: survey.blocks,
      questions: survey.questions,
    });
    expect(mocks.getSignedUrlForUpload).toHaveBeenCalledWith(
      uploadBody.fileName,
      workspaceId,
      "private",
      MAX_FILE_UPLOAD_SIZES.standard,
      ["surveys", surveyId, "elements", elementId]
    );
  });
});
