import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { getSurvey } from "@/lib/survey/service";
import { getSurveyFlatFileKeyReader } from "./survey-response-files";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({ prisma: { response: { findMany: vi.fn() } } }));
vi.mock("@/lib/survey/service", () => ({ getSurvey: vi.fn() }));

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
