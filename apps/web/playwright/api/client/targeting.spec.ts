import { createId } from "@paralleldrive/cuid2";
import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "../../lib/fixtures";

/**
 * The Targeting list (ADR 0073) against a running server: a workspace with more live app surveys than
 * the list holds gets the 250 newest, without content, while `/environment` keeps its 30.
 */

const LIVE_APP_SURVEYS = 251;
const CONTENT_FIELDS = [
  "welcomeCard",
  "blocks",
  "questions",
  "endings",
  "hiddenFields",
  "variables",
  "embeddedFields",
  "styling",
  "resolvedStyling",
  "customCss",
  "brandKitCustomCss",
  "overlayAppearance",
  "name",
];

type TTargetingBody = {
  data: { data: { surveys: Record<string, unknown>[] }; expiresAt: string; serverTime: string };
};

test.describe("Targeting list endpoint", () => {
  test("lists the 250 newest live app surveys without content; /environment keeps 30", async ({
    users,
    request,
  }) => {
    const user = await users.create({ skipSurveySeed: true });
    const workspaceId = user.workspaceId;
    if (!workspaceId) throw new Error("users.create() did not return a workspaceId");

    const base = Date.UTC(2026, 0, 1);
    const liveIds = Array.from({ length: LIVE_APP_SURVEYS }, () => createId());
    const survey = (id: string, minute: number, fields: Record<string, unknown> = {}) => ({
      id,
      name: `Targeting e2e ${minute}`,
      type: "app" as const,
      status: "inProgress" as const,
      createdAt: new Date(base + minute * 60_000),
      welcomeCard: { enabled: true, headline: { default: "Welcome" } },
      blocks: [{ id: createId(), name: "Block 1", elements: [] }],
      displayOption: "displayOnce" as const,
      workspaceId,
      createdBy: user.id,
      ownerId: user.id,
      visibility: "workspace" as const,
      ownershipInitialized: true,
      ...fields,
    });
    await prisma.survey.createMany({
      data: [
        ...liveIds.map((id, index) => survey(id, index)),
        // Never listed: newer than every live one, but a link survey and a draft.
        survey(createId(), LIVE_APP_SURVEYS + 1, { type: "link" }),
        survey(createId(), LIVE_APP_SURVEYS + 2, { status: "draft" }),
      ],
    });
    const newestFirst = [...liveIds].reverse();

    const response = await request.get(`/api/v2/client/${workspaceId}/targeting?sdk=web-shell&core=0.0.1`);
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toBe(
      "public, s-maxage=60, max-age=60, stale-while-revalidate=60, stale-if-error=60"
    );

    const body = (await response.json()) as TTargetingBody;
    expect(new Date(body.data.expiresAt).getTime() - new Date(body.data.serverTime).getTime()).toBe(
      60 * 60 * 1000
    );
    const surveys = body.data.data.surveys;
    expect(surveys.map((entry) => entry.id)).toEqual(newestFirst.slice(0, 250));
    for (const entry of surveys) {
      for (const field of CONTENT_FIELDS) expect(entry).not.toHaveProperty(field);
    }

    const environment = await request.get(
      `/api/v2/client/${workspaceId}/environment?sdk=web-shell&core=0.0.1`
    );
    expect(environment.status()).toBe(200);
    const environmentBody = (await environment.json()) as TTargetingBody;
    expect(environmentBody.data.data.surveys.map((entry) => entry.id)).toEqual(newestFirst.slice(0, 30));
    expect(environmentBody.data.data.surveys[0]).toHaveProperty("blocks");
  });

  test("is a 404 for an unknown workspace", async ({ request }) => {
    const response = await request.get(`/api/v2/client/${createId()}/targeting`);

    expect(response.status()).toBe(404);
  });
});
