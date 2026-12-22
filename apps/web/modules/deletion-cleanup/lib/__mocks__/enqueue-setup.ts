import { vi } from "vitest";

vi.mock("server-only", () => ({}));
const storage = vi.hoisted(() => ({ configured: true, auditConfigured: false }));
vi.mock("@/lib/constants", () => ({
  get IS_STORAGE_CONFIGURED() {
    return storage.configured;
  },
  get EMAIL_SEND_AUDIT_BUCKET() {
    return storage.auditConfigured ? "private-audit-bucket" : undefined;
  },
}));

/**
 * Enqueueing against a real database (rows committed with the delete, rolled back with it, drained in
 * order) is proven in `deletion-cleanup*.integration.test.ts`. These pin which rows each delete queues,
 * and which of them are drained straight after commit.
 */
export const NOW = new Date("2030-01-10T00:00:00.000Z");
export const SCOPE = { organizationId: "clorg", workspaceId: "clwsp", surveyId: "clsrv" };

export const makeTx = (tenantIds: string[]) => {
  let next = 0;
  return {
    feedbackDirectory: { findMany: vi.fn().mockResolvedValue(tenantIds.map((id) => ({ id }))) },
    outboundEmailAudit: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    deletionCleanup: {
      createManyAndReturn: vi.fn(({ data }: { data: unknown[] }) =>
        Promise.resolve(data.map(() => ({ id: `cln-${++next}` })))
      ),
      createMany: vi.fn(),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };
};

export const urls = (count: number) => Array.from({ length: count }, (_, index) => `https://files/${index}`);

export { storage };
