import type { PrismaClient, ScheduleBlock } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { BookingRules } from "./booking-rules.js";
import type { CalendarTransaction, Tx } from "./calendar-transaction.js";
import {
  activeBookingTimes,
  dayScheduleOf,
  deleteClosures,
  deleteException,
  loadClosures,
  loadClosuresOf,
  loadBlocks,
  loadExceptions,
  loadWeekly,
  putClosures,
  putDays,
  putException,
  replaceWeekly,
} from "./schedule.repository.js";
import type { DayChange, WeeklyInterval } from "./schedule.schema.js";
import { fitsWorkingIntervals, type MinuteInterval } from "./slots.js";
import { addDays, daysBetween, isoWeekday, localDateTimeOf, localDateTimeToInstant, type LocalDate } from "./zoned-time.js";

export type ScheduleConflict = { bookingId: string; startsAt: string; endsAt: string; serviceName: string };

/**
 * One date for the admin calendar:
 * - intervals / source: the schedule of the date (its exception, else the
 *   weekly rule) — also what the date returns to when a closure is removed;
 * - closure: the date is closed for new bookings and moves (ScheduleClosure);
 * - effective: what can be booked: nothing while closed, else the schedule
 *   (working hours; blocks are listed apart and not cut out of it);
 * - blocks: blocks of the calendar overlapping the date, by start.
 */
export type DayView = {
  date: LocalDate;
  weekday: number;
  intervals: MinuteInterval[];
  source: "weekly" | "exception";
  closure: { closedAt: Date } | null;
  effective: MinuteInterval[];
  blocks: ScheduleBlock[];
};

/** A confirmed booking, not yet ended, on one of the dates of a closure. */
export type BookingOnDate = ScheduleConflict & { date: LocalDate };

export type ScheduleService = ReturnType<typeof createScheduleService>;

/**
 * Weekly schedule and date exceptions (admin). A change never cancels or
 * damages a booking. Two steps (owner's decision 2026-12-11): if an active
 * booking (not yet ended) would no longer lie inside the working intervals
 * of its date, the change is refused with 409 SCHEDULE_CONFLICT listing
 * those bookings; the same change with keepBookings is saved and returns
 * them (`bookings`) so the admin can contact the clients. The bookings stay
 * valid as they are (no write, no event, no email); new hours apply to new
 * bookings and moves at once. A booking already left outside is listed again
 * by every later change of its date. Checked and written under the calendar
 * lock, so no booking can slip in between.
 */
