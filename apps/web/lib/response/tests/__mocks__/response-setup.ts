import { mockContact, mockDisplay, mockResponse, mockResponseData, mockTags } from "../__mocks__/data.mock";
import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, vi } from "vitest";
import { TResponse } from "@formbricks/types/responses";
import { TTag } from "@formbricks/types/tags";
import { mockOrganizationOutput } from "../../../survey/__mock__/survey.mock";

vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  requestEmailAuditErasureRequired: vi.fn().mockResolvedValue(undefined),
}));

export const expectedResponseWithoutPerson: TResponse = {
  ...mockResponse,
  contact: null,
  tags: mockTags.map((tagPrisma: { tag: TTag }) => tagPrisma.tag),
};

const mockOrganizationBillingRecord = {
  stripeCustomerId: mockOrganizationOutput.billing.stripeCustomerId,
  limits: mockOrganizationOutput.billing.limits,
  usageCycleAnchor: mockOrganizationOutput.billing.usageCycleAnchor,
  stripe: null,
};

beforeEach(() => {
  // @ts-expect-error -- the Prisma client is mocked, so its methods carry no mock typings
  prisma.response.create.mockImplementation((args) => {
    if (args.data.contact && args.data.contact.connect) {
      return Promise.resolve({
        ...mockResponse,
        contact: mockContact,
      });
    }

    return Promise.resolve(mockResponse);
  });

  // mocking the person findFirst call as it is used in the transformPrismaPerson function
  prisma.contact.findFirst.mockResolvedValue(mockContact);

  prisma.response.findUnique.mockResolvedValue(mockResponse);

  // @ts-expect-error -- the Prisma client is mocked, so its methods carry no mock typings
  prisma.response.update.mockImplementation((args) => {
    if (args.data.finished === true) {
      return Promise.resolve({
        ...mockResponse,
        finished: true,
        data: mockResponseData,
      });
    }

    return Promise.resolve({
      ...mockResponse,
      finished: false,
      data: mockResponseData,
    });
  });

  prisma.response.findMany.mockResolvedValue([mockResponse]);
  prisma.response.delete.mockResolvedValue(mockResponse);

  vi.mocked(prisma.display.delete, { partial: true }).mockResolvedValue(mockDisplay);

  prisma.response.count.mockResolvedValue(1);

  prisma.organization.findFirst.mockResolvedValue(
    mockOrganizationOutput as unknown as Awaited<ReturnType<typeof prisma.organization.findFirst>>
  );
  prisma.organization.findUnique.mockResolvedValue(
    mockOrganizationOutput as unknown as Awaited<ReturnType<typeof prisma.organization.findUnique>>
  );
  vi.mocked(prisma.organizationBilling.findUnique, { partial: true }).mockResolvedValue(
    mockOrganizationBillingRecord
  );
  prisma.workspace.findMany.mockResolvedValue([]);
  vi.mocked(prisma.workspace.findUnique, { partial: true }).mockResolvedValue({
    organizationId: mockOrganizationOutput.id,
  });
  // @ts-expect-error -- the Prisma client is mocked, so its methods carry no mock typings
  prisma.response.aggregate.mockResolvedValue({ _count: { id: 1 } });
});
