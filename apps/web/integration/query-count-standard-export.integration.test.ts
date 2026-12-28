import { beforeEach, describe, expect, test, vi } from "vitest";
import { countQueriesCold, describeStatements, freezeMonotonicClock } from "@/integration/query-count";
import { seedResponseFixture, seedResponses } from "@/integration/query-count-fixture";
import { resetDb } from "@/integration/reset-db";
import { openStandardExport } from "@/lib/response/standard-export";

freezeMonotonicClock();

/**
 * The Standard export reads in batches, so its statements grow with the response count by design, but
 * only by a fixed amount per batch (ENG-3802). The budget below is today's cost, statement by statement;
 * a change to it is a decision, made here with the reason next to the number.
 *
 * Every response has a contact with attributes, a tag and a quota link, so each relation the row read
 * loads is in the count. Quotas are on, so the quota relation is read.
 */

vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsQuotasEnabled: async () => true,
}));

/** `ROW_BATCH_SIZE` and `ATTRIBUTE_BATCH_SIZE` in `lib/response/standard-export.ts`. */
const ROW_BATCH = 1000;
const ATTRIBUTE_BATCH = 5000;

/**
 * Opening the export, once:
 *  10  the survey (`getSurvey`: the survey, then its languages, triggers and their action classes,
 *      follow-ups, segment and the surveys sharing it, embedded data and its definitions)
 *   2  the fixed set of responses (`fixedSetOf`: those dated ahead of now, the newest up to now)
 *   1  the survey's organization
 *   4  billing, the organization, billing again for the quota entitlement, the response count
 *
 * TODO(ENG-8356): billing is read twice; once it is read once per request, lower this by one.
 */
const OPEN = 17;

/** One page of the attribute-key pass: the `contactAttributes` of up to 5,000 responses. */
const PER_ATTRIBUTE_FETCH = 1;

/**
 * One fetch of rows (`getResponses`): the responses, then one query per relation level (tags and the
 * tags themselves, the contact, its attributes and their keys, the quota links and the quotas).
 * Prisma runs the relation queries even when the batch is empty.
 */
const PER_ROW_FETCH = 8;

/**
 * A fetch that returned rows with contacts also reads whether the workspace still reaches them: its
 * contact directory and that directory's matching key. Read per batch on purpose, so a contact of a
 * directory the workspace left during a long export is shown as unavailable from then on.
 */
const PER_ROW_BATCH_WITH_CONTACTS = 2;

/** Fetches a batched read makes: a full last batch is followed by one more fetch that comes back empty. */
const fetchesFor = (rows: number, batch: number): number => Math.floor(rows / batch) + 1;

const budgetFor = (rows: number): number => {
  const nonEmptyRowBatches = Math.ceil(rows / ROW_BATCH);
  return (
    OPEN +
    fetchesFor(rows, ATTRIBUTE_BATCH) * PER_ATTRIBUTE_FETCH +
    fetchesFor(rows, ROW_BATCH) * PER_ROW_FETCH +
    nonEmptyRowBatches * PER_ROW_BATCH_WITH_CONTACTS
  );
};

const exportAll = async (surveyId: string): Promise<{ headers: string[]; ids: string[] }> => {
  const opened = await openStandardExport({ surveyId });
  const ids: string[] = [];
  for await (const batch of opened.rows()) {
    for (const row of batch) ids.push(String(row["Response ID"]));
  }
  return { headers: opened.headers, ids };
};

describe("Standard export query count", () => {
  beforeEach(async () => {
    await resetDb();
  });

  test.each([0, 1, 999, 1000, 1001, 5001])("%i responses stay within the per-batch budget", async (rows) => {
    const fixture = await seedResponseFixture();
    const ids = await seedResponses(fixture, rows);

    const measured = await countQueriesCold(() => exportAll(fixture.surveyId));

    expect(measured.result.ids).toEqual(ids);
    // The attribute-key pass found the contacts' keys (an empty export has none to find).
    expect(measured.result.headers.includes("person.plan")).toBe(rows > 0);
    expect(measured.count, describeStatements(measured.statements)).toBe(budgetFor(rows));
  });
});
