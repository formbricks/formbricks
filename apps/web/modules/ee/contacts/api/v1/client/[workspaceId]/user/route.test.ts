import { beforeEach, describe, expect, test, vi } from "vitest";
import { DatabaseError, ValidationError } from "@formbricks/types/errors";
import { MAX_CONTACT_ATTRIBUTES_PER_REQUEST } from "@/lib/constants";
import { ContactIdentityTooLongError } from "@/modules/ee/contacts/lib/attributes";
import {
  CONTACT_DIRECTORY_MISSING_MESSAGE,
  ContactDirectoryMissingError,
} from "@/modules/ee/contacts/lib/contact-directory";
import { IdentifyAttributeWriteConflictError } from "@/modules/ee/contacts/lib/identify-attribute-writes";
import { POST } from "./route";

// `withV1ApiWrapper` is reduced to its handler: what it adds (rate limiting, logging) is orthogonal to
// the input bound proved here.
const mocks = vi.hoisted(() => ({
  getIsContactsEnabled: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  resolveClientApiIds: vi.fn(),
  updateUser: vi.fn(),
}));

vi.mock("@/app/lib/api/with-api-logging", () => ({
  withV1ApiWrapper: ({ handler }: { handler: unknown }) => handler,
}));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: mocks.getOrganizationIdFromWorkspaceId,
}));
vi.mock("@/lib/utils/resolve-client-id", () => ({ resolveClientApiIds: mocks.resolveClientApiIds }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsContactsEnabled: mocks.getIsContactsEnabled }));
vi.mock("./lib/update-user", () => ({ updateUser: mocks.updateUser }));

const WORKSPACE_ID = "clws00000000000000000001";

const identify = (attributes: unknown, userId = "user-1") =>
  (POST as unknown as (input: unknown) => Promise<{ response: Response }>)({
    req: new Request(`http://localhost/api/v1/client/${WORKSPACE_ID}/user`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId, attributes }),
    }),
    props: { params: Promise.resolve({ workspaceId: WORKSPACE_ID }) },
  });

const attributes = (count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [`attr${index}`, "value"]));

describe("POST /api/v1/client/[workspaceId]/user attribute cap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveClientApiIds.mockResolvedValue({ workspaceId: WORKSPACE_ID });
    mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue("org-1");
    mocks.getIsContactsEnabled.mockResolvedValue(true);
    mocks.updateUser.mockResolvedValue({ state: {}, messages: [], errors: [] });
  });

  test("passes a request at the cap to the update", async () => {
    const { response } = await identify(attributes(MAX_CONTACT_ATTRIBUTES_PER_REQUEST));

    expect(response.status).toBe(200);
    expect(mocks.updateUser).toHaveBeenCalledOnce();
  });

  test("refuses one attribute over the cap before the license check or the update", async () => {
    const { response } = await identify(attributes(MAX_CONTACT_ATTRIBUTES_PER_REQUEST + 1));

    expect(response.status).toBe(400);
    expect(mocks.getIsContactsEnabled).not.toHaveBeenCalled();
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });

  // One entry, far under the attribute cap, so only the array check can refuse it.
  test("refuses attributes sent as an array before reading them", async () => {
    const { response } = await identify(["value"]);

    expect(response.status).toBe(400);
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });
});

// ENG-4019: Postgres `text` cannot hold U+0000, so a NULL byte that reaches the contact upsert fails the
// whole write with 22021 and the identify call answers 500. The userId is refused at the boundary; an
// attribute value is refused by `updateAttributes`, which knows which values would reach Postgres.
describe("POST /api/v1/client/[workspaceId]/user NULL bytes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveClientApiIds.mockResolvedValue({ workspaceId: WORKSPACE_ID });
    mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue("org-1");
    mocks.getIsContactsEnabled.mockResolvedValue(true);
    mocks.updateUser.mockResolvedValue({ state: {}, messages: [], errors: [] });
  });

  const expectRefused = async (response: Response) => {
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain("must not contain NULL bytes");
    expect(mocks.updateUser).not.toHaveBeenCalled();
  };

  test("answers 400 when the attribute write refuses a NULL byte", async () => {
    mocks.updateUser.mockRejectedValue(new ValidationError('Attribute "plan" must not contain NULL bytes'));

    const { response } = await identify({ plan: "pro\u0000" });

    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain(
      'Attribute \\"plan\\" must not contain NULL bytes'
    );
  });

  // The route strips `userId` and `id` from the attributes, so a NULL byte there never reaches Postgres.
  test("leaves a NULL byte in an attribute the route strips", async () => {
    const { response } = await identify({ userId: "x\u0000", plan: "pro" });

    expect(response.status).toBe(200);
    expect(mocks.updateUser).toHaveBeenCalledOnce();
  });

  // A key with a NULL byte never reaches Postgres: the key format check skips it and reports it, so the
  // rest of the request still goes through.
  test("leaves an attribute key with a NULL byte to the key format check", async () => {
    const { response } = await identify({ "pl\u0000an": "pro" });

    expect(response.status).toBe(200);
    expect(mocks.updateUser).toHaveBeenCalledOnce();
  });

  test("refuses a userId with a NULL byte", async () => {
    const { response } = await identify({ plan: "pro" }, "user\u00001");

    await expectRefused(response);
  });

  test("passes the same attributes without the NULL byte", async () => {
    const { response } = await identify({ plan: "pro", seats: 3, active: true });

    expect(response.status).toBe(200);
    expect(mocks.updateUser).toHaveBeenCalledOnce();
  });
});

