import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { getSurvey } from "@/lib/survey/service";
import { collectSurveyResponseFileUrls, getSurveyFlatFileKeyReader } from "./survey-response-files";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@formbricks/database", () => ({ prisma: { response: { findMany: vi.fn() } } }));
vi.mock("@/lib/survey/service", () => ({ getSurvey: vi.fn() }));
vi.mock("@/modules/storage/lib/delete-response-files", () => ({ deleteResponseFileUrls: vi.fn() }));

const SURVEY_ID = "svy_1";
const WORKSPACE_ID = "ws_1";
const scoped = (elementId: string, fileName: string) =>
  `/storage/${WORKSPACE_ID}/private/surveys/${SURVEY_ID}/elements/${elementId}/${fileName}`;

const surveyWith = (elements: { id: string; type: string }[]) =>
  ({
    id: SURVEY_ID,
    workspaceId: WORKSPACE_ID,
    questions: [],
    blocks: [{ id: "blk", name: "Block", elements }],
  }) as never;

const respondWith = (data: Record<string, unknown>) => {
  vi.mocked(prisma.response.findMany)
    .mockReset()
    .mockResolvedValueOnce([{ id: "r1", createdAt: new Date(0), data }] as never)
    .mockResolvedValue([] as never);
};

describe("collectSurveyResponseFileUrls with a Signature element", () => {
  const signatureUrl = scoped("sig", "signature--fid--abc.png");
  const flatUploadUrl = `/storage/${WORKSPACE_ID}/private/photo--fid--abc.png`;

  beforeEach(() => vi.clearAllMocks());

  test("collects a Signature URL on a full scan", async () => {
    vi.mocked(getSurvey).mockResolvedValue(surveyWith([{ id: "sig", type: "signature" }]));
    respondWith({ sig: signatureUrl });

    await expect(collectSurveyResponseFileUrls(SURVEY_ID)).resolves.toEqual({
      fileUrls: [signatureUrl],
      workspaceId: WORKSPACE_ID,
    });
  });

  test("collects the signature left by a removed element on a full scan", async () => {
    const orphan = scoped("removed", "signature--fid--abc.png");
    vi.mocked(getSurvey).mockResolvedValue(surveyWith([{ id: "text", type: "openText" }]));
    respondWith({ removed: orphan, text: "just an answer" });

    const { fileUrls } = await collectSurveyResponseFileUrls(SURVEY_ID);

    expect(fileUrls).toEqual([orphan]);
  });

  // A Signature retyped to Free text keeps its id, so its PNG sits under a live text element.
  test("collects the signature of an element retyped to Free text on a full scan", async () => {
    const retyped = scoped("text", "signature--fid--abc.png");
    vi.mocked(getSurvey).mockResolvedValue(surveyWith([{ id: "text", type: "openText" }]));
    respondWith({ text: retyped });

    const { fileUrls } = await collectSurveyResponseFileUrls(SURVEY_ID);

    expect(fileUrls).toEqual([retyped]);
  });

  test("never collects a URL pasted into a text answer that names another element or survey", async () => {
    vi.mocked(getSurvey).mockResolvedValue(surveyWith([{ id: "text", type: "openText" }]));
    respondWith({
      text: scoped("another-element", "signature--fid--abc.png"),
      other: `/storage/${WORKSPACE_ID}/private/surveys/svy_2/elements/other/signature--fid--abc.png`,
    });

    const { fileUrls } = await collectSurveyResponseFileUrls(SURVEY_ID);

    expect(fileUrls).toEqual([]);
  });

  // The survey-delete folder sweep already removes every scoped key, so a flat-keys-only scan must not
  // return a Signature's scoped URL, and with no File upload element it must not read responses at all.
  test("flatKeysOnly never returns a Signature URL and skips the scan when only a Signature exists", async () => {
    vi.mocked(getSurvey).mockResolvedValue(surveyWith([{ id: "sig", type: "signature" }]));
    respondWith({ sig: signatureUrl });

    await expect(collectSurveyResponseFileUrls(SURVEY_ID, { flatKeysOnly: true })).resolves.toEqual({
      fileUrls: [],
      workspaceId: WORKSPACE_ID,
    });
    expect(prisma.response.findMany).not.toHaveBeenCalled();
  });

  test("flatKeysOnly still returns a File upload's flat key next to a Signature, and not the Signature URL", async () => {
    vi.mocked(getSurvey).mockResolvedValue(
      surveyWith([
        { id: "sig", type: "signature" },
        { id: "upload", type: "fileUpload" },
      ])
    );
    respondWith({ sig: signatureUrl, upload: [flatUploadUrl] });

    const { fileUrls } = await collectSurveyResponseFileUrls(SURVEY_ID, { flatKeysOnly: true });

    expect(fileUrls).toEqual([flatUploadUrl]);
  });
});

describe("collectSurveyResponseFileUrls on a large page", () => {
  beforeEach(() => vi.clearAllMocks());

  // Forged answers can reach 10,000 URLs per response. Spreading a whole page into one push() call
  // throws a RangeError past ~125k arguments, which would fail survey reset for good.
  test("collects more than 125k URLs from one page", async () => {
    const perResponse = 10_000;
    const responseCount = 13;
    vi.mocked(getSurvey).mockResolvedValue(surveyWith([{ id: "photo", type: "fileUpload" }]));
    vi.mocked(prisma.response.findMany)
      .mockReset()
      .mockResolvedValueOnce(
        Array.from({ length: responseCount }, (_, r) => ({
          id: `r${String(r)}`,
          createdAt: new Date(r),
          data: {
            photo: Array.from({ length: perResponse }, (_, i) =>
              scoped("photo", `f${String(r)}-${String(i)}--fid--abc.png`)
            ),
          },
        })) as never
      )
      .mockResolvedValue([] as never);

    const { fileUrls } = await collectSurveyResponseFileUrls(SURVEY_ID);

    expect(fileUrls).toHaveLength(perResponse * responseCount);
  });
});

describe("getSurveyFlatFileKeyReader", () => {
  const flatUploadUrl = `/storage/${WORKSPACE_ID}/private/photo--fid--abc.png`;

  beforeEach(() => vi.clearAllMocks());

  test("reads only the flat keys of File upload answers out of the rows it is given", async () => {
    vi.mocked(getSurvey).mockResolvedValue(
      surveyWith([
        { id: "sig", type: "signature" },
        { id: "upload", type: "fileUpload" },
      ])
    );

    const read = await getSurveyFlatFileKeyReader(SURVEY_ID);

    expect(
      read?.([
        { data: { sig: scoped("sig", "signature--fid--abc.png"), upload: [flatUploadUrl] } },
        { data: { upload: [scoped("upload", "doc--fid--abc.pdf")] } },
      ])
    ).toEqual([flatUploadUrl]);
    expect(prisma.response.findMany).not.toHaveBeenCalled();
  });

  test("is null when no File upload element can hold a flat key, or the survey is gone", async () => {
    vi.mocked(getSurvey).mockResolvedValueOnce(surveyWith([{ id: "sig", type: "signature" }]));
    await expect(getSurveyFlatFileKeyReader(SURVEY_ID)).resolves.toBeNull();

    vi.mocked(getSurvey).mockResolvedValueOnce(null);
    await expect(getSurveyFlatFileKeyReader(SURVEY_ID)).resolves.toBeNull();
  });
});
