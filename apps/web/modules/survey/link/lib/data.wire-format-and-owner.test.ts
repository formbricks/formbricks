import "./__mocks__/data-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { TSurvey } from "@formbricks/types/surveys/types";
import { selectPublicSurveyEmbeddedDataLinks } from "@/lib/embedded-data/survey-fields";
import { transformPrismaSurvey } from "@/modules/survey/lib/utils";
import { getSurveyOwnerId, getSurveyWithMetadata } from "./data";

/**
 * ENG-1838. The link-survey page renders through a bundled `packages/surveys`, so this payload is
 * never version-skewed the way an embedded SDK bundle is — but the shape is still a contract the
 * renderer's recall and logic engines read. ENG-2404 dropped the two columns it came from, so
 * `variables` / `hiddenFields` are now derived from the Embedded Data rows by `transformPrismaSurvey`
 * (mocked in `__mocks__/data-setup.ts`) — which makes the rows in the select the whole contract.
 */
describe("legacy Embedded Data shape on the wire (ENG-1838)", () => {
  test("the link-survey query asks for the rows the legacy keys are derived from", async () => {
    vi.mocked(prisma.survey.findUnique).mockResolvedValue({ id: "survey-1" } as never);
    vi.mocked(transformPrismaSurvey).mockReturnValue({ id: "survey-1" } as never);

    await getSurveyWithMetadata("survey-1");

    const [call] = vi.mocked(prisma.survey.findUnique).mock.calls;
    const select = (call[0] as { select: Record<string, unknown> }).select;

    expect(select.embeddedDataLinks).toEqual(selectPublicSurveyEmbeddedDataLinks);
  });

  test("transformPrismaSurvey derives both legacy keys from those rows", async () => {
    const actual = await vi.importActual<typeof import("@/modules/survey/lib/utils")>(
      "@/modules/survey/lib/utils"
    );
    const survey = actual.transformPrismaSurvey<TSurvey>({
      id: "survey-1",
      embeddedDataLinks: [
        {
          storageKey: "plan",
          embeddedData: {
            key: null,
            name: "plan",
            source: "ingested",
            dataType: "string",
            defaultValue: null,
            locked: false,
          },
        },
      ],
    });

    expect(survey.variables).toEqual([]);
    expect(survey.hiddenFields).toEqual({ enabled: true, fieldIds: ["plan"] });
  });
});

// The owner carries the rate limits on the emails a survey's public page sends (ENG-3823).
describe("getSurveyOwnerId", () => {
  test("reads only the owner, so it never joins the survey the public page loads", async () => {
    vi.mocked(prisma.survey.findUnique).mockResolvedValue({ ownerId: "owner-1" } as never);

    await expect(getSurveyOwnerId("survey-1")).resolves.toBe("owner-1");
    expect(prisma.survey.findUnique).toHaveBeenCalledWith({
      where: { id: "survey-1" },
      select: { ownerId: true },
    });
  });

  test("is null for a survey without an owner or one that is gone", async () => {
    vi.mocked(prisma.survey.findUnique).mockResolvedValueOnce({ ownerId: null } as never);
    await expect(getSurveyOwnerId("survey-1")).resolves.toBeNull();

    vi.mocked(prisma.survey.findUnique).mockResolvedValueOnce(null);
    await expect(getSurveyOwnerId("missing")).resolves.toBeNull();
  });

  test("turns a Prisma error into a DatabaseError and rethrows anything else", async () => {
    vi.mocked(prisma.survey.findUnique).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Database error", { code: "P2025", clientVersion: "5.0.0" })
    );
    await expect(getSurveyOwnerId("survey-1")).rejects.toBeInstanceOf(DatabaseError);

    const other = new Error("boom");
    vi.mocked(prisma.survey.findUnique).mockRejectedValueOnce(other);
    await expect(getSurveyOwnerId("survey-1")).rejects.toBe(other);
  });
});
