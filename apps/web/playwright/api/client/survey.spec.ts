import { expect } from "@playwright/test";
import { test } from "../../lib/fixtures";
import { seedPublishedSurvey } from "../../utils/seed";

const CACHE_CONTROL = "public, s-maxage=60, max-age=60, stale-while-revalidate=60, stale-if-error=60";

// SDK Core fetches one survey by id when it shows it from the Targeting list (ADR 0072, ENG-7903).
test.describe("Client API: one app survey by id", () => {
  test("serves a live app survey as the environment response carries it, and no other survey", async ({
    users,
    request,
  }) => {
    const user = await users.create({ skipSurveySeed: true });
    const other = await users.create({ skipSurveySeed: true });
    const workspaceId = user.workspaceId;
    if (!workspaceId || !other.workspaceId) throw new Error("users.create() did not return a workspaceId");

    const seed = (fields: Partial<Parameters<typeof seedPublishedSurvey>[0]> = {}) =>
      seedPublishedSurvey({ workspaceId, userId: user.id, type: "app", ...fields });
    const live = await seed();
    const notServed = {
      "a link survey": await seed({ type: "link" }),
      "a draft": await seed({ status: "draft" }),
      "a completed survey": await seed({ status: "completed" }),
      "an archived survey": await seed({ status: "completed", data: { archivedAt: new Date() } }),
      "a survey of another workspace": await seedPublishedSurvey({
        workspaceId: other.workspaceId,
        userId: other.id,
        type: "app",
      }),
    };

    await test.step("returns the survey object the environment response holds for it", async () => {
      const environment = await request.get(
        `/api/v2/client/${workspaceId}/environment?sdk=web-shell&core=0.0.1`
      );
      expect(environment.ok()).toBe(true);
      const { data: state } = (await environment.json()) as {
        data: { data: { surveys: { id: string }[] } };
      };
      const fromEnvironment = state.data.surveys.find((survey) => survey.id === live.id);
      expect(fromEnvironment).toBeDefined();

      const response = await request.get(`/api/v2/client/${workspaceId}/surveys/${live.id}`);

      expect(response.status()).toBe(200);
      expect(response.headers()["cache-control"]).toBe(CACHE_CONTROL);
      expect((await response.json()).data).toEqual(fromEnvironment);
    });

    for (const [name, survey] of Object.entries(notServed)) {
      await test.step(`answers 404 for ${name}`, async () => {
        const response = await request.get(`/api/v2/client/${workspaceId}/surveys/${survey.id}`);
        expect(response.status()).toBe(404);
      });
    }
  });
});
