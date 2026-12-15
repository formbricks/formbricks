import { z } from "zod";
import { ZContactAttributeKey } from "@formbricks/database/zod/contact-attribute-keys";
import { isSafeIdentifier } from "@formbricks/types/safe-identifier";
import { ZGetFilter } from "@/modules/api/v2/types/api-filter";
import {
  getReservedFutureDefaultAttributeKeyIssue,
  isReservedFutureDefaultAttributeKey,
} from "@/modules/ee/contacts/lib/attribute-key-policy";

export const ZGetContactAttributeKeysFilter = ZGetFilter.extend({})
  .refine(
    (data) => {
      if (data.startDate && data.endDate && data.startDate > data.endDate) {
        return false;
      }
      return true;
    },
    {
      message: "startDate must be before endDate",
    }
  )
  .describe("Filter for retrieving contact attribute keys");

export type TGetContactAttributeKeysFilter = z.infer<typeof ZGetContactAttributeKeysFilter>;

export const ZContactAttributeKeyInput = ZContactAttributeKey.pick({
  key: true,
  name: true,
  description: true,
  workspaceId: true,
})
  .extend({
    dataType: ZContactAttributeKey.shape.dataType.optional(),
    workspaceId: ZContactAttributeKey.shape.workspaceId
      .optional()
      .describe(
        "The ID of the workspace this attribute belongs to. Provide either workspaceId or environmentId; workspaceId takes precedence when both are present."
      ),
    environmentId: z.cuid2().optional().meta({
      deprecated: true,
      description:
        "Deprecated alias for workspaceId. Provide either workspaceId or environmentId; workspaceId takes precedence when both are present.",
    }),
  })
  .superRefine((data, ctx) => {
    if (!data.workspaceId && !data.environmentId) {
      ctx.addIssue({
        code: "custom",
        message: "Either workspaceId or environmentId must be provided",
        path: ["workspaceId"],
      });
    }

    // Enforce safe identifier format for key
    if (!isSafeIdentifier(data.key)) {
      ctx.addIssue({
        code: "custom",
        message:
          "Key must be a safe identifier: only lowercase letters, numbers, and underscores, and must start with a letter",
        path: ["key"],
      });
    }

    if (isReservedFutureDefaultAttributeKey(data.key)) {
      ctx.addIssue({
        code: "custom",
        message: getReservedFutureDefaultAttributeKeyIssue([data.key]),
        path: ["key"],
      });
    }
  })
  .meta({
    id: "contactAttributeKeyInput",
    description: "Input data for creating or updating a contact attribute",
  });

export type TContactAttributeKeyInput = z.infer<typeof ZContactAttributeKeyInput>;

// Route-level schema — both IDs are required; bodyTransform resolves the missing one before validation.
export const ZContactAttributeKeyCreateInput = ZContactAttributeKey.pick({
  key: true,
  name: true,
  description: true,
})
  .extend({
    workspaceId: z
      .cuid2()
      .describe(
        "The ID of the workspace this attribute belongs to. Provide either workspaceId or environmentId; workspaceId takes precedence when both are present."
      ),
    environmentId: z.cuid2().optional().meta({
      deprecated: true,
      description:
        "Deprecated alias for workspaceId. Provide either workspaceId or environmentId; workspaceId takes precedence when both are present.",
    }),
    dataType: ZContactAttributeKey.shape.dataType.optional(),
  })
  .superRefine((data, ctx) => {
    if (!isSafeIdentifier(data.key)) {
      ctx.addIssue({
        code: "custom",
        message:
          "Key must be a safe identifier: only lowercase letters, numbers, and underscores, and must start with a letter",
        path: ["key"],
      });
    }

    if (isReservedFutureDefaultAttributeKey(data.key)) {
      ctx.addIssue({
        code: "custom",
        message: getReservedFutureDefaultAttributeKeyIssue([data.key]),
        path: ["key"],
      });
    }
  })
  .meta({
    id: "contactAttributeKeyCreateInput",
    description: "Input data for creating a contact attribute key",
  });

export type TContactAttributeKeyCreateInput = z.infer<typeof ZContactAttributeKeyCreateInput>;
