import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import { TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import { getContactAttributes, hasUserIdAttribute } from "@/modules/ee/contacts/lib/contact-attributes";
import { requireWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";

vi.mock("@/lib/constants", () => ({
  MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT: 2,
}));
vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));
vi.mock("@/modules/ee/contacts/lib/contact-attribute-keys", () => ({
  getContactAttributeKeysOfDirectory: vi.fn(),
}));
vi.mock("@/modules/ee/contacts/lib/contact-attributes", async () => {
  const actual = await vi.importActual("@/modules/ee/contacts/lib/contact-attributes");
  return {
    ...actual,
    getContactAttributes: vi.fn(),
    hasEmailAttribute: vi.fn(),
    hasUserIdAttribute: vi.fn(),
  };
});
vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>();
  return { ...actual, lockWorkspaceDirectory: vi.fn(), requireWorkspaceContactDirectory: vi.fn() };
});
vi.mock("@/modules/ee/contacts/lib/directory-contact-bulk-sql", () => ({
  upsertAttributesInBatches: vi.fn(),
}));
vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    contactAttribute: { upsert: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
    contactAttributeKey: { createManyAndReturn: vi.fn(), findMany: vi.fn() },
    // The contact is in the workspace's directory unless a test says otherwise.
    contact: { findFirst: vi.fn(() => Promise.resolve({ id: "contact-1" })) },
  },
}));

export const contactId = "contact-1";
export const userId = "user-1";
export const workspaceId = "workspace-1";
export const directoryId = "directory-1";

export const attributeKeys: TContactAttributeKey[] = [
  {
    id: "key-1",
    key: "name",
    createdAt: new Date(),
    updatedAt: new Date(),
    isUnique: false,
    name: "Name",
    description: null,
    type: "default",
    dataType: "string",
    workspaceId: workspaceId,
  },
  {
    id: "key-2",
    key: "email",
    createdAt: new Date(),
    updatedAt: new Date(),
    isUnique: false,
    name: "Email",
    description: null,
    type: "default",
    dataType: "string",
    workspaceId: workspaceId,
  },
  {
    id: "key-3",
    key: "customAttr",
    createdAt: new Date(),
    updatedAt: new Date(),
    isUnique: false,
    name: "Custom Attribute",
    description: null,
    type: "custom",
    dataType: "string",
    workspaceId: workspaceId,
  },
];

/** A full attribute-key row, as `createManyAndReturn` and `findMany` return it. */
export const keyRow = (id: string, key: string): TContactAttributeKey & { directoryId: string | null } => ({
  ...attributeKeys[2],
  id,
  key,
  name: key,
  directoryId: null,
});

/** Interactive transactions run their callback against the mocked client, as Prisma's tx would. */
export const runTransactionCallbacks = () =>
  vi
    .mocked(prisma.$transaction)
    .mockImplementation((arg: unknown) =>
      Promise.resolve(typeof arg === "function" ? (arg as (tx: typeof prisma) => unknown)(prisma) : undefined)
    );

export const resetAttributesMocks = () => {
  vi.clearAllMocks();
  vi.mocked(requireWorkspaceContactDirectory).mockResolvedValue({ id: directoryId, matchingKey: "email" });
  // Set default mock return values - these will be overridden in individual tests
  vi.mocked(getContactAttributes).mockResolvedValue({});
  vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
  vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 0 });
  vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
};
