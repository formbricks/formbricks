import { z } from "zod";
import { ZUser } from "@formbricks/database/zod/users";
import { ZGetFilter } from "@/modules/api/v2/types/api-filter";

export const ZGetUsersFilter = ZGetFilter.extend({
  id: z.string().optional(),
  email: z.string().optional(),
}).refine(
  (data) => {
    if (data.startDate && data.endDate && data.startDate > data.endDate) {
      return false;
    }
    return true;
  },
  {
    message: "startDate must be before endDate",
  }
);

export type TGetUsersFilter = z.infer<typeof ZGetUsersFilter>;

// Doc-only overrides: runtime validation is unchanged, so what the API accepts and refuses stays the same.
// The server trims the name before matching it, so a request may carry surrounding whitespace.
const requestNameOpenApiMeta = {
  override: { pattern: String.raw`^\s*[\p{L}\p{M},.&()\d'-][\p{L}\p{M} ',.&()\d-]*\s*$` },
};
// `assertCanAssignRole` never enables dashboard_viewer on the `managementApi` channel, so the route answers 403
// for it; the request enum leaves it out.
const requestRoleOpenApiMeta = {
  override: { enum: ZUser.shape.role.options.filter((role) => role !== "dashboard_viewer") },
};

export const ZUserInput = ZUser.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  lastLoginAt: true,
}).extend({
  name: ZUser.shape.name.meta(requestNameOpenApiMeta),
  role: ZUser.shape.role.meta(requestRoleOpenApiMeta),
  isActive: ZUser.shape.isActive.optional(),
});

export type TUserInput = z.infer<typeof ZUserInput>;

export const ZUserInputPatch = ZUserInput.extend({
  // Override specific fields to be optional
  name: ZUserInput.shape.name.optional(),
  role: ZUserInput.shape.role.optional(),
  teams: ZUser.shape.teams.optional(),
  isActive: ZUser.shape.isActive.optional(),
});

export type TUserInputPatch = z.infer<typeof ZUserInputPatch>;
