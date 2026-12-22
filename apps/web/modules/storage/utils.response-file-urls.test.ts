import {
  fileUploadElementIds,
  firstUrl,
  mockGetOriginalFileNameFromUrl,
  otherSurveyId,
  scopedUrl,
  secondUrl,
  surveyId,
} from "./__mocks__/utils-setup";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { TResponseData } from "@formbricks/types/responses";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyQuestion } from "@formbricks/types/surveys/types";
import { collectResponseFileUrls, getSurveyUploadElementIds } from "@/modules/storage/utils";

describe("storage utils", () => {
  beforeEach(() => {
    vi.resetAllMocks();

    // Default: derive filename from URL path for positive-path tests
    mockGetOriginalFileNameFromUrl.mockImplementation((url: string) => {
      try {
        return new URL(url).pathname.split("/").filter(Boolean).pop();
      } catch {
        return undefined;
      }
    });
  });

  const noUploadElementIds = {
    fileUpload: new Set<string>(),
    signature: new Set<string>(),
  };

  describe("getSurveyUploadElementIds", () => {
    test("should union the file-upload ids from blocks and questions", () => {
      const blocks = [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            { id: "block-upload", type: "fileUpload" as const },
            { id: "block-text", type: "openText" as const },
          ],
        },
      ] as unknown as TSurveyBlock[];
      const questions = [
        { id: "question-upload", type: "fileUpload" as const },
        { id: "question-text", type: "openText" as const },
      ] as unknown as TSurveyQuestion[];

      expect(getSurveyUploadElementIds({ blocks, questions })).toEqual({
        fileUpload: new Set(["block-upload", "question-upload"]),
        signature: new Set(),
      });
    });

    test("should keep Signature ids apart from file-upload ids, in blocks and in legacy questions", () => {
      const blocks = [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            { id: "block-upload", type: "fileUpload" as const },
            { id: "block-signature", type: "signature" as const },
          ],
        },
      ] as unknown as TSurveyBlock[];
      const questions = [
        { id: "question-upload", type: "fileUpload" as const },
        { id: "question-signature", type: "signature" as const },
      ] as unknown as TSurveyQuestion[];

      expect(getSurveyUploadElementIds({ blocks, questions })).toEqual({
        fileUpload: new Set(["block-upload", "question-upload"]),
        signature: new Set(["block-signature", "question-signature"]),
      });
    });

    test("should be empty for a survey with no upload element", () => {
      expect(getSurveyUploadElementIds({ blocks: [], questions: [] })).toEqual(noUploadElementIds);
      expect(getSurveyUploadElementIds({})).toEqual(noUploadElementIds);
    });
  });

  describe("collectResponseFileUrls", () => {
    test("should collect the URLs under file-upload keys and ignore every other answer", () => {
      const data: TResponseData = {
        upload: [firstUrl, secondUrl],
        text: "not a file",
        "not-an-upload-element": ["https://example.com/storage/ws-1/private/other.png"],
      };

      expect(collectResponseFileUrls(data, fileUploadElementIds, surveyId)).toEqual([firstUrl, secondUrl]);
    });

    // The delete paths used to cast a matching answer straight to string[]. A non-array value therefore
    // became a delete target instead of being skipped, so a plain string holding a valid same-workspace
    // URL was deleted off malformed data.
    test("should skip a non-array answer under a file-upload key", () => {
      expect(collectResponseFileUrls({ upload: firstUrl }, fileUploadElementIds, surveyId)).toEqual([]);
      expect(collectResponseFileUrls({ upload: { url: firstUrl } }, fileUploadElementIds, surveyId)).toEqual(
        []
      );
      expect(collectResponseFileUrls({ upload: 42 }, fileUploadElementIds, surveyId)).toEqual([]);
    });

    test("should drop non-string entries inside a file-upload array", () => {
      expect(
        collectResponseFileUrls({ upload: [42, null, firstUrl] }, fileUploadElementIds, surveyId)
      ).toEqual([firstUrl]);
    });

    test("should collect no flat key when the survey has no file-upload element", () => {
      expect(collectResponseFileUrls({ upload: [firstUrl] }, noUploadElementIds, surveyId)).toEqual([]);
    });

    test("should collect nothing for data that is not a response object", () => {
      for (const data of [null, undefined, "", "a string", 42, [firstUrl]]) {
        expect(collectResponseFileUrls(data, fileUploadElementIds, surveyId)).toEqual([]);
      }
    });

    // The key names the survey that owns the file, so an answer left by an upload element since deleted
    // from the survey is still this survey's to clean up. Matching on current element ids alone orphaned
    // these files in storage for good.
    test("should collect this survey's private scoped URL under a key that is no longer an upload element", () => {
      const ownFile = scopedUrl(surveyId, "own.png");

      expect(
        collectResponseFileUrls({ "removed-upload": [ownFile] }, fileUploadElementIds, surveyId)
      ).toEqual([ownFile]);
      expect(collectResponseFileUrls({ "removed-upload": [ownFile] }, noUploadElementIds, surveyId)).toEqual([
        ownFile,
      ]);
    });

    // A same-workspace URL planted under a key that later became an upload element (ENG-2291) passes
    // `deleteResponseFileUrls`' workspace check, so collection is what keeps it from deleting another
    // survey's file — encoded spellings included, since the delete path decodes before building the key.
    test.each([
      ["a plain key", scopedUrl(otherSurveyId, "victim.png")],
      ["an encoded segment", `/storage/ws-1/private/%73urveys/${otherSurveyId}/elements/upload/victim.png`],
      ["encoded slashes", `/storage/ws-1/private/surveys%2F${otherSurveyId}%2Felements%2Fupload%2Fv.png`],
    ])("should refuse another survey's scoped URL under a current upload element (%s)", (_label, url) => {
      expect(collectResponseFileUrls({ upload: [url] }, fileUploadElementIds, surveyId)).toEqual([]);
    });

    // Write-time validation only stores a key under the element it names, so a this-survey key under any
    // other answer was pasted there. Collecting it would let deleting one response remove another
    // respondent's upload.
    test.each([
      ["a multi-select answer", { choices: [scopedUrl(surveyId, "victim.png")] }],
      ["another upload element", { upload: [scopedUrl(surveyId, "victim.png")] }],
      [
        "encoded slashes",
        { upload: [`/storage/ws-1/private/surveys%2F${surveyId}%2Felements%2Fremoved-upload%2Fv.png`] },
      ],
      ["a key with no element", { upload: [`/storage/ws-1/private/surveys/${surveyId}/v.png`] }],
    ])("should refuse this survey's scoped URL under %s", (_label, data) => {
      expect(collectResponseFileUrls(data, fileUploadElementIds, surveyId)).toEqual([]);
    });

    test("should read an encoded scoped URL naming this survey as this survey's", () => {
      const encodedOwnFile = `/storage/ws-1/private/%73urveys/${surveyId}/elements/removed-upload/own.png`;

      expect(
        collectResponseFileUrls({ "removed-upload": [encodedOwnFile] }, noUploadElementIds, surveyId)
      ).toEqual([encodedOwnFile]);
    });

    // Respondent uploads are always private, so a public key filed under a survey is never one of them.
    test("should never collect a public scoped URL", () => {
      const publicFile = scopedUrl(surveyId, "public.png", "public");

      expect(collectResponseFileUrls({ upload: [publicFile] }, fileUploadElementIds, surveyId)).toEqual([]);
      expect(
        collectResponseFileUrls({ "removed-upload": [publicFile] }, noUploadElementIds, surveyId)
      ).toEqual([]);
    });

    // Only array answers can hold uploads, so a URL pasted into a text answer is never a delete target,
    // even one that names this survey.
    test("should never collect a scoped URL from a non-array answer", () => {
      expect(
        collectResponseFileUrls({ text: scopedUrl(surveyId, "pasted.png") }, fileUploadElementIds, surveyId)
      ).toEqual([]);
    });

    describe("Signature answers (one URL string, ADR 0023)", () => {
      const signatureIds = {
        fileUpload: new Set(["upload"]),
        signature: new Set(["sig"]),
      };
      const signatureUrl = (keySurveyId: string, elementId = "sig", fileName = "signature--fid--abc.png") =>
        `/storage/ws-1/private/surveys/${keySurveyId}/elements/${elementId}/${fileName}`;

      test("should collect a Signature answer's own URL", () => {
        const own = signatureUrl(surveyId);

        expect(collectResponseFileUrls({ sig: own }, signatureIds, surveyId)).toEqual([own]);
      });

      test("should collect a Signature URL and File upload URLs from the same response", () => {
        const own = signatureUrl(surveyId);

        expect(collectResponseFileUrls({ sig: own, upload: [firstUrl] }, signatureIds, surveyId)).toEqual([
          own,
          firstUrl,
        ]);
      });

      test("should collect an absolute own Signature URL", () => {
        const own = `https://app.example.com${signatureUrl(surveyId)}`;

        expect(collectResponseFileUrls({ sig: own }, signatureIds, surveyId)).toEqual([own]);
      });

      // The key decides, not the element or the value's shape: a bare string under any id is a target
      // when its key is filed under this survey and that same id, because only an upload element
      // could have been given such a key.
      test.each([
        ["an open text answer", { text: signatureUrl(surveyId, "text") }],
        ["a File upload answer", { upload: signatureUrl(surveyId, "upload") }],
        ["an id the survey no longer has", { gone: signatureUrl(surveyId, "gone") }],
      ])(
        "should collect a bare string URL under %s when its key names this survey and that element",
        (_label, data) => {
          const [url] = Object.values(data);

          expect(collectResponseFileUrls(data, signatureIds, surveyId)).toEqual([url]);
          expect(collectResponseFileUrls(data, fileUploadElementIds, surveyId)).toEqual([url]);
          expect(collectResponseFileUrls(data, noUploadElementIds, surveyId)).toEqual([url]);
        }
      );

      // Changing a Signature to Free text keeps the element id, so the PNG sits under a live text id that
      // is no longer a Signature. Its image must still go with the response.
      test("should collect a Signature's PNG after the element is retyped to Free text", () => {
        const retyped = signatureUrl(surveyId, "was-signature");
        const afterRetype = { fileUpload: new Set<string>(), signature: new Set<string>() };

        expect(collectResponseFileUrls({ "was-signature": retyped }, afterRetype, surveyId)).toEqual([
          retyped,
        ]);
      });

      // The scoped key must name the element the answer sits under. The same PNG pasted under another
      // text answer is somebody else's file, however live that answer's id is.
      test.each([
        ["a text answer with another id", { text: signatureUrl(surveyId, "was-signature") }],
        ["a File upload answer with another id", { upload: signatureUrl(surveyId, "sig") }],
        ["an id the survey no longer has", { gone: signatureUrl(surveyId, "was-signature") }],
      ])(
        "should refuse a URL whose element segment does not match the key it sits under (%s)",
        (_label, data) => {
          expect(collectResponseFileUrls(data, signatureIds, surveyId)).toEqual([]);
        }
      );

      test.each([
        ["another survey's", signatureUrl(otherSurveyId, "text")],
        ["another element's", signatureUrl(surveyId, "other-element")],
        ["another workspace's flat key", "/storage/ws-2/private/text--fid--abc.png"],
        ["a flat pre-#8044 key", "/storage/ws-1/private/text--fid--abc.png"],
        ["a public key", `/storage/ws-1/public/surveys/${surveyId}/elements/text/s.png`],
        [
          "an encoded foreign survey key",
          `/storage/ws-1/private/%73urveys/${otherSurveyId}/elements/text/s.png`,
        ],
        [
          "encoded slashes naming a foreign survey",
          `/storage/ws-1/private/surveys%2F${otherSurveyId}%2Felements%2Ftext%2Fs.png`,
        ],
        [
          "an encoded separator inside this survey's own key",
          `/storage/ws-1/private/surveys/${surveyId}/elements/text%2F..%2F..%2F${otherSurveyId}/s.png`,
        ],
        [
          "a dot-segment out of the element folder",
          `/storage/ws-1/private/surveys/${surveyId}/elements/text/../x.png`,
        ],
        ["a plain string", "not a url"],
        ["an empty string", ""],
      ])("should refuse %s URL pasted into a text answer", (_label, url) => {
        expect(collectResponseFileUrls({ text: url }, signatureIds, surveyId)).toEqual([]);
      });

      test.each([
        ["another survey's", signatureUrl(otherSurveyId, "removed-signature")],
        ["another element's", signatureUrl(surveyId, "other-element")],
        [
          "another workspace's key under a flat shape",
          "/storage/ws-2/private/removed-signature--fid--abc.png",
        ],
        ["a public", `/storage/ws-1/public/surveys/${surveyId}/elements/removed-signature/s.png`],
        ["a plain string", "not a url"],
        ["an empty string", ""],
      ])("should refuse %s URL under an id the survey no longer has", (_label, url) => {
        expect(collectResponseFileUrls({ "removed-signature": url }, signatureIds, surveyId)).toEqual([]);
      });

      test("should collect an array of own scoped URLs under a Signature id", () => {
        const first = signatureUrl(surveyId);
        const second = signatureUrl(surveyId, "sig", "second--fid--def.png");

        expect(
          collectResponseFileUrls(
            { sig: [first, second, 42, signatureUrl(otherSurveyId), signatureUrl(surveyId, "other")] },
            signatureIds,
            surveyId
          )
        ).toEqual([first, second]);
      });

      test("should leave a File upload's array collected after the element is retyped to Signature", () => {
        const upload = `/storage/ws-1/private/surveys/${surveyId}/elements/was-upload/photo--fid--abc.png`;
        const retyped = {
          fileUpload: new Set<string>(),
          signature: new Set(["was-upload"]),
        };

        expect(collectResponseFileUrls({ "was-upload": [upload] }, retyped, surveyId)).toEqual([upload]);
      });

      test.each([
        ["another survey's", signatureUrl(otherSurveyId)],
        ["another element's", signatureUrl(surveyId, "other-element")],
        ["a File upload element's", signatureUrl(surveyId, "upload")],
        ["a key with no element", `/storage/ws-1/private/surveys/${surveyId}/signature.png`],
        ["a flat pre-#8044 key", "/storage/ws-1/private/signature--fid--abc.png"],
        ["a public key", `/storage/ws-1/public/surveys/${surveyId}/elements/sig/signature.png`],
        [
          "an encoded foreign survey key",
          `/storage/ws-1/private/%73urveys/${otherSurveyId}/elements/sig/signature.png`,
        ],
        [
          "encoded slashes naming a foreign survey",
          `/storage/ws-1/private/surveys%2F${otherSurveyId}%2Felements%2Fsig%2Fsignature.png`,
        ],
      ])("should refuse %s URL under a Signature answer", (_label, url) => {
        expect(collectResponseFileUrls({ sig: url }, signatureIds, surveyId)).toEqual([]);
      });

      // A hand-made value must not steer the delete: the key the store would build from it is read with
      // the name decoded, so an encoded separator or dot is refused outright for a bare string.
      test.each([
        ["an encoded slash", `/storage/ws-1/private/surveys/${surveyId}/elements/sig%2F..%2F..%2Fx/s.png`],
        ["a lower-case encoded slash", `/storage/ws-1/private/surveys/${surveyId}/elements/sig/..%2fs.png`],
        ["an encoded backslash", `/storage/ws-1/private/surveys/${surveyId}/elements/sig/..%5Cs.png`],
        ["an encoded dot", `/storage/ws-1/private/surveys/${surveyId}/elements/sig/%2e%2e/s.png`],
      ])("should refuse a bare string URL with %s, and count it", (_label, url) => {
        const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
        onTestFinished(() => warnSpy.mockRestore());

        expect(collectResponseFileUrls({ sig: url }, signatureIds, surveyId)).toEqual([]);
        expect(warnSpy).toHaveBeenCalledWith(
          { surveyId, refusedCount: 1 },
          "Refusing response files filed under another survey or element"
        );
      });

      test("should collect nothing for a non-URL or non-string answer under a Signature id", () => {
        const own = signatureUrl(surveyId);

        for (const answer of [{ url: own }, 42, null, true, "", "not a url"]) {
          expect(collectResponseFileUrls({ sig: answer }, signatureIds, surveyId)).toEqual([]);
        }
      });

      test("should log refused Signature URLs as a count, never the URL", () => {
        const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
        onTestFinished(() => warnSpy.mockRestore());

        collectResponseFileUrls({ sig: signatureUrl(otherSurveyId) }, signatureIds, surveyId);

        expect(warnSpy).toHaveBeenCalledWith(
          { surveyId, refusedCount: 1 },
          "Refusing response files filed under another survey or element"
        );
      });
    });
  });
});
