import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { InvalidInputError } from "@formbricks/types/errors";
import type { TBaseFilters } from "@formbricks/types/segment";
import {
  attributeFilter,
  insertKey,
  insertSegment,
  keyAuth,
  layout,
  remove,
  seed,
} from "@/app/api/v3/contact-attribute-keys/lib/__fixtures__/key-operations-integration";
import {
  createV3SurveyResponseFromRawInput,
  patchV3SurveyResponse,
} from "@/app/api/v3/surveys/lib/operations";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { clearProjectionScopeReady, setProjectionScopeReady } from "@/lib/authzed/scope-readiness";
import { createSegment, updateSegment } from "@/modules/ee/contacts/segments/lib/segments";

/**
 * ENG-7746: the in-use guard on a key delete (409 `contact_attribute_key_in_use`) against the segment writes
 * that don't go through the v3 segment operations: a v3 survey PATCH whose filters detach the survey from a
 * shared segment to a private one of its own, and the app's segment create (shared, and a survey's private
 * save) and update behind the internal routes. Each holds the keys its filters name `FOR KEY SHARE`
 * (`lockDirectoryAttributeKeys`), as the v3 segment write does (key-operations.delete.integration.test.ts):
 * the delete gets 409 or the write gets 422, never both commits.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

const instance = "/api/v3/surveys";
let sharedSegment = "";
let counter = 0;

beforeAll(async () => {
  await seed();
  sharedSegment = await insertSegment([], { title: "Shared for races" });
  await setProjectionScopeReady("survey", "integration");
}, 120_000);

afterAll(async () => {
  await clearProjectionScopeReady("survey");
});

beforeEach(() => {
  entitlement.contacts = true;
});

/** A draft app survey of workspace A on the private segment it was created with: a filter PATCH rewrites it. */
const surveyOnOwnSegment = async (): Promise<string> => {
  const created = await createV3SurveyResponseFromRawInput({
    body: {
      workspaceId: layout.workspaceA,
      name: `Race survey ${++counter}`,
      type: "app",
      blocks: [
        {
          id: "blockmain",
          name: "Main",
          elements: [{ id: "q1", type: "openText", headline: { "en-US": "Anything?" }, required: false }],
        },
      ],
    },
    authentication: sessionOf(layout.owner),
    requestId: "req",
    instance,
  });
  expect(created.status).toBe(201);
  return ((await created.json()) as { data: { id: string } }).data.id;
};

/** A draft app survey of workspace A, moved onto the shared segment so a filter PATCH detaches it. */
const surveyOnSharedSegment = async (): Promise<string> => {
  const surveyId = await surveyOnOwnSegment();
  await prisma.survey.update({ where: { id: surveyId }, data: { segmentId: sharedSegment } });
  return surveyId;
};

const patchFiltersWithKey = (surveyId: string, key: string) =>
  patchV3SurveyResponse({
    surveyId,
    body: { targeting: { filters: [attributeFilter(key)] } },
    authentication: sessionOf(layout.owner),
    requestId: "req",
    instance,
  }).then(outcomeOf);

/** An app write's outcome as its internal route answers it: a refused write is the 422 of `InvalidInputError`. */
const appOutcome = (write: Promise<unknown>) =>
  write.then(
    () => ({ status: 200 }),
    (error: unknown) => {
      if (error instanceof InvalidInputError) return { status: 422 };
      throw error;
    }
  );

type TWrite =
  | "survey detach"
  | "survey own filters"
  | "app shared create"
  | "app private save"
  | "app update";
const WRITES: TWrite[] = [
  "survey detach",
  "survey own filters",
  "app shared create",
  "app private save",
  "app update",
];

/** Prepares one write that adds `key` to a segment's filters, and starts it on `run()`. */
const prepareWrite = async (write: TWrite, key: string): Promise<() => Promise<{ status: number }>> => {
  const filters = [attributeFilter(key)] as TBaseFilters;
  switch (write) {
    case "survey detach": {
      const surveyId = await surveyOnSharedSegment();
      return () => patchFiltersWithKey(surveyId, key);
    }
    case "survey own filters": {
      const surveyId = await surveyOnOwnSegment();
      return () => patchFiltersWithKey(surveyId, key);
    }
    case "app shared create":
      return () =>
        appOutcome(
          createSegment(
            {
              workspaceId: layout.workspaceA,
              title: `App segment ${++counter}`,
              isPrivate: false,
              filters,
              surveyId: "",
            },
            { expectedDirectoryId: layout.directoryD }
          )
        );
    case "app private save": {
      const surveyId = await surveyOnSharedSegment();
      return () =>
        appOutcome(
          createSegment(
            {
              workspaceId: layout.workspaceA,
              title: surveyId,
              isPrivate: true,
              filters,
              surveyId,
            },
            { expectedDirectoryId: layout.directoryD }
          )
        );
    }
    case "app update": {
      const segmentId = await insertSegment([]);
      return () => appOutcome(updateSegment(segmentId, { filters }, { expectedFilters: [] }));
    }
  }
  throw new Error("Unhandled segment write", { cause: write satisfies never });
};

const segmentsNaming = (key: string) =>
  prisma.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM "Segment"
    WHERE "directoryId" = ${layout.directoryD}
      AND jsonb_path_exists("filters", 'strict $.** ? (@.type == "attribute" && @.contactAttributeKey == $key)'::jsonpath, jsonb_build_object('key', ${key}::text))
  `.then(([row]) => row.count);

describe("a key delete racing a segment write outside the v3 segment operations (ENG-7746)", () => {
  test.each(WRITES)(
    "a %s waits for a delete holding the key, then refuses the gone key",
    async (write) => {
      const key = await insertKey();
      const run = await prepareWrite(write, key.key);
      let outcome: Promise<{ status: number }> | undefined;

      // The delete holds the key before the write starts, and goes on only once the write waits on it.
      await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "ContactAttributeKey" WHERE "id" = ${key.id} FOR UPDATE`;
          outcome = run();
          // Without the key lock the write doesn't wait here: it commits a segment naming the key.
          await waitForBlockOn(tx);
          await tx.contactAttributeKey.delete({ where: { id: key.id } });
        },
        { timeout: 25_000, maxWait: 25_000 }
      );

      expect((await outcome)?.status).toBe(422);
      expect(await segmentsNaming(key.key)).toBe(0);
    },
    60_000
  );

  test.each(WRITES)(
    "a concurrent delete and %s never both commit",
    async (write) => {
      for (let round = 0; round < 5; round++) {
        const key = await insertKey();
        const run = await prepareWrite(write, key.key);

        const [writeOutcome, deleteOutcome] = await Promise.all([
          run(),
          remove(keyAuth("writeA"), layout.directoryD, key.id).then(outcomeOf),
        ]);

        // Whichever side commits, the other is refused; once the key is gone, no segment names it.
        const keyStillThere = (await prisma.contactAttributeKey.count({ where: { id: key.id } })) === 1;
        expect({
          deleteOutcome,
          writeStatus: writeOutcome.status,
          segmentsNamingGoneKey: keyStillThere ? 0 : await segmentsNaming(key.key),
        }).toEqual(
          keyStillThere
            ? {
                deleteOutcome: { status: 409, code: "contact_attribute_key_in_use" },
                writeStatus: 200,
                segmentsNamingGoneKey: 0,
              }
            : { deleteOutcome: { status: 204 }, writeStatus: 422, segmentsNamingGoneKey: 0 }
        );
      }
    },
    120_000
  );
});
