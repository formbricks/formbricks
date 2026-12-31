import { Prisma } from "@formbricks/database/prisma";
import { TContactAttributes } from "@formbricks/types/contact-attribute";
import { type TIngestFlag } from "@formbricks/types/embedded-data-ingest";
import { type TResponseChoiceIds, mergeResponseChoiceIds } from "@formbricks/types/response-provenance";
import { TClientResponseInput, TResponseMeta } from "@formbricks/types/responses";
import { calBookingsForAnswers } from "@/lib/response/cal-bookings";
import { normalizeResponseLanguage } from "@/lib/response/utils";

/**
 * `ingestFlags` is a separate parameter rather than a key on `responseInput` on purpose: it is
 * computed by the server from the incoming data (ENG-1845), and a client-sent flag list could claim
 * "no flags" — the same trust problem as the client's filtering. Keeping it out of `ZResponseInput`
 * makes that unrepresentable instead of a comment. Omitted means "no ingest boundary ran", which
 * leaves the column null; an empty array means "ran, nothing to report".
 */
export const buildResponseColumns = (
  // The client create input is `TResponseInput` plus the optional Mark as low quality flag (handled by
  // the caller, never written here) and not-shown record, so the management create, which parses
  // `ZResponseInput`, passes through here unchanged and never writes one.
  responseInput: TClientResponseInput,
  contact: { id: string; attributes: TContactAttributes } | null,
  ttc: Record<string, number>,
  ingestFlags?: readonly TIngestFlag[],
  validatedChoiceIds?: TResponseChoiceIds
) => {
  const {
    finished,
    endingId,
    data,
    language,
    meta,
    singleUseId,
    variables,
    calBookings,
    createdAt,
    updatedAt,
    notShown,
  } = responseInput;

  const keptCalBookings = calBookings && calBookingsForAnswers(calBookings, data);
  const storedMeta: TResponseMeta = { ...meta };
  // Only the explicit client contract writes collected identity. A management caller's arbitrary
  // metadata must not turn a label-only historical answer into a claimed respondent write-in.
  // Raw input is never trusted here; the writer supplies survey-validated identities separately.
  delete storedMeta.choiceIds;
  if (responseInput.choiceIds !== undefined) {
    storedMeta.choiceIds = mergeResponseChoiceIds(undefined, data, validatedChoiceIds, data);
  }

  return {
    finished: finished,
    endingId: endingId ?? null,
    data: data,
    language: normalizeResponseLanguage(language),
    ...(contact?.id && {
      contactAttributes: contact.attributes,
    }),
    ...((Boolean(meta) || responseInput.choiceIds !== undefined) &&
      ({ meta: storedMeta } as Prisma.JsonObject)),
    singleUseId,
    ...(variables && { variables }),
    // Any defined list is persisted, empty included: `null` has to keep meaning "no ingest boundary
    // ran" for the column's documented contract to hold, and on a create an omitted nullable field
    // is already `NULL` — so collapsing `[]` to `null` would make a checked-and-clean response
    // indistinguishable from a legacy one.
    ...(ingestFlags !== undefined && { ingestFlags: [...ingestFlags] }),
    // Set by the client routes only: the management routes parse their body with a schema that has no
    // such key, so they never write it. `data` is already without the not-shown answers, and a booking
    // is kept only while its answer is.
    ...(keptCalBookings && Object.keys(keptCalBookings).length > 0 && { calBookings: keptCalBookings }),
    // The survey's not-shown record (ENG-6936), stored as sent. Omitted leaves the column null: unknown.
    ...(notShown !== undefined && { notShown }),
    ttc: ttc,
    createdAt,
    updatedAt,
  };
};

export const buildPrismaResponseData = (
  ...args: Parameters<typeof buildResponseColumns>
): Prisma.ResponseCreateInput => {
  const [{ surveyId, displayId }, contact] = args;
  return {
    ...buildResponseColumns(...args),
    survey: { connect: { id: surveyId } },
    display: displayId ? { connect: { id: displayId } } : undefined,
    ...(contact?.id && { contact: { connect: { id: contact.id } } }),
  };
};
