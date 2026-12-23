import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { seedResponseFixture, seedResponses } from "@/integration/query-count-fixture";
import { resetDb } from "@/integration/reset-db";
import { openStandardExport } from "@/lib/response/standard-export";

/** `ROW_BATCH_SIZE` in `lib/response/standard-export.ts`. */
const ROW_BATCH = 1000;

/**
 * The export's batches filter with the survey it opened with, not a fresh read (ENG-3802), so a survey
 * deleted part of the way no longer stops them by being missing. Its responses go with it, and that does.
 */
describe("Standard export of a survey deleted while it runs", () => {
  beforeEach(async () => {
    await resetDb();
  });

  test("ends after the rows already read, and warns that the file is short", async () => {
    const fixture = await seedResponseFixture();
    const ids = await seedResponses(fixture, ROW_BATCH + 1);
    const warn = vi.spyOn(logger, "warn");
    const opened = await openStandardExport({ surveyId: fixture.surveyId });

    const read: string[] = [];
    for await (const batch of opened.rows()) {
      for (const row of batch) read.push(String(row["Response ID"]));
      await prisma.survey.deleteMany({ where: { id: fixture.surveyId } });
    }

    expect(read).toEqual(ids.slice(0, ROW_BATCH));
    expect(warn).toHaveBeenCalledWith(
      { component: "export", surveyId: fixture.surveyId, responseCount: ROW_BATCH + 1, written: ROW_BATCH },
      expect.stringContaining("different number of rows")
    );
  });
});
