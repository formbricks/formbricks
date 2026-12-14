import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import {
  AUTHZED_OUTBOX_MAX_PERMANENT_FAILURES,
  AUTHZED_OUTBOX_MAX_RETRY_DELAY_MS,
  claimAuthzedOutboxEvents,
  getAuthzedOutboxStatus,
  hasStaleAuthzedRevocation,
  hasUnclaimedAuthzedOutboxEvent,
  markAuthzedOutboxEventsDelivered,
  markAuthzedOutboxEventsFailed,
} from "@/lib/authzed/outbox-repository";
import { AUTHZED_OUTBOX_SAFETY_NET_UNCLAIMED_MS } from "@/lib/authzed/outbox-safety-net";

beforeEach(async () => {
  await resetDb();
});

type TReleaseState = Readonly<{ availableAt: Date; deadLetteredAt: Date | null; permanentFailures: number }>;

const insertClaimedEvent = async (
  id: string,
  overrides: Readonly<{
    attempts?: number;
    isRevocation?: boolean;
    permanentFailures?: number;
    processedAt?: Date;
  }> = {}
): Promise<void> => {
  await prisma.$executeRaw`
    INSERT INTO "AuthzedProjectionOutbox"
      ("id", "targetType", "primaryId", "isRevocation", "attempts", "permanentFailures", "processedAt",
       "leaseOwner", "updatedAt")
    VALUES (
      ${id}, 'membership', 'organization-id', ${overrides.isRevocation ?? false},
      ${overrides.attempts ?? 1}, ${overrides.permanentFailures ?? 0}, ${overrides.processedAt ?? null},
      'lease', NOW()
    )
  `;
};

/** Releasing clears the lease, so the next failure has to be preceded by a fresh claim. */
const reclaim = (id: string): Promise<unknown> =>
  prisma.$executeRaw`UPDATE "AuthzedProjectionOutbox" SET "leaseOwner" = 'lease' WHERE "id" = ${id}`;

const releaseState = async (id: string): Promise<TReleaseState> => {
  const [row] = await prisma.$queryRaw<TReleaseState[]>`
    SELECT "availableAt", "deadLetteredAt", "permanentFailures"
    FROM "AuthzedProjectionOutbox" WHERE "id" = ${id}
  `;
  return row;
};

describe("AuthZed projection outbox claim", () => {
  // self-hosting-config.md: a new outbox type must not dead-letter on old workers. A target type this
  // release doesn't know is left exactly as it was, for a worker of the release that wrote it.
  test("claims the types this release knows and leaves an unknown one untouched for a newer worker", async () => {
    await prisma.authzedProjectionOutbox.createMany({
      data: [
        { id: "known", targetType: "membership", primaryId: "p1", isRevocation: true },
        { id: "newer", targetType: "a_type_from_a_newer_release", primaryId: "p2", isRevocation: true },
      ],
    });

    const claimed = await claimAuthzedOutboxEvents("lease");

    expect(claimed.map(({ id }) => id)).toEqual(["known"]);
    const newer = await prisma.authzedProjectionOutbox.findUniqueOrThrow({ where: { id: "newer" } });
    expect(newer).toMatchObject({
      attempts: 0,
      leaseOwner: null,
      leasedAt: null,
      deadLetteredAt: null,
      processedAt: null,
      lastErrorCode: null,
    });
  });
});

/**
 * A target type this release doesn't know: written by a newer release's trigger during a rolling upgrade
 * or after a rollback, or hand-inserted. This release neither delivers it nor reads the relationships it
 * projects, so it must not fail this release closed; it is surfaced instead.
 */
