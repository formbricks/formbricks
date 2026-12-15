import { z } from "zod";
import type { ContactAttributeKey } from "../src/prisma";
import { ContactAttributeDataType, ContactAttributeType } from "./enums";

export const ZContactAttributeKey = z.object({
  id: z.cuid2().describe("The ID of the contact attribute key"),
  createdAt: z.coerce
    .date()
    .meta({
      example: "2021-01-01T00:00:00.000Z",
    })
    .describe("The date and time the contact attribute key was created"),
  updatedAt: z.coerce
    .date()
    .meta({
      example: "2021-01-01T00:00:00.000Z",
    })
    .describe("The date and time the contact attribute key was last updated"),
  isUnique: z
    .boolean()
    .meta({
      example: false,
    })
    .describe("Whether the attribute must have unique values across contacts"),
  // Deliberately not refined with `isSafeIdentifier`. This is the read/serialize schema for rows
  // that already exist, and the default attribute keys are still camelCase (`userId`, `firstName`,
  // `lastName`) until the v5.1 migration moves them to safe identifiers. Refining here would break
  // reads for every existing workspace. The strict rule is enforced by each write path in `apps/web`
  // instead (e.g. `modules/ee/contacts/lib/attributes.ts`); `attribute-key-policy.ts` there only
  // reserves the keys that migration will take.
  key: z
    .string()
    .meta({
      example: "email",
    })
    .describe("The attribute identifier used in the system"),
  name: z
    .string()
    .nullable()
    .meta({
      example: "Email Address",
    })
    .describe("Display name for the attribute"),
  description: z
    .string()
    .nullable()
    .meta({
      example: "The user's email address",
    })
    .describe("Description of the attribute"),
  type: z
    .enum(ContactAttributeType)
    .meta({
      example: "custom",
    })
    .describe("Whether this is a default or custom attribute"),
  dataType: z
    .enum(ContactAttributeDataType)
    .meta({
      example: "string",
    })
    .describe("The data type of the attribute (string, number, date)"),
  workspaceId: z.cuid2().describe("The ID of the workspace this attribute belongs to"),
  // No `directoryId`: this documents the v2 responses, which never return a key's directory (decision 9).
}) satisfies z.ZodType<Omit<ContactAttributeKey, "directoryId">>;

ZContactAttributeKey.meta({
  id: "contactAttributeKey",
}).describe("Defines a possible attribute that can be assigned to contacts");
