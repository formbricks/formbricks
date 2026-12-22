import { mockValidateFileUploads } from "./__mocks__/storage-utils";
import {
  RESPONSE_ID,
  SURVEY_ID,
  WORKSPACE_ID,
  mockCreate,
  mockGetScoped,
  mockGetSurveyForWrite,
  mockUpdate,
  params,
  row,
  survey,
} from "./__mocks__/write-operations-setup";
import { beforeEach, describe, expect, test } from "vitest";
import { readJson } from "@/app/api/v3/lib/test-utils";
import { createV3Response, updateV3Response } from "./operations";

describe("what the operation hands to the write", () => {
  /** Nothing asserted the marshalling of the request body into the persist input. */
  test("every create field reaches createScopedResponse", async () => {
    await createV3Response({
      ...params,
      body: {
        surveyId: SURVEY_ID,
        finished: true,
        data: { q1: "hi" },
        ttc: { q1: 1200 },
        meta: { source: "zendesk" },
        tags: ["cltg000000000000000000001"],
        endingId: "cmp1",
        language: "en",
        contactId: "clct000000000000000000001",
        displayId: "cldp000000000000000000001",
        singleUseId: "su-1",
      },
    });

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        finished: true,
        data: { q1: "hi" },
        ttc: { q1: 1200, _total: 1200 },
        meta: { source: "zendesk" },
        tagIds: ["cltg000000000000000000001"],
        endingId: "cmp1",
        language: "en",
        contactId: "clct000000000000000000001",
        displayId: "cldp000000000000000000001",
        singleUseId: "su-1",
      })
    );
  });

  /** An omitted ttc must not become {_total: 0} — see normalizeV3Ttc. */
  test("an omitted ttc reaches the write as an empty map", async () => {
    await createV3Response({
      ...params,
      body: { surveyId: SURVEY_ID, finished: true, data: {} },
    });

    expect(mockCreate.mock.calls[0][0].ttc).toEqual({});
  });

  /**
   * `ttc` is create-only for a caller, but a patch that finishes the response must still derive
   * `_total`, which is what every other write path does.
   */
  test("a patch that finishes derives _total from the stored timings", async () => {
    mockGetScoped.mockResolvedValueOnce(row({ finished: false, ttc: { q1: 1000, nps: 500 } }));

    await updateV3Response({ ...params, responseId: RESPONSE_ID, body: { finished: true } });

    expect(mockUpdate.mock.calls[0][0].patch.ttc).toEqual({ q1: 1000, nps: 500, _total: 1500 });
  });

  test("a patch that does not finish leaves ttc alone", async () => {
    mockGetScoped.mockResolvedValueOnce(row({ finished: false, ttc: { q1: 1000 } }));

    await updateV3Response({ ...params, responseId: RESPONSE_ID, body: { data: { q1: "x" } } });

    expect(mockUpdate.mock.calls[0][0].patch.ttc).toBeUndefined();
  });

  test("patching an already-finished response does not re-total", async () => {
    mockGetScoped.mockResolvedValueOnce(row({ finished: true, ttc: { q1: 1000, _total: 1000 } }));

    await updateV3Response({ ...params, responseId: RESPONSE_ID, body: { finished: true } });

    expect(mockUpdate.mock.calls[0][0].patch.ttc).toBeUndefined();
  });

  /**
   * `embeddedData` merges while `data` replaces, and nothing exercised that fold through an
   * operation — only the planner underneath it.
   */
  test("embeddedData merges onto the stored map while data replaces it", async () => {
    mockGetSurveyForWrite.mockResolvedValue(
      survey({
        embeddedFields: [
          {
            field: { name: "Plan", source: "ingested", dataType: "text", locked: false, defaultValue: null },
            link: { storageKey: "plan" },
          },
        ],
      })
    );
    mockGetScoped.mockResolvedValueOnce(row({ data: { q1: "old", nps: 7, plan: "free" } }));

    await updateV3Response({
      ...params,
      responseId: RESPONSE_ID,
      body: { data: { q1: "new" }, embeddedData: { Plan: "enterprise" } },
    });

    // q1 replaced, nps dropped by the wholesale replace, plan merged from embeddedData.
    expect(mockUpdate.mock.calls[0][0].patch.data).toEqual({ q1: "new", plan: "enterprise" });
  });

  test("null in embeddedData clears the stored key through the operation", async () => {
    mockGetSurveyForWrite.mockResolvedValue(
      survey({
        embeddedFields: [
          {
            field: { name: "Plan", source: "ingested", dataType: "text", locked: false, defaultValue: null },
            link: { storageKey: "plan" },
          },
        ],
      })
    );
    mockGetScoped.mockResolvedValueOnce(row({ data: { q1: "a", plan: "free" } }));

    await updateV3Response({
      ...params,
      responseId: RESPONSE_ID,
      body: { embeddedData: { Plan: null } },
    });

    expect(mockUpdate.mock.calls[0][0].patch.data).toEqual({ q1: "a" });
  });
});