export const createScheduleService = ({
  prisma,
  calendar,
  rules,
  now,
}: {
  prisma: PrismaClient;
  calendar: CalendarTransaction;
  rules: BookingRules;
  now: () => Date;
}) => {
  const localDateOf = (instant: Date): LocalDate => localDateTimeOf(instant, rules.timeZone).date;

  /**
   * Active bookings (not yet ended) that would not fit the new intervals of
   * their date. `newIntervalsOf` returns undefined for dates the change does
   * not touch.
   */
  const conflictsWith = async (
    tx: Tx,
    newIntervalsOf: (date: LocalDate) => MinuteInterval[] | undefined,
  ): Promise<BookingOnDate[]> => {
    const current = now();
    const bookings = await activeBookingTimes(tx, { from: current });
    return bookings
      .filter((booking) => {
        if (booking.endsAt.getTime() <= current.getTime()) {
          return false;
        }
        const date = localDateOf(booking.startsAt);
        const intervals = newIntervalsOf(date);
        return intervals !== undefined && !fitsWorkingIntervals(booking, date, intervals, rules.timeZone);
      })
      .map((booking) => ({
        bookingId: booking.id,
        date: localDateOf(booking.startsAt),
        startsAt: booking.startsAt.toISOString(),
        endsAt: booking.endsAt.toISOString(),
        serviceName: booking.serviceName,
      }));
  };

  /**
   * Without keepBookings, bookings left outside refuse the change (409, the
   * conflicts as before, without `date`); with it they are returned to be
   * listed in the response.
   */
  const outsideBookings = (outside: BookingOnDate[], keepBookings: boolean): BookingOnDate[] => {
    if (outside.length > 0 && !keepBookings) {
      const conflicts: ScheduleConflict[] = outside.map(({ bookingId, startsAt, endsAt, serviceName }) => ({ bookingId, startsAt, endsAt, serviceName }));
      throw new AppError(409, "The change would leave active bookings outside the working hours; resolve them first", {
        code: "SCHEDULE_CONFLICT",
        details: { conflicts },
      });
    }
    return outside;
  };

  const getWeekly = (): Promise<WeeklyInterval[]> => loadWeekly(prisma);

  const listExceptions = (range: { from: LocalDate; to?: LocalDate }) => loadExceptions(prisma, range);

  /**
   * Replaces the whole weekly schedule. Dates with an exception are not
   * affected by it. Returns the bookings left outside (with keepBookings).
   */
  const setWeekly = (intervals: WeeklyInterval[], keepBookings: boolean): Promise<BookingOnDate[]> =>
    calendar(async (tx) => {
      const exceptions = await loadExceptions(tx, { from: localDateOf(now()) });
      const bookings = outsideBookings(
        await conflictsWith(tx, (date) =>
          exceptions.has(date) ? undefined : dayScheduleOf(date, intervals, new Map()).intervals,
        ),
        keepBookings,
      );
      await replaceWeekly(tx, intervals);
      return bookings;
    });

  /** Own intervals for one date; [] = day off. Returns the bookings left outside (with keepBookings). */
  const setException = (date: LocalDate, intervals: MinuteInterval[], keepBookings: boolean): Promise<BookingOnDate[]> =>
    calendar(async (tx) => {
      const bookings = outsideBookings(
        await conflictsWith(tx, (bookingDate) => (bookingDate === date ? intervals : undefined)),
        keepBookings,
      );
      await putException(tx, date, intervals);
      return bookings;
    });

  /**
   * Back to the weekly rule for that date (removed: false when there was no
   * exception). Returns the bookings left outside (with keepBookings).
   */
  const removeException = (date: LocalDate, keepBookings: boolean): Promise<{ removed: boolean; bookings: BookingOnDate[] }> =>
    calendar(async (tx) => {
      const weekly = await loadWeekly(tx);
      const bookings = outsideBookings(
        await conflictsWith(tx, (bookingDate) =>
          bookingDate === date ? dayScheduleOf(date, weekly, new Map()).intervals : undefined,
        ),
        keepBookings,
      );
      return { removed: await deleteException(tx, date), bookings };
    });

  const dayStart = (date: LocalDate): Date => localDateTimeToInstant(date, 0, rules.timeZone);

  /** Blocks overlapping any of the local dates first–last. */
  const blocksOf = (db: Tx, first: LocalDate, last: LocalDate): Promise<ScheduleBlock[]> =>
    loadBlocks(db, { from: dayStart(first), to: dayStart(addDays(last, 1)) });

  const daysOf = (
    dates: LocalDate[],
    weekly: WeeklyInterval[],
    exceptions: Map<LocalDate, MinuteInterval[]>,
    closures: Map<LocalDate, Date>,
    blocks: ScheduleBlock[],
  ): DayView[] =>
    dates.map((date) => {
      const schedule = dayScheduleOf(date, weekly, exceptions);
      const closedAt = closures.get(date);
      const from = dayStart(date).getTime();
      const to = dayStart(addDays(date, 1)).getTime();
      return {
        date,
        weekday: isoWeekday(date),
        ...schedule,
        closure: closedAt === undefined ? null : { closedAt },
        effective: closedAt === undefined ? schedule.intervals : [],
        blocks: blocks.filter((block) => block.startsAt.getTime() < to && block.endsAt.getTime() > from),
      };
    });

  /** Every date of [from, to] (a week, a month): its schedule, closure and what can be booked. */
  const getDays = async (range: { from: LocalDate; to: LocalDate }): Promise<DayView[]> => {
    const dates = Array.from({ length: daysBetween(range.from, range.to) + 1 }, (_, index) => addDays(range.from, index));
    return daysOf(
      dates,
      await loadWeekly(prisma),
      await loadExceptions(prisma, range),
      await loadClosures(prisma, range),
      await blocksOf(prisma, range.from, range.to),
    );
  };

  /** Current views of some dates, read inside the transaction that changed them. */
  const viewsOf = async (tx: Tx, dates: LocalDate[]): Promise<DayView[]> => {
    const sorted = [...new Set(dates)].sort();
    const first = sorted[0];
    const last = sorted.at(-1);
    if (first === undefined || last === undefined) {
      return [];
    }
    const exceptions = await loadExceptions(tx, { from: first, to: last });
    return daysOf(sorted, await loadWeekly(tx), exceptions, await loadClosuresOf(tx, sorted), await blocksOf(tx, first, last));
  };

  /**
   * Closes the dates for new bookings and moves, all at once, under the
   * calendar lock; closing a closed date again changes nothing. Existing
   * bookings stay valid and are not checked against the closure (no
   * SCHEDULE_CONFLICT, no cancellation): they are returned so the admin can
   * contact the clients. Time freed later on these dates stays closed.
   */
  const closeDates = (dates: LocalDate[]): Promise<{ days: DayView[]; bookings: BookingOnDate[] }> =>
    calendar(async (tx) => {
      await putClosures(tx, dates);
      const current = now();
      const selected = new Set(dates);
      const bookings = (await activeBookingTimes(tx, { from: current }))
        .filter((booking) => booking.endsAt.getTime() > current.getTime() && selected.has(localDateOf(booking.startsAt)))
        .map((booking) => ({
          bookingId: booking.id,
          date: localDateOf(booking.startsAt),
          startsAt: booking.startsAt.toISOString(),
          endsAt: booking.endsAt.toISOString(),
          serviceName: booking.serviceName,
        }));
      return { days: await viewsOf(tx, dates), bookings };
    });

  /**
   * Removes only the closures of the dates; their schedule (exception or
   * weekly rule) applies again, which may itself have no hours. Reopening an
   * open date changes nothing.
   */
  const reopenDates = (dates: LocalDate[]): Promise<DayView[]> =>
    calendar(async (tx) => {
      await deleteClosures(tx, dates);
      return viewsOf(tx, dates);
    });

  /**
   * Several dates at once, all or nothing: own intervals ([] = day off) or
   * back to the weekly rule. Without keepBookings refused as a whole if an
   * active booking of any of them would fall outside. Returns the hours now
   * in effect on these dates and the bookings left outside.
   */
  const setDays = (changes: DayChange[], keepBookings: boolean): Promise<{ days: DayView[]; bookings: BookingOnDate[] }> =>
    calendar(async (tx) => {
      const weekly = await loadWeekly(tx);
      const exceptions = new Map<LocalDate, MinuteInterval[]>();
      const backToWeekly: LocalDate[] = [];
      for (const change of changes) {
        if (change.kind === "exception") {
          exceptions.set(change.date, change.intervals);
        } else {
          backToWeekly.push(change.date);
        }
      }
      const changed = new Set(changes.map((change) => change.date));
      const bookings = outsideBookings(
        await conflictsWith(tx, (date) => (changed.has(date) ? dayScheduleOf(date, weekly, exceptions).intervals : undefined)),
        keepBookings,
      );
      await putDays(tx, { exceptions, weekly: backToWeekly });
      return { days: await viewsOf(tx, [...changed]), bookings };
    });

  return { getWeekly, listExceptions, setWeekly, setException, removeException, getDays, setDays, closeDates, reopenDates };
};
