import {
  FUTURE,
  apiKey,
  create,
  createOne,
  inviteCount,
  issueNames,
  owner,
  read,
  remove,
  revoke,
  seedSurvey,
} from "./__mocks__/invites-integration-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { PATCH as patchRoute } from "@/app/api/v3/surveys/[surveyId]/invites/[inviteId]/route";
import { GET as listRoute } from "@/app/api/v3/surveys/[surveyId]/invites/route";
import { type TApiOwner, callRoute, createOwnerApiKey, seedOwner } from "@/integration/api-routes";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { createEmptyWorkflowDefinition } from "@/modules/ee/workflows/lib/default-workflow";
import { createApiKey } from "@/modules/organization/settings/api-keys/lib/api-key";

const createReadOnlyKey = async (target: TApiOwner): Promise<string> => {
  const { actualKey } = await createApiKey(target.organizationId, target.userId, {
    label: "read only",
    workspacePermissions: [{ workspaceId: target.workspaceId, permission: "read" }],
    organizationAccess: { accessControl: { read: false, write: false } },
  });
  await synchronizeAuthzedIntegrationFixture();
  return actualKey;
};

const list = (surveyId: string, query: Record<string, string | number> = {}, key = apiKey) =>
  callRoute(listRoute, {
    path: `/api/v3/surveys/${surveyId}/invites`,
    params: { surveyId },
    query,
    apiKey: key,
  });

const patch = (surveyId: string, inviteId: string, body: unknown, key = apiKey) =>
  callRoute(patchRoute, {
    method: "PATCH",
    path: `/api/v3/surveys/${surveyId}/invites/${inviteId}`,
    params: { surveyId, inviteId },
    apiKey: key,
    body,
  });

describe("contacts", () => {
  const seedContact = async (attributes: { email?: string; userId?: string }) => {
    const directory = await prisma.workspace.findUniqueOrThrow({
      where: { id: owner.workspaceId },
      select: { contactDirectoryId: true },
    });
    const contact = await prisma.contact.create({
      data: { workspaceId: owner.workspaceId, directoryId: directory.contactDirectoryId },
    });
    for (const [key, value] of Object.entries(attributes)) {
      const attributeKey = await prisma.contactAttributeKey.findFirstOrThrow({
        where: { key, directoryId: directory.contactDirectoryId },
      });
      await prisma.contactAttribute.create({
        data: { contactId: contact.id, attributeKeyId: attributeKey.id, value },
      });
    }
    return contact.id;
  };

  test("names a contact by ID, email or user ID", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const contactId = await seedContact({ email: "dana@example.com", userId: "usr_dana" });

    const created = await create(surveyId, {
      invites: [
        { contact: { id: contactId } },
        { contact: { email: "dana@example.com" } },
        { contact: { userId: "usr_dana" } },
      ],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((created.body.data as { contactId: string }[]).map((row) => row.contactId)).toEqual([
      contactId,
      contactId,
      contactId,
    ]);
  });

  test("a contact nobody matches fails its row unless the call asks for the invite anyway", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const other = await seedOwner("other");
    const foreignContact = await prisma.contact.create({ data: { workspaceId: other.workspaceId } });

    const refused = await create(surveyId, {
      invites: [{ contact: { email: "nobody@example.com" } }, { contact: { id: foreignContact.id } }],
    });
    expect(refused.status).toBe(422);
    expect(issueNames(refused.body)).toEqual(["invites[0].contact", "invites[1].contact"]);

    const anyway = await create(surveyId, {
      onContactNotFound: "createWithoutContact",
      invites: [{ contact: { email: "nobody@example.com" } }],
    });
    expect(anyway.status).toBe(201);
    expect(anyway.body.data[0].contactId).toBeNull();
  });

  test("a call that names a contact needs the contacts licence; one without a contact needs none", async () => {
    vi.mocked(getIsContactsEnabled).mockResolvedValue(false);
    const surveyId = await seedSurvey(owner.workspaceId);
    const existing = await createOne(surveyId, { externalReference: "order-1" });

    // Checked before the rows, so also a row whose reference already has an invite.
    const refused = await create(surveyId, {
      invites: [{ externalReference: existing.externalReference, contact: { email: "dana@example.com" } }],
    });
    expect(refused.status).toBe(403);
    expect(await inviteCount(surveyId)).toBe(1);
  });
});

