import {
  LATER,
  NOW,
  directory,
  ingested,
  input,
  mockGetIsContactsEnabled,
  record,
  survey,
} from "./__mocks__/service-setup";
import { prisma } from "@/lib/__mocks__/database";
import { describe, expect, test } from "vitest";
import { expiryProblem } from "./row-checks";
import {
  type TCreateSurveyInviteRow,
  type TCreateSurveyInvitesInput,
  getSurveyInviteSurvey,
  planSurveyInvites,
} from "./service";

const issuesOf = async (
  rows: TCreateSurveyInviteRow[],
  overrides: Partial<TCreateSurveyInvitesInput> = {}
) => {
  const result = await planSurveyInvites(input(rows, overrides));
  if (result.ok || result.reason !== "invalid_rows")
    throw new Error(`expected invalid_rows, got ${JSON.stringify(result)}`);
  return result.issues;
};

describe("getSurveyInviteSurvey", () => {
  test("a survey that doesn't exist, or isn't in the given workspace, is null", async () => {
    prisma.survey.findFirst.mockResolvedValue(null);

    expect(await getSurveyInviteSurvey("survey1", "workspace1")).toBeNull();
    expect(prisma.survey.findFirst.mock.calls[0][0]?.where).toEqual({
      id: "survey1",
      workspaceId: "workspace1",
    });
  });

  test("without a workspace the survey is read unscoped, for the API to authorize its own workspace", async () => {
    prisma.survey.findFirst.mockResolvedValue(null);

    await getSurveyInviteSurvey("survey1");

    expect(prisma.survey.findFirst.mock.calls[0][0]?.where).toEqual({ id: "survey1" });
  });

  test("hands out whether it is archived, its Embedded Data fields and its question ids", async () => {
    const field = ingested("plan").field;
    prisma.survey.findFirst.mockResolvedValue({
      id: "survey1",
      workspaceId: "workspace1",
      type: "link",
      archivedAt: NOW,
      blocks: [
        { id: "b1", elements: [{ id: "q1" }, { id: "q2" }] },
        { id: "b2", elements: [{ id: "q3" }] },
      ],
      embeddedDataLinks: [{ storageKey: "plan", embeddedData: field }],
      distributions: [{ id: "surveyLink1" }],
    } as never);

    expect(await getSurveyInviteSurvey("survey1")).toEqual({
      id: "survey1",
      workspaceId: "workspace1",
      type: "link",
      archived: true,
      embeddedFields: [{ field, link: { storageKey: "plan" } }],
      elementIds: new Set(["q1", "q2", "q3"]),
      surveyLinkId: "surveyLink1",
    });
  });
});

