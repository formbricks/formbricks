import { z } from "zod";

export const ZOrganizationIdSchema = z
  .cuid2()
  .meta({
    id: "organizationId",
  })
  .describe("The ID of the organization");