describe("who gets the link", () => {
  test("a caller who can only read gets every field and link: null", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId, {
      externalReference: "order-1",
      embeddedData: { agent: "Dana" },
    });
    const readOnlyKey = await createReadOnlyKey(owner);

    const single = await read(surveyId, invite.id, readOnlyKey);
    expect(single.status).toBe(200);
    expect(single.body.data).toMatchObject({ id: invite.id, link: null, embeddedData: { agent: "Dana" } });

    const listed = await list(surveyId, {}, readOnlyKey);
    expect(listed.body.data[0]).toMatchObject({ id: invite.id, link: null, externalReference: "order-1" });

    // And it can't make, change or revoke one.
    expect((await create(surveyId, { invites: [{}] }, readOnlyKey)).status).toBe(403);
    expect((await revoke(surveyId, invite.id, readOnlyKey)).status).toBe(403);
  });
});

describe("update, revoke and delete follow what can change when", () => {
  const setTimestamps = (id: string, data: Record<string, Date | null>) =>
    prisma.surveyInvite.update({ where: { id }, data });

  test("Embedded Data merges while the invite was never opened, also when expired", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId, { embeddedData: { agent: "Dana", orderValue: 10 } });
    await setTimestamps(invite.id, { expiresAt: new Date(Date.now() - 1000) });

    const changed = await patch(surveyId, invite.id, {
      embeddedData: { agent: "Sam", orderValue: null },
      expiresAt: FUTURE(),
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.data).toMatchObject({ status: "created", embeddedData: { agent: "Sam" } });
  });

  test("Embedded Data can't change once opened, but the expiry still can", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId, { embeddedData: { agent: "Dana" } });
    await setTimestamps(invite.id, { openedAt: new Date() });

    const refused = await patch(surveyId, invite.id, { embeddedData: { agent: "Sam" }, expiresAt: FUTURE() });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      code: "invalid_invite_state",
      details: { status: "opened", field: "embeddedData" },
    });
    // Both fields in one call are all or nothing.
    expect((await read(surveyId, invite.id)).body.data.expiresAt).toBeNull();

    const moved = await patch(surveyId, invite.id, { expiresAt: null });
    expect(moved.status).toBe(200);
  });

  test("a completed or revoked invite's expiry can't change; a past expiry is 422", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const completed = await createOne(surveyId);
    await setTimestamps(completed.id, {
      openedAt: new Date(),
      startedAt: new Date(),
      completedAt: new Date(),
    });
    const revoked = await createOne(surveyId);
    await revoke(surveyId, revoked.id);
    const live = await createOne(surveyId);

    expect((await patch(surveyId, completed.id, { expiresAt: FUTURE() })).body.details).toEqual({
      status: "completed",
      field: "expiresAt",
    });
    expect((await patch(surveyId, revoked.id, { expiresAt: FUTURE() })).status).toBe(409);
    const past = await patch(surveyId, live.id, { expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(past.status).toBe(422);
    expect(issueNames(past.body)).toEqual(["expiresAt"]);
  });

  test("revoke is final, a repeat changes nothing, and a completed invite can't be revoked", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId);

    const first = await revoke(surveyId, invite.id);
    expect(first.status).toBe(200);
    expect(first.body.data.status).toBe("revoked");
    const second = await revoke(surveyId, invite.id);
    expect(second.status).toBe(200);
    expect(second.body.data.revokedAt).toBe(first.body.data.revokedAt);

    const completed = await createOne(surveyId);
    await setTimestamps(completed.id, {
      openedAt: new Date(),
      startedAt: new Date(),
      completedAt: new Date(),
    });
    const refused = await revoke(surveyId, completed.id);
    expect(refused.status).toBe(409);
    expect(refused.body.details).toEqual({ status: "completed", field: "revoke" });
  });

  test("an invite that has a response can't be deleted", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId);
    await prisma.response.create({ data: { surveyId, inviteId: invite.id, finished: false, data: {} } });
    await setTimestamps(invite.id, { openedAt: new Date(), startedAt: new Date() });

    const refused = await remove(surveyId, invite.id);
    expect(refused.status).toBe(409);
    expect(refused.body.details).toEqual({ status: "started", field: "delete" });
    expect(await inviteCount(surveyId)).toBe(1);
  });

  test("delete works on an archived survey", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId);
    await prisma.survey.update({ where: { id: surveyId }, data: { archivedAt: new Date() } });

    expect((await remove(surveyId, invite.id)).status).toBe(204);
    expect(await inviteCount(surveyId)).toBe(0);
  });
});