describe("planSurveyInvites: the Link the invites belong to (ADR 0116)", () => {
  test.each(["qr_code", "social_post", "website_embed", "email_embed"])(
    "a %s distribution holds no invites",
    async (type) => {
      prisma.distribution.findFirst.mockResolvedValue({ id: "link1", type, status: "active" } as never);

      expect(await planSurveyInvites(input([{}]))).toEqual({ ok: false, reason: "distribution_not_link" });
    }
  );

  test("a distribution of another survey, or none at all, is refused, looked up on this survey only", async () => {
    prisma.distribution.findFirst.mockResolvedValue(null);

    expect(await planSurveyInvites(input([{}]))).toEqual({ ok: false, reason: "distribution_not_found" });
    expect(prisma.distribution.findFirst.mock.calls[0][0]?.where).toEqual({
      id: "link1",
      surveyId: "survey1",
    });
  });

  test("an archived Link is refused; a draft, active or paused one takes invites", async () => {
    prisma.distribution.findFirst.mockResolvedValue({
      id: "link1",
      type: "link",
      status: "archived",
    } as never);
    expect(await planSurveyInvites(input([{}]))).toEqual({ ok: false, reason: "distribution_archived" });

    for (const status of ["draft", "active", "paused"]) {
      prisma.distribution.findFirst.mockResolvedValue({ id: "link1", type: "link", status } as never);
      expect(await planSurveyInvites(input([{}]))).toMatchObject({ ok: true, distributionId: "link1" });
    }
  });

  test("the Link is checked after the survey and before the contacts licence", async () => {
    prisma.distribution.findFirst.mockResolvedValue(null);
    mockGetIsContactsEnabled.mockResolvedValue(false);

    expect(await planSurveyInvites(input([{}], { survey: survey({ archived: true }) }))).toEqual({
      ok: false,
      reason: "survey_archived",
    });
    expect(await planSurveyInvites(input([{ contact: { email: "ada@example.com" } }]))).toEqual({
      ok: false,
      reason: "distribution_not_found",
    });
  });

  test("a call that names no distribution (a Create invite step saved before them) goes to the Survey link", async () => {
    prisma.distribution.findFirst.mockResolvedValue({
      id: "surveyLink1",
      type: "link",
      status: "active",
    } as never);

    expect(await planSurveyInvites(input([{}], { distributionId: null }))).toMatchObject({
      ok: true,
      distributionId: "surveyLink1",
    });
    expect(prisma.distribution.findFirst.mock.calls[0][0]?.where).toEqual({
      id: "surveyLink1",
      surveyId: "survey1",
    });
  });

  test("a reference whose invite is on another Link of the survey is refused on its row", async () => {
    prisma.surveyInvite.findMany.mockResolvedValue([
      record({ externalReference: "order-1", distributionId: "link2" }),
    ] as never);

    expect(await issuesOf([{}, { externalReference: "order-1" }])).toEqual([
      expect.objectContaining({ name: "invites[1].externalReference", code: "duplicate_identifier" }),
    ]);
  });

  test("an invite made before distributions is the Survey link's, so a retry on the Survey link gets it", async () => {
    const existing = record({ externalReference: "order-1", distributionId: null });
    prisma.surveyInvite.findMany.mockResolvedValue([existing] as never);
    prisma.distribution.findFirst.mockResolvedValue({
      id: "surveyLink1",
      type: "link",
      status: "active",
    } as never);

    expect(
      await planSurveyInvites(input([{ externalReference: "order-1" }], { distributionId: "surveyLink1" }))
    ).toMatchObject({ ok: true, rows: [{ existing }] });
  });
});

describe("expiryProblem", () => {
  test("an expiry is taken only when it is later than now", () => {
    expect(expiryProblem(LATER, NOW)).toBeNull();
    expect(expiryProblem(NOW, NOW)).toBe("The expiry must be later than now.");
    expect(expiryProblem(new Date(NOW.getTime() - 1), NOW)).not.toBeNull();
  });
});

describe("planSurveyInvites: refusals before the rows, in order", () => {
  test("more rows than the entry point takes are refused, before the survey is looked at", async () => {
    const rows = Array.from({ length: 3 }, () => ({}));

    expect(await planSurveyInvites(input(rows, { maxRows: 2, survey: survey({ type: "app" }) }))).toEqual({
      ok: false,
      reason: "too_many_rows",
      maxRows: 2,
    });
  });

  test("without a row limit of its own, a call takes 1,000 rows and refuses 1,001", async () => {
    expect((await planSurveyInvites(input(Array.from({ length: 1000 }, () => ({}))))).ok).toBe(true);
    expect(await planSurveyInvites(input(Array.from({ length: 1001 }, () => ({}))))).toEqual({
      ok: false,
      reason: "too_many_rows",
      maxRows: 1000,
    });
  });

  test("an app survey is refused before an archived one", async () => {
    expect(await planSurveyInvites(input([{}], { survey: survey({ type: "app", archived: true }) }))).toEqual(
      {
        ok: false,
        reason: "survey_not_link",
      }
    );
    expect(await planSurveyInvites(input([{}], { survey: survey({ archived: true }) }))).toEqual({
      ok: false,
      reason: "survey_archived",
    });
  });

  test("a row naming a contact needs the contacts licence, also when its reference already has an invite", async () => {
    mockGetIsContactsEnabled.mockResolvedValue(false);
    prisma.surveyInvite.findMany.mockResolvedValue([record({ externalReference: "order-1" })] as never);

    expect(
      await planSurveyInvites(
        input([{ externalReference: "order-1", contact: { email: "ada@example.com" } }])
      )
    ).toEqual({ ok: false, reason: "contacts_not_entitled" });
  });

  test("a call that names no contact needs no contacts licence", async () => {
    mockGetIsContactsEnabled.mockResolvedValue(false);

    expect((await planSurveyInvites(input([{ externalReference: "order-1" }]))).ok).toBe(true);
  });
});