describe("AuthZed projection outbox: a target type this release doesn't know", () => {
  const twoMinutesAgo = () => new Date(Date.now() - 120_000);

  test("an overdue revocation of it doesn't arm the freshness guard, one of a known type does", async () => {
    await prisma.authzedProjectionOutbox.create({
      data: {
        targetType: "a_type_from_a_newer_release",
        primaryId: "p1",
        isRevocation: true,
        createdAt: twoMinutesAgo(),
        availableAt: twoMinutesAgo(),
      },
    });
    await expect(hasStaleAuthzedRevocation()).resolves.toBe(false);

    await prisma.authzedProjectionOutbox.create({
      data: {
        targetType: "membership",
        primaryId: "p2",
        isRevocation: true,
        createdAt: twoMinutesAgo(),
        availableAt: twoMinutesAgo(),
      },
    });
    await expect(hasStaleAuthzedRevocation()).resolves.toBe(true);
  });

  test("a dead-lettered revocation of it doesn't arm the guard either", async () => {
    await prisma.authzedProjectionOutbox.create({
      data: {
        targetType: "a_type_from_a_newer_release",
        primaryId: "p1",
        isRevocation: true,
        deadLetteredAt: new Date(),
      },
    });
    await expect(hasStaleAuthzedRevocation()).resolves.toBe(false);
  });

  test("is counted on its own in the outbox status, never as pending, overdue or dead-lettered", async () => {
    await prisma.authzedProjectionOutbox.createMany({
      data: [
        {
          targetType: "a_type_from_a_newer_release",
          primaryId: "p1",
          isRevocation: true,
          createdAt: twoMinutesAgo(),
        },
        { targetType: "corrupt type", primaryId: "p2", isRevocation: false },
      ],
    });

    await expect(getAuthzedOutboxStatus()).resolves.toMatchObject({
      unknownType: 2,
      pending: 0,
      deadLettered: 0,
      overdueRevocations: 0,
      revocationsPastCritical: 0,
      revocationsPastWarning: 0,
      oldestPendingAgeSeconds: null,
    });
  });

  test("doesn't make the safety net think delivery stopped", async () => {
    await prisma.authzedProjectionOutbox.create({
      data: { targetType: "a_type_from_a_newer_release", primaryId: "p1", availableAt: twoMinutesAgo() },
    });
    await expect(hasUnclaimedAuthzedOutboxEvent(60_000)).resolves.toBe(false);
  });
});

