import { vi } from "vitest";

export const mockGetWorkspaceContactDirectory =
  vi.fn<typeof import("@/modules/ee/contacts/lib/contact-directory").getWorkspaceContactDirectory>();

vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>()),
  // Both the guard and the route read the workspace's directory.
  getWorkspaceContactDirectory: mockGetWorkspaceContactDirectory,
  requireWorkspaceContactDirectory: mockGetWorkspaceContactDirectory,
}));