describe("planSurveyInvites: each row", () => {
  test("a valid row is planned with its reference, Embedded Data, contact and expiry", async () => {
    directory({ "ada@example.com": "contactAda" });

    expect(
      await planSurveyInvites(
        input([
          {
            externalReference: "order-1",
            embeddedData: { plan: "pro" },
            contact: { email: "ada@example.com" },
            expiresAt: LATER.toISOString(),
          },
        ])
      )
    ).toEqual({
      ok: true,
      distributionId: "link1",
      rows: [
        {
          index: 0,
          externalReference: "order-1",
          embeddedData: { plan: "pro" },
          contactId: "contactAda",
          expiresAt: LATER,
          existing: null,
        },
      ],
    });
  });

  test("an external reference is 1 to 255 characters, counted as characters, not UTF-16 units", async () => {
    const emoji255 = "😀".repeat(255);
    expect((await planSurveyInvites(input([{ externalReference: emoji255 }]))).ok).toBe(true);

    const issues = await issuesOf([{ externalReference: "" }, { externalReference: "x".repeat(256) }]);
    expect(issues).toEqual([
      expect.objectContaining({ name: "invites[0].externalReference", code: "limit_exceeded" }),
      expect.objectContaining({ name: "invites[1].externalReference", code: "limit_exceeded" }),
    ]);
    expect(issues[1].reason).toContain("this one is 256");
  });

  test("an external reference with a control character, a bidi mark or edge spaces is refused, not trimmed", async () => {
    const issues = await issuesOf([
      { externalReference: "order\n1" },
      { externalReference: "order\u202e1" },
      { externalReference: " order-1" },
      { externalReference: "order-1 " },
    ]);

    expect(issues.map((issue) => [issue.name, issue.code])).toEqual([
      ["invites[0].externalReference", "forbidden_identifier"],
      ["invites[1].externalReference", "forbidden_identifier"],
      ["invites[2].externalReference", "forbidden_identifier"],
      ["invites[3].externalReference", "forbidden_identifier"],
    ]);
  });

  test("the same reference twice in one call is refused on the later row, naming the first", async () => {
    const issues = await issuesOf([
      { externalReference: "order-1" },
      { externalReference: "order-2" },
      { externalReference: "order-1" },
    ]);

    expect(issues).toEqual([
      expect.objectContaining({
        name: "invites[2].externalReference",
        code: "duplicate_identifier",
        conflictsWith: "invites[0].externalReference",
      }),
    ]);
  });

  test("Embedded Data is checked against the survey's fields, issues named under the row", async () => {
    const issues = await issuesOf([{}, { embeddedData: { unknown: "x", region: "eu" } }]);

    expect(issues.map((issue) => issue.name)).toEqual([
      "invites[1].embeddedData.unknown",
      "invites[1].embeddedData.region",
    ]);
  });

  test("an expiry that is not later than now is refused on its row", async () => {
    const issues = await issuesOf([{ expiresAt: NOW }]);

    expect(issues).toEqual([{ name: "invites[0].expiresAt", reason: "The expiry must be later than now." }]);
  });

  test("a contact nobody matches fails its row, unless the call asks for the invite without one", async () => {
    const rows = [{ contact: { userId: "missing" } }];

    expect(await issuesOf(rows)).toEqual([
      expect.objectContaining({ name: "invites[0].contact", code: "invalid_reference" }),
    ]);

    const result = await planSurveyInvites(input(rows, { onContactNotFound: "createWithoutContact" }));
    expect(result).toMatchObject({ ok: true, rows: [{ contactId: null }] });
  });

  test("every bad row is reported at once", async () => {
    const issues = await issuesOf([{ expiresAt: NOW }, {}, { externalReference: "" }]);

    expect(issues.map((issue) => issue.name)).toEqual([
      "invites[0].expiresAt",
      "invites[2].externalReference",
    ]);
  });
});