describe("AuthZed projection outbox failure release", () => {
  test("dead-letters only after enough failures attributable to one event", async () => {
    await insertClaimedEvent("solo", { permanentFailures: AUTHZED_OUTBOX_MAX_PERMANENT_FAILURES - 2 });

    await expect(
      markAuthzedOutboxEventsFailed("lease", ["solo"], "authzed_invalid_request", {
        attributable: true,
        retryable: false,
      })
    ).resolves.toBe(0);
    expect((await releaseState("solo")).permanentFailures).toBe(AUTHZED_OUTBOX_MAX_PERMANENT_FAILURES - 1);

    await reclaim("solo");
    await expect(
      markAuthzedOutboxEventsFailed("lease", ["solo"], "authzed_invalid_request", {
        attributable: true,
        retryable: false,
      })
    ).resolves.toBe(1);
    expect((await releaseState("solo")).deadLetteredAt).toBeInstanceOf(Date);
  });

  test("never dead-letters a retryable failure, however long the outage runs", async () => {
    // The reported failure mode: SpiceDB down for an hour dead-letters two hundred healthy events, and
    // a dead-lettered revocation denies every enforced check until an operator replays it by hand.
    await insertClaimedEvent("outage", { attempts: 60, permanentFailures: 0 });

    for (let attempt = 0; attempt < AUTHZED_OUTBOX_MAX_PERMANENT_FAILURES + 5; attempt++) {
      await reclaim("outage");
      await expect(
        markAuthzedOutboxEventsFailed("lease", ["outage"], "authzed_unavailable", {
          attributable: true,
          retryable: true,
        })
      ).resolves.toBe(0);
    }

    expect(await releaseState("outage")).toMatchObject({ deadLetteredAt: null, permanentFailures: 0 });
  });

  test("never dead-letters an event a group failure could not attribute", async () => {
    await insertClaimedEvent("bystander", { permanentFailures: AUTHZED_OUTBOX_MAX_PERMANENT_FAILURES - 1 });

    await expect(
      markAuthzedOutboxEventsFailed("lease", ["bystander", "other"], "authzed_projection_invalid_source", {
        attributable: false,
        retryable: false,
      })
    ).resolves.toBe(0);

    expect(await releaseState("bystander")).toMatchObject({
      deadLetteredAt: null,
      permanentFailures: AUTHZED_OUTBOX_MAX_PERMANENT_FAILURES - 1,
    });
  });

  test("never clears an existing dead letter even if a lease invariant is violated", async () => {
    await insertClaimedEvent("dead-letter", {
      permanentFailures: AUTHZED_OUTBOX_MAX_PERMANENT_FAILURES - 1,
    });
    await markAuthzedOutboxEventsFailed("lease", ["dead-letter"], "authzed_invalid_request", {
      attributable: true,
      retryable: false,
    });

    await reclaim("dead-letter");
    await expect(
      markAuthzedOutboxEventsFailed("lease", ["dead-letter"], "authzed_unavailable", {
        attributable: false,
        retryable: true,
      })
    ).resolves.toBe(0);
    expect((await releaseState("dead-letter")).deadLetteredAt).toBeInstanceOf(Date);
  });

  test("backs off further for a later attempt and stops growing at the ceiling", async () => {
    await Promise.all([
      insertClaimedEvent("early", { attempts: 3 }),
      insertClaimedEvent("late", { attempts: 40 }),
    ]);

    await markAuthzedOutboxEventsFailed("lease", ["early", "late"], "authzed_unavailable", {
      attributable: false,
      retryable: true,
    });

    const [early, late] = await Promise.all([releaseState("early"), releaseState("late")]);
    expect(early.availableAt.getTime()).toBeLessThan(late.availableAt.getTime());
    // Capped rather than overflowed: 2 ^ 40 milliseconds is thirty-five thousand years.
    const cappedDelayMs = late.availableAt.getTime() - Date.now();
    expect(cappedDelayMs).toBeGreaterThanOrEqual(AUTHZED_OUTBOX_MAX_RETRY_DELAY_MS - 5_000);
    expect(cappedDelayMs).toBeLessThanOrEqual(AUTHZED_OUTBOX_MAX_RETRY_DELAY_MS + 5_000);
  });

  test("leaves an event released by a lease it no longer owns untouched", async () => {
    await insertClaimedEvent("stolen");
    await prisma.$executeRaw`UPDATE "AuthzedProjectionOutbox" SET "leaseOwner" = 'other' WHERE "id" = 'stolen'`;

    await expect(
      markAuthzedOutboxEventsFailed("lease", ["stolen"], "authzed_internal", {
        attributable: true,
        retryable: false,
      })
    ).resolves.toBe(0);

    expect((await releaseState("stolen")).permanentFailures).toBe(0);
  });
});

describe("AuthZed projection freshness guard", () => {
  test("stays disarmed for a grant that has been pending far past the window", async () => {
    // The whole point of the classifier: a bulk invite acceptance must not deny the deployment.
    await insertClaimedEvent("aged-grant", { isRevocation: false });
    await prisma.$executeRaw`UPDATE "AuthzedProjectionOutbox" SET "createdAt" = NOW() - INTERVAL '1 hour' WHERE "id" = 'aged-grant'`;

    await expect(hasStaleAuthzedRevocation()).resolves.toBe(false);
  });

  test("stays disarmed for a revocation that was actually delivered", async () => {
    // Delivered rows are retained for seven days, so a healthy deployment permanently holds thousands
    // of processed revocations far older than the window. Dropping `processedAt IS NULL` from either
    // EXISTS would therefore deny the whole deployment forever, and nothing else in the suite writes a
    // delivered row to notice.
    await insertClaimedEvent("delivered-revocation", { isRevocation: true, processedAt: new Date() });
    await prisma.$executeRaw`UPDATE "AuthzedProjectionOutbox" SET "createdAt" = NOW() - INTERVAL '1 hour' WHERE "id" = 'delivered-revocation'`;

    await expect(hasStaleAuthzedRevocation()).resolves.toBe(false);
  });

  test("arms for an overdue revocation and for a dead-lettered one of any age", async () => {
    await insertClaimedEvent("aged-revocation", { isRevocation: true });
    await prisma.$executeRaw`UPDATE "AuthzedProjectionOutbox" SET "createdAt" = NOW() - INTERVAL '1 hour' WHERE "id" = 'aged-revocation'`;
    await expect(hasStaleAuthzedRevocation()).resolves.toBe(true);

    await prisma.$executeRaw`TRUNCATE "AuthzedProjectionOutbox"`;
    await insertClaimedEvent("fresh-dead-letter", { isRevocation: true });
    await prisma.$executeRaw`UPDATE "AuthzedProjectionOutbox" SET "deadLetteredAt" = NOW() WHERE "id" = 'fresh-dead-letter'`;
    // No age bound on dead letters is deliberate: an old one is more dangerous than a fresh one.
    await expect(hasStaleAuthzedRevocation()).resolves.toBe(true);
  });
});

