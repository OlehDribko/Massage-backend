import type { BookingRules } from "./booking-rules.js";
import type { Tx } from "./calendar-transaction.js";
import {
  activeBookingTimes,
  blockTimes,
  dayScheduleOf,
  loadClosures,
  loadDaySchedule,
  loadBlocks,
  loadExceptions,
  loadWeekly,
} from "./schedule.repository.js";
import { bookingWindow, daySlots, windowDates, type Slot } from "./slots.js";
import { buildWorkingTime, leadTimeMet, type WorkingTime } from "./working-time.js";
import {
  addDays,
  daysBetween,
  localDateTimeOf,
  localDateTimeToInstant,
  minutesToMs,
  type LocalDate,
} from "./zoned-time.js";

/** Why a requested start cannot be booked (also returned to the client). */
export type UnavailableReason =
  /** Less than minLeadWorkingMinutes of working time from now. */
  | "too_soon"
  /** After the end of the local day today + horizonDays. */
  | "beyond_horizon"
  /** Not an offered start: outside working intervals, a closed date, not on the grid of its free stretch, after the latest start, or the session would not fit. */
  | "outside_schedule"
  /** Overlaps another booking or a block of the calendar, or their breaks. */
  | "taken";

export type StartCheck = { ok: true } | { ok: false; reason: UnavailableReason };

/**
 * Working time of the local dates from–to (inclusive), in four queries
 * (weekly rules, exceptions, closures, blocks), whatever the length of the range.
 */
export const loadWorkingTime = async (
  db: Tx,
  { from, to, timeZone }: { from: LocalDate; to: LocalDate; timeZone: string },
): Promise<WorkingTime> => {
  const weekly = await loadWeekly(db);
  const exceptions = await loadExceptions(db, { from, to });
  const closures = await loadClosures(db, { from, to });
  const blocks = await loadBlocks(db, {
    from: localDateTimeToInstant(from, 0, timeZone),
    to: localDateTimeToInstant(addDays(to, 1), 0, timeZone),
  });
  return buildWorkingTime({ from, to, weekly, exceptions, closures, blocks, timeZone });
};

/** Working time from today through the last bookable date: what the booking window of `now` needs. */
export const loadWindowWorkingTime = (db: Tx, now: Date, rules: BookingRules): Promise<WorkingTime> => {
  const { today, lastDate } = windowDates(now, rules);
  return loadWorkingTime(db, { from: today, to: lastDate, timeZone: rules.timeZone });
};

/**
 * Server-side check of a requested start, the same rules as the public
 * availability. Run inside the calendar transaction, so the answer holds
 * until the booking is written.
 */
export const checkStart = async (
  tx: Tx,
  {
    startsAt,
    durationMinutes,
    excludeBookingId,
    now,
    rules,
  }: { startsAt: Date; durationMinutes: number; excludeBookingId?: string; now: Date; rules: BookingRules },
): Promise<StartCheck> => {
  const working = await loadWindowWorkingTime(tx, now, rules);
  const window = bookingWindow(now, rules, working);
  // The same predicate as clientChangeAllowed (bookings/booking.rules.ts).
  if (!leadTimeMet(now, startsAt, working, rules.minLeadWorkingMinutes)) {
    return { ok: false, reason: "too_soon" };
  }
  if (startsAt.getTime() >= window.horizonEnd.getTime()) {
    return { ok: false, reason: "beyond_horizon" };
  }

  const date = localDateTimeOf(startsAt, rules.timeZone).date;
  // A closed date offers no starts, whatever its schedule says.
  const closed = (await loadClosures(tx, { from: date, to: date })).has(date);
  const intervals = closed ? [] : (await loadDaySchedule(tx, date)).intervals;
  // Bookings and blocks of that day decide where free stretches (and their grids) begin.
  const dayStart = localDateTimeToInstant(date, 0, rules.timeZone);
  const dayEnd = localDateTimeToInstant(addDays(date, 1), 0, rules.timeZone);
  const occupied = [
    ...(await activeBookingTimes(tx, {
      from: dayStart,
      to: dayEnd,
      ...(excludeBookingId === undefined ? {} : { excludeBookingId }),
    })),
    ...(await blockTimes(tx, { from: dayStart, to: dayEnd, breakMinutes: rules.breakMinutes })),
  ];
  const offered = daySlots({ date, intervals, durationMinutes, occupied, window, rules });
  if (offered.some((slot) => slot.startsAt.getTime() === startsAt.getTime())) {
    return { ok: true };
  }

  const blockedUntil = startsAt.getTime() + minutesToMs(durationMinutes + rules.breakMinutes);
  const overlapsBooking = occupied.some(
    (other) => startsAt.getTime() < other.blockedUntil.getTime() && other.startsAt.getTime() < blockedUntil,
  );
  return { ok: false, reason: overlapsBooking ? "taken" : "outside_schedule" };
};

export type AvailabilityDay = { date: LocalDate; slots: Slot[] };

export type Availability = { from: LocalDate; to: LocalDate; days: AvailabilityDay[] };

/**
 * Free starts per local date for a duration, clamped to [today, today +
 * horizonDays]. Uses only times of other bookings and of blocks, never who
 * booked them or what a block is.
 */
export const availableDays = async (
  db: Tx,
  {
    durationMinutes,
    from,
    to,
    now,
    rules,
  }: { durationMinutes: number; from?: LocalDate; to?: LocalDate; now: Date; rules: BookingRules },
): Promise<Availability> => {
  // The same working time and window as checkStart, so both always agree.
  const window = bookingWindow(now, rules, await loadWindowWorkingTime(db, now, rules));
  const first = from === undefined || daysBetween(window.today, from) < 0 ? window.today : from;
  const last = to === undefined || daysBetween(to, window.lastDate) < 0 ? window.lastDate : to;
  if (daysBetween(first, last) < 0) {
    return { from: first, to: last, days: [] };
  }

  const weekly = await loadWeekly(db);
  const exceptions = await loadExceptions(db, { from: first, to: last });
  const closures = await loadClosures(db, { from: first, to: last });
  const rangeStart = localDateTimeToInstant(first, 0, rules.timeZone);
  const rangeEnd = localDateTimeToInstant(addDays(last, 1), 0, rules.timeZone);
  const occupied = [
    ...(await activeBookingTimes(db, { from: rangeStart, to: rangeEnd })),
    ...(await blockTimes(db, { from: rangeStart, to: rangeEnd, breakMinutes: rules.breakMinutes })),
  ];

  const days: AvailabilityDay[] = [];
  for (let date = first; daysBetween(date, last) >= 0; date = addDays(date, 1)) {
    const intervals = closures.has(date) ? [] : dayScheduleOf(date, weekly, exceptions).intervals;
    days.push({ date, slots: daySlots({ date, intervals, durationMinutes, occupied, window, rules }) });
  }
  return { from: first, to: last, days };
};