describe("file-upload answers", () => {
  /**
   * The survey has to DECLARE the file-upload element, or these tests prove nothing.
   *
   * With the default fixture — one `openText` called `q1` — the key `upload` is not publishable, so
   * `planAnswerDataWrite` raises `unsupported_field` and the 422 arrives before `uploadIssues`
   * is ever consulted. Both refusal tests then pass with the storage check deleted, which is the one
   * check here that carries a security property.
   */
  const withUploadElement = () =>
    survey({
      blocks: [
        {
          id: "blk",
          name: "Block",
          elements: [
            { id: "q1", type: "openText", headline: { default: "Q1" } },
            { id: "upload", type: "fileUpload", headline: { default: "Upload" } },
          ],
        },
      ],
    });

  beforeEach(() => {
    mockGetSurveyForWrite.mockResolvedValue(withUploadElement());
  });

  /**
   * A stored answer is a storage path that the dashboard, the export and the read endpoints later
   * resolve into a signed URL. Without this check a caller with write access to one workspace could
   * store another workspace's path under a file-upload element and have it resolved on their own
   * response — the cross-tenant storage reference ENG-1981 closed on v1 and v2.
   */
  test("a file URL outside this survey's element is refused", async () => {
    mockValidateFileUploads.mockReturnValueOnce(false);

    const response = await createV3Response({
      ...params,
      body: {
        surveyId: SURVEY_ID,
        finished: true,
        data: { upload: ["http://x.test/storage/other-ws/private/surveys/other/elements/up/f.pdf"] },
      },
    });

    expect(response.status).toBe(422);
    // The reason a file-upload failure has always carried: it is part of the API's responses.
    expect((await readJson(response)).invalid_params).toEqual([
      expect.objectContaining({
        name: "data",
        code: "invalid_reference",
        reason:
          "A file-upload answer references a file that does not belong to this survey's upload element.",
      }),
    ]);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("the check is scoped to the survey's own workspace and id", async () => {
    await createV3Response({
      ...params,
      body: { surveyId: SURVEY_ID, finished: true, data: { upload: ["ok"] } },
    });

    expect(mockValidateFileUploads).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: WORKSPACE_ID, surveyId: SURVEY_ID })
    );
  });

  test("wiring: a signature answer is a single string and reaches the storage check", async () => {
    mockGetSurveyForWrite.mockResolvedValue(
      survey({
        blocks: [
          {
            id: "blk",
            name: "Block",
            elements: [
              { id: "q1", type: "openText", headline: { default: "Q1" } },
              { id: "sig", type: "signature", headline: { default: "Sign" }, required: false },
            ],
          },
        ],
      })
    );
    const signatureUrl = `/storage/${WORKSPACE_ID}/private/surveys/${SURVEY_ID}/elements/sig/s--fid--abc.png`;

    const response = await createV3Response({
      ...params,
      body: { surveyId: SURVEY_ID, finished: true, data: { sig: signatureUrl } },
    });

    expect(response.status).toBe(201);
    expect(mockValidateFileUploads).toHaveBeenCalledWith(
      expect.objectContaining({ data: { sig: signatureUrl }, workspaceId: WORKSPACE_ID, surveyId: SURVEY_ID })
    );
  });

  test("wiring: a signature URL the storage check refuses is a 422 and nothing is stored", async () => {
    mockGetSurveyForWrite.mockResolvedValue(
      survey({
        blocks: [
          {
            id: "blk",
            name: "Block",
            elements: [{ id: "sig", type: "signature", headline: { default: "Sign" }, required: false }],
          },
        ],
      })
    );
    mockValidateFileUploads.mockReturnValueOnce(false);

    const response = await createV3Response({
      ...params,
      body: {
        surveyId: SURVEY_ID,
        finished: true,
        data: { sig: "/storage/other-ws/private/surveys/other/elements/sig/s.png" },
      },
    });

    expect(response.status).toBe(422);
    expect((await readJson(response)).invalid_params).toEqual([
      expect.objectContaining({
        name: "data",
        code: "invalid_reference",
        reason:
          "A signature answer is malformed or references a file that does not belong to this survey's signature element.",
      }),
    ]);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("a bad file-upload answer next to a Signature keeps the file-upload reason, and the Signature is checked apart", async () => {
    mockGetSurveyForWrite.mockResolvedValue(
      survey({
        blocks: [
          {
            id: "blk",
            name: "Block",
            elements: [
              { id: "upload", type: "fileUpload", headline: { default: "Upload" } },
              { id: "sig", type: "signature", headline: { default: "Sign" }, required: false },
            ],
          },
        ],
      })
    );
    mockValidateFileUploads.mockReturnValueOnce(false);

    const response = await createV3Response({
      ...params,
      body: {
        surveyId: SURVEY_ID,
        finished: true,
        data: { upload: ["bad"], sig: "/storage/ws/private/surveys/s/elements/sig/s--fid--abc.png" },
      },
    });

    expect(response.status).toBe(422);
    expect((await readJson(response)).invalid_params?.[0].reason).toMatch(/^A file-upload answer/);
    expect(mockValidateFileUploads).toHaveBeenCalledTimes(1);
    expect(mockValidateFileUploads).toHaveBeenCalledWith(
      expect.objectContaining({ data: { upload: ["bad"] } })
    );
  });

  test("patch is checked too, not only create", async () => {
    mockValidateFileUploads.mockReturnValueOnce(false);

    const response = await updateV3Response({
      ...params,
      responseId: RESPONSE_ID,
      body: { data: { upload: ["http://x.test/storage/other/private/surveys/o/elements/u/f.pdf"] } },
    });

    expect(response.status).toBe(422);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  /**
   * The check runs on the caller's `data`, never on the merged map — the same gate answer validation
   * uses, and for the same reason. `composed.data` carries the stored answers too, so a patch that
   * does not send `data` would re-run URLs collected months ago through today's
   * `allowedFileExtensions`: narrow those afterwards and every later patch 422s naming `data`, a field
   * the request never carried and the caller cannot fix.
   */
  test("a patch that does not send data leaves stored uploads unchecked", async () => {
    mockGetScoped.mockResolvedValueOnce(
      row({ data: { upload: ["http://x.test/storage/ws/private/surveys/s/elements/upload/old.pdf"] } })
    );
    // Would refuse if it ran at all — the point is that it does not.
    mockValidateFileUploads.mockReturnValue(false);

    const response = await updateV3Response({
      ...params,
      responseId: RESPONSE_ID,
      body: { finished: true },
    });

    expect(mockValidateFileUploads).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
  });
});
