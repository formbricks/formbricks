import { z } from "zod";
import { type TWithCalBookings } from "@formbricks/types/cal-booking";
import { ZId } from "@formbricks/types/common";
import {
  ZResponseChoiceIdsInput,
  ZResponseInput,
  ZResponseMarkLowQuality,
} from "@formbricks/types/responses";
import { ZResponseNotShownInput } from "@formbricks/types/surveys/not-shown";

export const ZResponseInputV2 = ZResponseInput.omit({ userId: true }).extend({
  choiceIds: ZResponseChoiceIdsInput.optional(),
  contactId: ZId.nullish(),
  recaptchaToken: z.string().nullish(),
  // ENG-6933: one way; see `ZResponseMarkLowQuality`.
  markLowQuality: ZResponseMarkLowQuality.optional(),
  // The survey's not-shown record (ENG-6936), as on the v1 client create.
  notShown: ZResponseNotShownInput.optional(),
});
// `TWithCalBookings` rides beside the parsed input, never in the schema: see `TResponseInput`.
export type TResponseInputV2 = z.infer<typeof ZResponseInputV2> & TWithCalBookings;
