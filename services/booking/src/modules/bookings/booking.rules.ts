import type { BookingRules } from "../schedule/booking-rules.js";
import { rescheduleUntil, type WorkingTime } from "../schedule/working-time.js";
import { addDays, daysBetween, localDateTimeOf, type LocalDate } from "../schedule/zoned-time.js";

/**
 * Time rules of an existing booking (pure, evaluated with the server clock).
 */

/**
 * How far before the earliest date concerned the working time is read for
 * the reschedule limit. Two working hours are normally found within a day
 * or two; a month covers long holidays. If even a month before the start
 * holds no more than two working hours, the limit falls before it, i.e.
 * already passed (see rescheduleUntil).
 */
export const RESCHEDULE_LOOKBACK_DAYS = 31;

/**
 * Local dates whose working time decides the reschedule limits of bookings
 * starting at `startsAts`, evaluated at `now`: from LOOKBACK days before the
 * earlier of today and the first start, through the last start. Covers now,
 * so every limit is exact or (when the fallback applies) already past.
 */
export const rescheduleRange = (
  now: Date,
  startsAts: Date[],
  rules: BookingRules,
): { from: LocalDate; to: LocalDate } => {
  const today = localDateTimeOf(now, rules.timeZone).date;
  let first = today;
  let last = today;
  for (const startsAt of startsAts) {
    const date = localDateTimeOf(startsAt, rules.timeZone).date;
    if (daysBetween(date, first) > 0) {
      first = date;
    }
    if (daysBetween(last, date) > 0) {
      last = date;
    }
  }
  return { from: addDays(first, -RESCHEDULE_LOOKBACK_DAYS), to: last };
};

/**
 * The moment after which the client can no longer move the booking
 * (exclusive): while now is before it, strictly more than
 * minLeadWorkingMinutes of working time remain before the start; exactly
 * two working hours is too late. `working` must cover rescheduleRange.
 */
export const rescheduleDeadline = (startsAt: Date, rules: BookingRules, working: WorkingTime): Date =>
  rescheduleUntil(startsAt, working, rules.minLeadWorkingMinutes);

/** Rescheduling: allowed while now < rescheduleDeadline. */
export const rescheduleAllowed = (startsAt: Date, now: Date, rules: BookingRules, working: WorkingTime): boolean =>
  now.getTime() < rescheduleDeadline(startsAt, rules, working).getTime();

/** Cancelling (client or admin): any time before the start, even a minute before; never from the start on. */
export const cancellationAllowed = (startsAt: Date, now: Date): boolean => now.getTime() < startsAt.getTime();

export type BookingPhase = "upcoming" | "in_progress" | "finished" | "cancelled";

export const phaseOf = (
  booking: { status: "confirmed" | "cancelled"; startsAt: Date; endsAt: Date },
  now: Date,
): BookingPhase => {
  if (booking.status === "cancelled") {
    return "cancelled";
  }
  if (now.getTime() < booking.startsAt.getTime()) {
    return "upcoming";
  }
  return now.getTime() < booking.endsAt.getTime() ? "in_progress" : "finished";
};
