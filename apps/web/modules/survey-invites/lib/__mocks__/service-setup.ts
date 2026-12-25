import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, vi } from "vitest";
import { mockDeep } from "vitest-mock-extended";
import type { Prisma } from "@formbricks/database/prisma";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import type { TSurveyInviteContactRef } from "../contacts";
import {
  type TCreateSurveyInviteRow,
  type TCreateSurveyInvitesInput,
  type TSurveyInviteRecord,
  type TSurveyInviteSurvey,
} from "../service";

/**
 * Making and reading survey invites (spec 5.1, 5.2; ADR 0075). The rows a create leaves, the unique rule on
 * (survey, external reference) and a concurrent create are proven against PostgreSQL in
 * `invites.integration.test.ts`; the suites on this setup prove the decisions: the refusals and their order, each row's
 * checks, a known reference returning its invite, and what is handed to the insert.
 */

const { mockGetIsContactsEnabled, mockResolveSurveyInviteContacts } = vi.hoisted(() => ({
  mockGetIsContactsEnabled: vi.fn(),
  mockResolveSurveyInviteContacts: vi.fn(),
}));

vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  ENCRYPTION_KEY: "a".repeat(64),
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsContactsEnabled: mockGetIsContactsEnabled }));
vi.mock("../contacts", () => ({ resolveSurveyInviteContacts: mockResolveSurveyInviteContacts }));
// vitestSetup fakes `createHash` with a constant; the insert matches its rows back by token hash.
vi.unmock("crypto");
vi.unmock("node:crypto");

export const NOW = new Date("2026-12-04T12:00:00.000Z");
export const LATER = new Date("2026-12-31T00:00:00.000Z");

export const ingested = (
  name: string,
  overrides: Partial<TLinkedEmbeddedField["field"]> = {}
): TLinkedEmbeddedField => ({
  field: {
    key: null,
    name,
    source: "ingested",
    dataType: "string",
    defaultValue: null,
    locked: false,
    ...overrides,
  },
  link: { storageKey: name },
});

export const survey = (overrides: Partial<TSurveyInviteSurvey> = {}): TSurveyInviteSurvey => ({
  id: "survey1",
  workspaceId: "workspace1",
  type: "link",
  archived: false,
  embeddedFields: [ingested("plan"), ingested("region", { locked: true })],
  elementIds: new Set(["q1"]),
  surveyLinkId: "surveyLink1",
  ...overrides,
});

export const input = (
  rows: TCreateSurveyInviteRow[],
  overrides: Partial<TCreateSurveyInvitesInput> = {}
): TCreateSurveyInvitesInput => ({
  survey: survey(),
  organizationId: "org1",
  distributionId: "link1",
  rows,
  onContactNotFound: "reject",
  source: "api",
  now: NOW,
  ...overrides,
});

export const record = (overrides: Partial<TSurveyInviteRecord> = {}): TSurveyInviteRecord => ({
  id: "invite1",
  surveyId: "survey1",
  tokenEncrypted: "encrypted",
  embeddedData: {},
  contactId: null,
  externalReference: null,
  expiresAt: null,
  openedAt: null,
  startedAt: null,
  completedAt: null,
  revokedAt: null,
  status: "created",
  distributionId: "link1",
  source: "api",
  workflowId: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

/** The directory: contacts the lookup finds, by how a row names them. */
export const directory = (found: Record<string, string>) => {
  mockResolveSurveyInviteContacts.mockResolvedValue(
    (ref: TSurveyInviteContactRef) => found[Object.values(ref)[0]] ?? null
  );
};

/** The transaction client: the insert echoes each row back with an ID; `skip` lists references it skips. */
export const tx = {
  surveyInvite: { createManyAndReturn: vi.fn(), findMany: vi.fn() },
  // The survey and its Link, read again under their locks.
  $queryRaw: vi.fn(),
};

const client = mockDeep<Prisma.TransactionClient>(tx);

export const insertEchoing = (skip: string[] = []) => {
  tx.surveyInvite.createManyAndReturn.mockImplementation(
    ({ data }: { data: (Partial<TSurveyInviteRecord> & { tokenHash: string })[] }) =>
      Promise.resolve(
        data
          .filter((row) => !skip.includes(row.externalReference ?? ""))
          .map((row, i) => ({ ...record(), ...row, id: `new${i}` }))
      )
  );
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetIsContactsEnabled.mockResolvedValue(true);
  prisma.distribution.findFirst.mockResolvedValue({ id: "link1", type: "link", status: "active" } as never);
  directory({});
  prisma.surveyInvite.findMany.mockResolvedValue([]);
  prisma.$transaction.mockImplementation((callback) => callback(client));
  tx.surveyInvite.findMany.mockResolvedValue([]);
  tx.$queryRaw.mockResolvedValue([{ type: "link", archivedAt: null, status: "active" }]);
  insertEchoing();
});

export { mockGetIsContactsEnabled };
