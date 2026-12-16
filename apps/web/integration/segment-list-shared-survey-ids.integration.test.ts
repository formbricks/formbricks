import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { requireV3ContactDirectoryContents } from "@/app/api/v3/lib/contact-directory-contents";
import { listV3Segments } from "@/app/api/v3/segments/lib/operations";
import {
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import { buildVisibleSurveyWhere } from "@/lib/survey/visibility/predicate";

/**
 * GET /api/v3/contact-directories/{id}/segments against real Postgres, for a segment shared by two workspaces of one directory
 * (decision 24). The list takes out survey ids the caller may not see (ENG-3282), but must keep ids of
 * the other workspace's surveys: the editor shows those as "Survey in another workspace", and a save
 * keeps only what the editor sent back, so taking them out here made any edit from the second workspace
 * drop the first workspace's survey from the filter.
 *
 * The directory gate is stubbed to a caller who reads only the given workspace (the real gate is proven
 * by `contact-directories/lib/contents.integration.test.ts`); survey visibility is the real predicate
 * for an API key, which sees no restricted survey.
 */

let organizationId: string;

vi.mock("@/app/api/v3/lib/contact-directory-contents", () => ({
  requireV3ContactDirectoryContents: vi.fn(),
}));
vi.mock("@/app/api/v3/surveys/visibility-context", () => ({
  resolveV3VisibleSurveyWhere: async () => buildVisibleSurveyWhere({ enforced: true, kind: "apiKey" }),
}));

let workspaceA: string;
let workspaceB: string;
let workspaceC: string;
let directoryD: string;
const surveys = { a: "", b: "", bRestricted: "", c: "" };

const createSurvey = async (workspaceId: string, extra: Record<string, unknown> = {}) =>
  (
    await prisma.survey.create({
      data: { name: "Survey", type: "app", status: "inProgress", workspaceId, ...extra },
      select: { id: true },
    })
  ).id;

/** The part of a listed segment these tests read: a survey filter's ids. */
type TSegmentRow = { filters: { resource: { value: { surveyIds: string[] } } }[] };

const listFrom = async (workspaceId: string): Promise<TSegmentRow[]> => {
  vi.mocked(requireV3ContactDirectoryContents).mockResolvedValue({
    contactDirectoryId: directoryD,
    organizationId,
    matchingKey: "email",
    workspaceIds: [workspaceId],
  });
  const response = await listV3Segments({
    contactDirectoryId: directoryD,
    searchParams: new URLSearchParams(),
    authentication: null,
    requestId: "req_1",
    instance: "/api/v3/segments",
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { data: TSegmentRow[] };
  return body.data;
};

beforeEach(async () => {
  await resetDb();
  organizationId = (await prisma.organization.create({ data: { name: "Shared filter Org" } })).id;
  ({ workspaceId: workspaceA, directoryId: directoryD } = await createWorkspaceWithContactDirectory(
    organizationId,
    "A"
  ));
  workspaceB = await createWorkspaceOnContactDirectory(organizationId, directoryD, "B");
  ({ workspaceId: workspaceC } = await createWorkspaceWithContactDirectory(organizationId, "C"));
  const owner = await prisma.user.create({ data: { name: "Owner", email: "owner@shared-filter.test" } });

  surveys.a = await createSurvey(workspaceA);
  surveys.b = await createSurvey(workspaceB);
  surveys.bRestricted = await createSurvey(workspaceB, { visibility: "restricted", ownerId: owner.id });
  surveys.c = await createSurvey(workspaceC);

  // Made in A, naming one survey of each kind. Inserted directly: creating it through the service
  // would refuse the surveys of B and C, which is not what this test is about.
  await prisma.segment.create({
    data: {
      title: "Shared",
      isPrivate: false,
      workspaceId: workspaceA,
      directoryId: directoryD,
      filters: [
        {
          id: "clfilter00000000000000001",
          connector: null,
          resource: {
            id: "clresrc000000000000000001",
            root: { type: "surveyInteraction" },
            qualifier: { operator: "haveSeen" },
            value: {
              surveyScope: "specific",
              surveyIds: [surveys.a, surveys.b, surveys.bRestricted, surveys.c],
              within: { amount: 1, unit: "months" },
            },
          },
        },
      ],
    },
  });
});

describe("survey ids in a shared segment's filters, listed by a reader of the other workspace only", () => {
  test("keep the other workspace's survey, drop a hidden own survey and another directory's", async () => {
    const [segment] = await listFrom(workspaceB);

    expect([...segment.filters[0].resource.value.surveyIds].sort((a, b) => a.localeCompare(b))).toEqual(
      [surveys.a, surveys.b].sort((a, b) => a.localeCompare(b))
    );
  });
});
