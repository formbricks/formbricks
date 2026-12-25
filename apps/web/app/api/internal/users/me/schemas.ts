import { z } from "zod";
import { ZUserName, ZUserPersonalInfoUpdateInput } from "@formbricks/types/user";
import { SIGNUP_NAME_MAX } from "@/modules/auth/signup/lib/signup-input";

/**
 * `PATCH /api/internal/users/me` body. A changed email needs the current password (checked by the
 * operation). The name gets the cap a sign-up gives it; `ZUserName` has no upper bound of its own.
 */
export const ZProfilePatchBody = ZUserPersonalInfoUpdateInput.extend({
  name: ZUserName.max(SIGNUP_NAME_MAX).optional(),
}).strict();
export type TProfilePatchBody = z.infer<typeof ZProfilePatchBody>;

const MAX_NOTIFICATION_TARGET_LENGTH = 128;
export const ZNotificationTargetId = z.cuid2().max(MAX_NOTIFICATION_TARGET_LENGTH);

/**
 * `PATCH /api/internal/users/me/notification-settings` body: one switch, applied on the server to the stored
 * settings, so a request can't write back a whole settings object copied from a stale page. The service checks the
 * switch against the caller's current view while holding the user row lock.
 */
export const ZNotificationSettingPatchBody = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("alert"),
      surveyId: ZNotificationTargetId,
      enabled: z.boolean(),
      expectedUserId: ZNotificationTargetId.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("organizationEmails"),
      organizationId: ZNotificationTargetId,
      subscribed: z.boolean(),
      expectedUserId: ZNotificationTargetId.optional(),
    })
    .strict(),
]);
export type TNotificationSettingPatchBody = z.infer<typeof ZNotificationSettingPatchBody>;
