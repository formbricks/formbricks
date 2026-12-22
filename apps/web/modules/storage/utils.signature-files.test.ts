import { mockGetOriginalFileNameFromUrl } from "./__mocks__/utils-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TResponseData } from "@formbricks/types/responses";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyQuestion } from "@formbricks/types/surveys/types";
import {
  collectReplacedSignatureFileUrls,
  parseStorageFileUrl,
  resolveStorageUrl,
  validateClientFileUploads,
} from "@/modules/storage/utils";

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

  describe("collectReplacedSignatureFileUrls", () => {
    const surveyId = "survey-1";
    const signatureElementIds = new Set(["sig"]);
    const image = (name: string, elementId = "sig", keySurveyId = surveyId) =>
      `/storage/ws-1/private/surveys/${keySurveyId}/elements/${elementId}/${name}`;
    const oldImage = image("signature--fid--old.png");
    const newImage = image("signature--fid--new.png");
    const collect = (previousData: unknown, nextData: unknown, ids = signatureElementIds) =>
      collectReplacedSignatureFileUrls({ previousData, nextData, signatureElementIds: ids, surveyId });

    test("collects the old image when the signature is replaced by another", () => {
      expect(collect({ sig: oldImage }, { sig: newImage })).toEqual([oldImage]);
    });

    test("collects the old image when the signature is cleared to an empty string", () => {
      expect(collect({ sig: oldImage }, { sig: "" })).toEqual([oldImage]);
    });

    test("collects the old image when the answer is gone from the written data", () => {
      expect(collect({ sig: oldImage }, {})).toEqual([oldImage]);
      expect(collect({ sig: oldImage }, null)).toEqual([oldImage]);
    });

    test("keeps the image when the answer is unchanged", () => {
      expect(collect({ sig: oldImage }, { sig: oldImage })).toEqual([]);
    });

    // A client that re-submits what a read returned sends the resolved absolute URL of the same file.
    test("keeps the image when the same file comes back as an absolute URL", () => {
      expect(collect({ sig: oldImage }, { sig: `https://app.example.com${oldImage}` })).toEqual([]);
      expect(collect({ sig: `https://app.example.com${oldImage}` }, { sig: oldImage })).toEqual([]);
    });

    test("collects nothing when the signature was skipped before", () => {
      expect(collect({ sig: "" }, { sig: newImage })).toEqual([]);
      expect(collect({}, { sig: newImage })).toEqual([]);
    });

    test("reads only Signature ids: a File upload array or a text answer is never collected", () => {
      const upload = image("photo--fid--a.png", "upload");
      const text = image("signature--fid--b.png", "text");

      expect(collect({ upload: [upload], text }, { upload: [], text: "" })).toEqual([]);
    });

    // The URL must still be filed under this survey and the answer's own element, as for a delete.
    test.each([
      ["another survey's", image("signature--fid--x.png", "sig", "survey-2")],
      ["another element's", image("signature--fid--x.png", "other")],
      ["a flat pre-#8044", "/storage/ws-1/private/signature--fid--x.png"],
      ["a public", `/storage/ws-1/public/surveys/${surveyId}/elements/sig/signature--fid--x.png`],
      ["an encoded-separator", `/storage/ws-1/private/surveys/${surveyId}/elements/sig%2F..%2Fx/s.png`],
      ["a plain string", "John Doe"],
    ])("refuses to collect %s URL as the old value", (_label, url) => {
      expect(collect({ sig: url }, { sig: "" })).toEqual([]);
    });

    test("collects nothing for data that is not a response object", () => {
      for (const previousData of [null, undefined, "", 42, [oldImage]]) {
        expect(collect(previousData, { sig: "" })).toEqual([]);
      }
    });

    test("collects only the replaced one of several signatures", () => {
      const keptImage = image("signature--fid--kept.png", "sig2");
      const ids = new Set(["sig", "sig2"]);

      expect(collect({ sig: oldImage, sig2: keptImage }, { sig: newImage, sig2: keptImage }, ids)).toEqual([
        oldImage,
      ]);
    });
  });

  describe("validateClientFileUploads for a Signature element", () => {
    const workspaceId = "clxworkspace123";
    const surveyId = "clxsurvey123";
    const elementId = "signature_element";
    const blocks = [
      {
        id: "block1",
        name: "Block 1",
        elements: [
          { id: elementId, type: "signature" as const },
          { id: "file_element", type: "fileUpload" as const, allowedFileExtensions: ["pdf"] },
          { id: "text_element", type: "openText" as const },
        ],
      },
    ] as unknown as TSurveyBlock[];
    const signatureFileName = "signature--fid--11111111-2222-4333-8444-555555555555.png";
    const ownUrl = `/storage/${workspaceId}/private/surveys/${surveyId}/elements/${elementId}/${signatureFileName}`;
    const validate = (
      data: unknown,
      overrides: Partial<Parameters<typeof validateClientFileUploads>[0]> = {}
    ) =>
      validateClientFileUploads({
        data: data as TResponseData,
        workspaceId,
        surveyId,
        blocks,
        ...overrides,
      });

    test("should accept the Signature element's own png URL as a single string", () => {
      expect(validate({ [elementId]: ownUrl })).toBe(true);
    });

    test("should accept an app-origin absolute URL, the shape a GET response returns for re-submission", () => {
      expect(validate({ [elementId]: resolveStorageUrl(ownUrl, "private") })).toBe(true);
    });

    test("should accept a skipped Signature as an empty string or no key", () => {
      expect(validate({ [elementId]: "" })).toBe(true);
      expect(validate({})).toBe(true);
    });

    test("should reject an array under a Signature id", () => {
      expect(validate({ [elementId]: [ownUrl] })).toBe(false);
      expect(validate({ [elementId]: [] })).toBe(false);
    });

    test.each([null, 42, true, { url: "x" }])("should reject %j under a Signature id", (answer) => {
      expect(validate({ [elementId]: answer })).toBe(false);
    });

    test.each([
      [
        "another workspace's",
        `/storage/otherWorkspace/private/surveys/${surveyId}/elements/${elementId}/${signatureFileName}`,
      ],
      [
        "another survey's",
        `/storage/${workspaceId}/private/surveys/otherSurvey/elements/${elementId}/${signatureFileName}`,
      ],
      [
        "another element's",
        `/storage/${workspaceId}/private/surveys/${surveyId}/elements/otherElement/${signatureFileName}`,
      ],
      [
        "a File upload element's",
        `/storage/${workspaceId}/private/surveys/${surveyId}/elements/file_element/${signatureFileName}`,
      ],
      [
        "a public",
        `/storage/${workspaceId}/public/surveys/${surveyId}/elements/${elementId}/${signatureFileName}`,
      ],
      ["a foreign-origin absolute", `https://evil.example.com${ownUrl}`],
      ["an external", "https://example.com/signature.png"],
      ["a non-png", `/storage/${workspaceId}/private/surveys/${surveyId}/elements/${elementId}/s.pdf`],
      ["a jpg", `/storage/${workspaceId}/private/surveys/${surveyId}/elements/${elementId}/s.jpg`],
      ["a flat pre-#8044", `/storage/${workspaceId}/private/${signatureFileName}`],
    ])("should reject %s URL under a Signature id", (_label, url) => {
      expect(validate({ [elementId]: url })).toBe(false);
    });

    // The upload route names a signature `signature--fid--{uuid}.png`, so a value that only looks like a
    // key for this element is a forgery, however well its folder matches.
    test.each([
      ["a name that is not signature", "photo--fid--11111111-2222-4333-8444-555555555555.png"],
      ["a name with no upload id", "signature.png"],
      ["an upload id that is not a uuid", "signature--fid--abc.png"],
      ["an upper-case uuid", "signature--fid--11111111-2222-4333-8444-55555555555A.png"],
      ["a second extension", "signature--fid--11111111-2222-4333-8444-555555555555.png.png"],
      ["a prefix before the name", "x-signature--fid--11111111-2222-4333-8444-555555555555.png"],
    ])("should reject a Signature URL with %s", (_label, name) => {
      const url = `/storage/${workspaceId}/private/surveys/${surveyId}/elements/${elementId}/${name}`;

      expect(validate({ [elementId]: url })).toBe(false);
    });

    test("should accept the name with a query string or hash after it", () => {
      expect(validate({ [elementId]: `${ownUrl}?v=1` })).toBe(true);
    });

    // Every spelling of a separator or dot that a decoding store or proxy could resolve into another key.
    test.each([
      [
        "an encoded slash in the folder",
        `/storage/${workspaceId}/private/surveys%2F${surveyId}/elements/${elementId}/${signatureFileName}`,
      ],
      [
        "an upper-case encoded slash",
        `/storage/${workspaceId}/private/surveys/${surveyId}/elements/${elementId}%2F..%2Fx/${signatureFileName}`,
      ],
      [
        "a lower-case encoded slash",
        `/storage/${workspaceId}/private/surveys/${surveyId}/elements/${elementId}/..%2f${signatureFileName}`,
      ],
      [
        "an encoded backslash",
        `/storage/${workspaceId}/private/surveys/${surveyId}/elements/${elementId}/..%5C${signatureFileName}`,
      ],
      [
        "an upper-case encoded backslash",
        `/storage/${workspaceId}/private/surveys/${surveyId}/elements/${elementId}/%5C${signatureFileName}`,
      ],
      [
        "an encoded dot-segment",
        `/storage/${workspaceId}/private/surveys/${surveyId}/elements/%2e%2e/${elementId}/${signatureFileName}`,
      ],
      [
        "an encoded dot in the name",
        `/storage/${workspaceId}/private/surveys/${surveyId}/elements/${elementId}/signature--fid--11111111-2222-4333-8444-555555555555%2epng`,
      ],
      [
        "an empty path segment",
        `/storage/${workspaceId}/private/surveys/${surveyId}//elements/${elementId}/${signatureFileName}`,
      ],
      [
        "a literal dot-segment in an absolute URL",
        `${resolveStorageUrl(ownUrl, "private").replace(`/elements/${elementId}/`, `/elements/other/../${elementId}/`)}`,
      ],
    ])("should reject %s", (_label, url) => {
      expect(validate({ [elementId]: url })).toBe(false);
    });

    test("should not accept a pre-#8044 flat key for a Signature even from a management route", () => {
      expect(
        validate(
          { [elementId]: `/storage/${workspaceId}/private/${signatureFileName}` },
          { legacyOwnedStoragePrefixes: [workspaceId] }
        )
      ).toBe(false);
    });

    test("should keep File upload strict: a bare string is still rejected, an array still accepted", () => {
      const fileUrl = `/storage/${workspaceId}/private/surveys/${surveyId}/elements/file_element/report--fid--abc.pdf`;

      expect(validate({ file_element: fileUrl })).toBe(false);
      expect(validate({ file_element: [fileUrl] })).toBe(true);
    });

    test("should not treat a plain text answer holding a storage URL as an upload", () => {
      expect(validate({ text_element: "https://example.com/anything" })).toBe(true);
    });

    test("should read the legacy questions shape too", () => {
      const questions = [{ id: "legacy-sig", type: "signature" }] as unknown as TSurveyQuestion[];
      const legacyUrl = `/storage/${workspaceId}/private/surveys/${surveyId}/elements/legacy-sig/${signatureFileName}`;

      expect(validate({ "legacy-sig": legacyUrl }, { blocks: undefined, questions })).toBe(true);
      expect(validate({ "legacy-sig": [legacyUrl] }, { blocks: undefined, questions })).toBe(false);
      expect(validate({ "legacy-sig": ownUrl }, { blocks: undefined, questions })).toBe(false);
    });
  });

  describe("parseStorageFileUrl", () => {
    test("should parse nested relative storage URLs", () => {
      expect(
        parseStorageFileUrl(
          "/storage/workspace-123/private/surveys/survey-123/elements/element-123/report.pdf"
        )
      ).toEqual({
        storageId: "workspace-123",
        accessType: "private",
        fileName: "surveys/survey-123/elements/element-123/report.pdf",
      });
    });

    test("should parse absolute storage URLs", () => {
      expect(parseStorageFileUrl("https://example.com/storage/workspace-123/public/report.pdf")).toEqual({
        storageId: "workspace-123",
        accessType: "public",
        fileName: "report.pdf",
      });
    });

    test.each([
      "https://example.com/not-storage/workspace-123/private/report.pdf",
      "/storage/workspace-123/internal/report.pdf",
      "/storage/workspace-123/private",
      "not a url",
    ])("should reject invalid storage URL %s", (fileUrl) => {
      expect(parseStorageFileUrl(fileUrl)).toBeNull();
    });
  });
});