// ENG-1744: a long incompressible userId overflowed the attribute index and failed the identify call with a
// 500 after the lookup. The route passes identities through unchanged: `updateUser` refuses a new overlong
// one before any write, and keeps an existing contact's own identity stored before the cap.
describe("POST /api/v1/client/[workspaceId]/user value length", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveClientApiIds.mockResolvedValue({ workspaceId: WORKSPACE_ID });
    mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue("org-1");
    mocks.getIsContactsEnabled.mockResolvedValue(true);
    mocks.updateUser.mockResolvedValue({ state: {}, messages: [], errors: [] });
  });

  test.each([499, 500, 501])("passes a %i-character userId to the update unchanged", async (length) => {
    const userId = "u".repeat(length);
    const { response } = await identify({ plan: "pro" }, userId);

    expect(response.status).toBe(200);
    expect(mocks.updateUser).toHaveBeenCalledExactlyOnceWith(WORKSPACE_ID, userId, expect.any(String), {
      plan: "pro",
    });
  });

  test("passes an overlong email attribute to the update unchanged", async () => {
    const email = `${"e".repeat(500)}@example.com`;
    const { response } = await identify({ email });

    expect(response.status).toBe(200);
    expect(mocks.updateUser).toHaveBeenCalledExactlyOnceWith(WORKSPACE_ID, "user-1", expect.any(String), {
      email,
    });
  });

  test("answers the update's refusal of an overlong identity with 400, without echoing it", async () => {
    const userId = "ab12".repeat(2250);
    mocks.updateUser.mockRejectedValue(
      new ContactIdentityTooLongError("userId must be at most 500 characters")
    );

    const { response } = await identify({ plan: "pro" }, userId);

    expect(response.status).toBe(400);
    const body = JSON.stringify(await response.json());
    expect(body).toContain("userId must be at most 500 characters");
    expect(body).not.toContain(userId.slice(0, 20));
  });

  // The value is truncated where it is stored, so the rest of the request goes through.
  test("passes an overlong custom attribute to the update whole", async () => {
    const plan = "p".repeat(9000);
    const { response } = await identify({ plan });

    expect(response.status).toBe(200);
    expect(mocks.updateUser).toHaveBeenCalledExactlyOnceWith(WORKSPACE_ID, "user-1", expect.any(String), {
      plan,
    });
  });
});

describe("POST /api/v1/client/[workspaceId]/user failures", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveClientApiIds.mockResolvedValue({ workspaceId: WORKSPACE_ID });
    mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue("org-1");
    mocks.getIsContactsEnabled.mockResolvedValue(true);
  });

  // ENG-3725: a failed segment check reaches the route as a DatabaseError. It must answer 500 and hand the
  // error to the wrapper (which reports it), not a 200 with an empty segment list.
  test("answers 500 and passes the error on when the user state cannot be built", async () => {
    const error = new DatabaseError("Transaction already closed");
    mocks.updateUser.mockRejectedValue(error);

    const result = await (identify({}) as Promise<{ response: Response; error?: unknown }>);

    expect(result.response.status).toBe(500);
    expect(result.error).toBe(error);
  });

  test("answers 409 when an identify retry would overwrite a newer attribute", async () => {
    mocks.updateUser.mockRejectedValue(new IdentifyAttributeWriteConflictError());

    const { response } = await identify({ plan: "pro" });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: "conflict" });
  });

  // Decision 13: setUserId and setAttribute(s) on a workspace with no contact directory answer the same
  // message the Contacts page shows, as a 403 the SDK logs, and report nothing (it is not a server fault).
  test("answers 403 with the no-directory message for a workspace with no contact directory", async () => {
    mocks.updateUser.mockRejectedValue(new ContactDirectoryMissingError());

    const result = await (identify({ plan: "pro" }) as Promise<{ response: Response; error?: unknown }>);

    expect(result.response.status).toBe(403);
    await expect(result.response.json()).resolves.toMatchObject({
      code: "forbidden",
      message: CONTACT_DIRECTORY_MISSING_MESSAGE,
    });
    expect(result.error).toBeUndefined();
  });
});
