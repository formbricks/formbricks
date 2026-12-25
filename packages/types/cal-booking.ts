import { z } from "zod";
import { CAL_BOOKED_STATUS, type TCalBooking, type TCalBookingsByQuestionId } from "./cal-booking-record";

export {
  CAL_BOOKED_STATUS,
  MAX_CAL_BOOKING_VALUE_LENGTH,
  buildCalBooking,
  buildCalBookingFromLegacyEvent,
  sanitizeCalBooking,
  type TCalBooking,
  type TCalBookingEventData,
  type TCalBookingsByQuestionId,
  type TCalLegacyBookingEventData,
} from "./cal-booking-record";

/** The stored booking as a schema, for the places that parse one (the webhook delivery job). */
export const ZCalBooking = z.object({
  status: z.literal(CAL_BOOKED_STATUS),
  uid: z.string().optional(),
  title: z.string().optional(),
  startTime: z.string().optional(),
  endTime: z.string().optional(),
  eventTypeId: z.string().optional(),
  bookingStatus: z.string().optional(),
  paymentRequired: z.string().optional(),
  isRecurring: z.string().optional(),
  videoCallUrl: z.string().optional(),
}) satisfies z.ZodType<TCalBooking>;

export const ZCalBookingsByQuestionId = z.record(z.string(), ZCalBooking);

/**
 * Bookings the server pulled out of a response's `data`, carried beside the input that holds the rest.
 * Deliberately not part of `ZResponseInput` / `ZResponseUpdateInput`: the routes derive it from the survey
 * and the incoming data, so a body that names it is stripped by the parse and can never reach the column.
 */
export type TWithCalBookings = { calBookings?: TCalBookingsByQuestionId };
