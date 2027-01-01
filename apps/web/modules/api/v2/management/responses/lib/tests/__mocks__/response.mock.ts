import { Response } from "@formbricks/database/prisma";
import { TOrganizationBilling } from "@formbricks/types/organizations";
import { TGetResponsesFilter } from "@/modules/api/v2/management/responses/types/responses";

export const responseInput = {
  surveyId: "lygo31gfsexlr4lh6rq8dxyl",
  displayId: "cgt5e6dw1vsf1bv2ki5gj845",
  finished: true,
  data: { key: "value" },
  language: "en",
  meta: {},
  singleUseId: "c9471238-d6c5-42b4-bd13-00e4d0360586",
  variables: {},
  ttc: { sample: 1 },
  createdAt: new Date(),
  updatedAt: new Date(),
  endingId: "lowzqpqnmjbmjowvth1u87wp",
  contactAttributes: {},
  contactId: null,
  ingestFlags: null,
  calBookings: null,
  inviteId: null,
  distributionId: null,
  notShown: null,
  outcome: null,
  lastAnsweredAt: null,
  continueKeyHash: null,
} satisfies Omit<Response, "id">;

export const responseInputNotFinished = {
  surveyId: "lygo31gfsexlr4lh6rq8dxyl",
  displayId: "cgt5e6dw1vsf1bv2ki5gj845",
  finished: false,
  data: { key: "value" },
  language: "en",
  meta: {},
  singleUseId: "c9471238-d6c5-42b4-bd13-00e4d0360586",
  variables: {},
  ttc: { sample: 1 },
  createdAt: new Date(),
  updatedAt: new Date(),
  endingId: "lowzqpqnmjbmjowvth1u87wp",
  contactAttributes: {},
  contactId: null,
  ingestFlags: null,
  calBookings: null,
  inviteId: null,
  distributionId: null,
  notShown: null,
  outcome: null,
  lastAnsweredAt: null,
  continueKeyHash: null,
} satisfies Omit<Response, "id">;

export const responseInputWithoutTtc = {
  surveyId: "lygo31gfsexlr4lh6rq8dxyl",
  displayId: "cgt5e6dw1vsf1bv2ki5gj845",
  finished: false,
  data: { key: "value" },
  language: "en",
  meta: {},
  singleUseId: "c9471238-d6c5-42b4-bd13-00e4d0360586",
  variables: {},
  createdAt: new Date(),
  updatedAt: new Date(),
  endingId: "lowzqpqnmjbmjowvth1u87wp",
  contactAttributes: {},
  contactId: null,
  ingestFlags: null,
  calBookings: null,
  inviteId: null,
  distributionId: null,
  notShown: null,
  outcome: null,
  lastAnsweredAt: null,
  continueKeyHash: null,
} satisfies Omit<Response, "id" | "ttc">;

export const responseInputWithoutDisplay = {
  surveyId: "lygo31gfsexlr4lh6rq8dxyl",
  displayId: null,
  finished: false,
  data: { key: "value" },
  language: "en",
  meta: {},
  singleUseId: "c9471238-d6c5-42b4-bd13-00e4d0360586",
  variables: {},
  ttc: { sample: 1 },
  createdAt: new Date(),
  updatedAt: new Date(),
  endingId: "lowzqpqnmjbmjowvth1u87wp",
  contactAttributes: {},
  contactId: null,
  ingestFlags: null,
  calBookings: null,
  inviteId: null,
  distributionId: null,
  notShown: null,
  outcome: null,
  lastAnsweredAt: null,
  continueKeyHash: null,
} satisfies Omit<Response, "id">;

export const response = {
  id: "bauptoqxslg42k7axss0q146",
  ...responseInput,
} satisfies Response;

export const workspaceId = "ou9sjm7a7qnilxhhhfszct95";
export const organizationId = "qybv4vk77pw71vnq9rmfrsvi";

export const organizationBilling: TOrganizationBilling = {
  stripeCustomerId: "cus_P78901234567890123456789",
  limits: {
    monthly: { responses: 100 },
    workspaces: 1,
  },
  usageCycleAnchor: new Date(),
};

export const responseFilter: TGetResponsesFilter = {
  limit: 10,
  skip: 0,
  sortBy: "createdAt",
  order: "asc",
  precision: "capped",
};