describe("AuthZed projection outbox safety-net probe", () => {
  const unclaimed = () => hasUnclaimedAuthzedOutboxEvent(AUTHZED_OUTBOX_SAFETY_NET_UNCLAIMED_MS);
  const setRow = (id: string, assignments: string): Promise<unknown> =>
    prisma.$executeRawUnsafe(`UPDATE "AuthzedProjectionOutbox" SET ${assignments} WHERE "id" = $1`, id);

  test("fires for an event left claimable past the threshold, and for one whose lease expired", async () => {
    await insertClaimedEvent("stalled");
    await setRow("stalled", `"availableAt" = NOW() - INTERVAL '1 minute'`);
    await expect(unclaimed()).resolves.toBe(true);

    // A worker that died mid-delivery leaves an expired lease: that event is claimable again.
    await setRow("stalled", `"leaseExpiresAt" = NOW() - INTERVAL '1 second'`);
    await expect(unclaimed()).resolves.toBe(true);
  });

  test("stays quiet for work the delivery job is still handling or must not retry yet", async () => {
    // Just enqueued: the five-second job has not had its turn.
    await insertClaimedEvent("fresh");
    await expect(unclaimed()).resolves.toBe(false);

    // Held by a live lease: another process is delivering it right now.
    await setRow(
      "fresh",
      `"availableAt" = NOW() - INTERVAL '1 minute', "leaseExpiresAt" = NOW() + INTERVAL '1 minute'`
    );
    await expect(unclaimed()).resolves.toBe(false);

    // Backing off after a failure: the safety net must not retry SpiceDB faster than the backoff.
    await setRow("fresh", `"leaseExpiresAt" = NULL, "availableAt" = NOW() + INTERVAL '1 minute'`);
    await expect(unclaimed()).resolves.toBe(false);

    // Dead letters and delivered history are never claimable.
    await setRow("fresh", `"availableAt" = NOW() - INTERVAL '1 hour', "deadLetteredAt" = NOW()`);
    await expect(unclaimed()).resolves.toBe(false);
    await setRow("fresh", `"deadLetteredAt" = NULL, "processedAt" = NOW()`);
    await expect(unclaimed()).resolves.toBe(false);
  });

  test("clears the fail-closed guard once a backlog past the 60-second window is delivered", async () => {
    // formbricks#9697: revocations pending for hours after the delivery job stopped. The guard must
    // deny while they are pending and release on its own once delivery claims and settles them.
    await insertClaimedEvent("overdue-revocation", { isRevocation: true });
    await setRow(
      "overdue-revocation",
      `"leaseOwner" = NULL, "createdAt" = NOW() - INTERVAL '6 hours', "availableAt" = NOW() - INTERVAL '6 hours'`
    );
    await expect(hasStaleAuthzedRevocation()).resolves.toBe(true);
    await expect(unclaimed()).resolves.toBe(true);

    const claimed = await claimAuthzedOutboxEvents("safety-net");
    expect(claimed.map(({ id }) => id)).toEqual(["overdue-revocation"]);
    // Claimed and leased: a second replica's probe now leaves it alone.
    await expect(unclaimed()).resolves.toBe(false);

    await markAuthzedOutboxEventsDelivered("safety-net", ["overdue-revocation"]);
    await expect(hasStaleAuthzedRevocation()).resolves.toBe(false);
    await expect(unclaimed()).resolves.toBe(false);
  });
});
