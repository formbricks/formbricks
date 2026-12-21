import { beforeEach, describe, expect, test } from "vitest";
import { countQueriesCold, explainCounts } from "@/integration/query-count";
import { seedResponseFixture, seedResponses } from "@/integration/query-count-fixture";
import { resetDb } from "@/integration/reset-db";
import { getResponses } from "@/lib/response/response-reads";

/**
 * The response list must not read per row (ENG-3802): a page of 50 responses costs the same statements
 * as a page of 5. Measured with the options the app's results page and its internal API pass, the
 * richest read of the list.
 */

const readPage = (surveyId: string) =>
  getResponses(surveyId, 100, 0, undefined, undefined, {
    withNotShown: true,
    withContactAvailability: true,
    withInviteId: true,
  });

describe("response list query count", () => {
  beforeEach(async () => {
    await resetDb();
  });

  test("is the same for 5 and 50 responses on one page", async () => {
    const small = await seedResponseFixture();
    const smallIds = await seedResponses(small, 5, { prefix: "s" });
    const large = await seedResponseFixture();
    const largeIds = await seedResponses(large, 50, { prefix: "l" });

    const five = await countQueriesCold(() => readPage(small.surveyId));
    const fifty = await countQueriesCold(() => readPage(large.surveyId));

    expect(five.result.map((response) => response.id)).toEqual(smallIds);
    expect(fifty.result.map((response) => response.id)).toEqual(largeIds);
    // The related records were read, not skipped: every row has its tag, quota and contact.
    expect(fifty.result.every((response) => response.tags.length === 1)).toBe(true);
    expect(fifty.result.every((response) => response.quotas?.length === 1)).toBe(true);
    expect(fifty.result.every((response) => response.contact !== null)).toBe(true);
    expect(five.count).toBeGreaterThan(0);
    expect(fifty.count, explainCounts("response list", { five, fifty })).toBe(five.count);
  });
});