describe("list", () => {
  test("filters by status, external reference, contact, workflow and creation time", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const [created, opened, expired] = await Promise.all([
      createOne(surveyId, { externalReference: "order-1" }),
      createOne(surveyId, { externalReference: "order,2" }),
      createOne(surveyId, { externalReference: "order-3" }),
    ]);
    await prisma.surveyInvite.update({ where: { id: opened.id }, data: { openedAt: new Date() } });
    await prisma.surveyInvite.update({
      where: { id: expired.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const workflow = await prisma.workflow.create({
      data: {
        name: "Ask after delivery",
        workspaceId: owner.workspaceId,
        definition: createEmptyWorkflowDefinition(),
      },
    });
    await prisma.surveyInvite.update({ where: { id: created.id }, data: { workflowId: workflow.id } });

    const ids = (response: { body: { data: { id: string }[] } }) =>
      response.body.data.map((row) => row.id).sort();

    expect(ids(await list(surveyId, { "filter[status][in]": "opened,expired" }))).toEqual(
      [opened.id, expired.id].sort()
    );
    // A reference with a comma is one value: the filter reads repeated keys, never splits.
    expect(ids(await list(surveyId, { "filter[externalReference][in]": "order,2" }))).toEqual([opened.id]);
    expect(ids(await list(surveyId, { workflowId: workflow.id }))).toEqual([created.id]);
    expect(ids(await list(surveyId, { contactId: "clcontact0000000000000000" }))).toEqual([]);
    expect(
      ids(await list(surveyId, { "filter[createdAt][gt]": new Date(Date.now() + 60_000).toISOString() }))
    ).toEqual([]);
  });

  test("pages with a cursor through rows made in one call, and adds the total on request", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    await create(surveyId, { invites: Array.from({ length: 5 }, () => ({})) });

    const first = await list(surveyId, { limit: 2, includeTotalCount: "true" });
    expect(first.body.meta).toMatchObject({ limit: 2, totalCount: 5 });
    const second = await list(surveyId, { limit: 2, cursor: first.body.meta.nextCursor });
    const third = await list(surveyId, { limit: 2, cursor: second.body.meta.nextCursor });

    const seen = [...first.body.data, ...second.body.data, ...third.body.data].map(
      (row: { id: string }) => row.id
    );
    expect(new Set(seen).size).toBe(5);
    expect(third.body.meta.nextCursor).toBeNull();
    expect(second.body.meta.totalCount).toBeNull();

    // A cursor issued for other filters is refused.
    const mismatched = await list(surveyId, {
      limit: 2,
      cursor: first.body.meta.nextCursor,
      "filter[status][in]": "created",
    });
    expect(mismatched.status).toBe(400);
  });
});

describe("another workspace", () => {
  test("its survey, an invite of another survey and an unknown invite all answer the same 403", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId);
    const otherSurveyId = await seedSurvey(owner.workspaceId);

    const other = await seedOwner("other");
    const otherKey = await createOwnerApiKey(other);

    const foreign = [
      await read(surveyId, invite.id, otherKey),
      await list(surveyId, {}, otherKey),
      await create(surveyId, { invites: [{}] }, otherKey),
      await patch(surveyId, invite.id, { expiresAt: null }, otherKey),
      await revoke(surveyId, invite.id, otherKey),
      await remove(surveyId, invite.id, otherKey),
    ];
    expect(foreign.map((response) => response.status)).toEqual([403, 403, 403, 403, 403, 403]);

    const wrongSurvey = await read(otherSurveyId, invite.id);
    const unknown = await read(surveyId, "clunknown0000000000000000");
    expect(wrongSurvey.status).toBe(403);
    expect(unknown.status).toBe(403);
    expect(unknown.body.detail).toBe(wrongSurvey.body.detail);
    expect(await inviteCount(surveyId)).toBe(1);
  });
});
