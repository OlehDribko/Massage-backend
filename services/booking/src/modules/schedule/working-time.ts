import type { WeeklyInterval } from "./schedule.schema.js";
import { dayScheduleOf } from "./schedule.repository.js";
import { addDays, daysBetween, localDateTimeToInstant, type LocalDate } from "./zoned-time.js";
import type { MinuteInterval } from "./slots.js";

/**
 * Working time of the masseuse (pure, no I/O): the working intervals of the
 * schedule (weekly rules, or the exception of a date), without closed dates
 * and without calendar blocks. Bookings of other clients do not reduce it.
 * Nights, non-working hours, days off and closed dates do not count.
 * docs/booking.md, "Правила часу".
 *
 * Elapsed (real) time is used: a working interval is converted to instants
 * per date with the zoned-time helpers, so DST changes are handled.
 */

/** A stretch of working time, epoch ms, [start, end). */
export type WorkingSegment = { start: number; end: number };

/** Working time known for [from, to): sorted, non-overlapping segments. Outside it nothing is known. */
export type WorkingTime = { from: Date; to: Date; segments: WorkingSegment[] };

const MINUTE_MS = 60_000;

/**
 * Builds the working time of the local dates from–to (inclusive) from the
 * schedule data the availability already reads. Blocks take away their own
 * time [startsAt, endsAt) (not the break after them).
 */
export const buildWorkingTime = ({
  from,
  to,
  weekly,
  exceptions,
  closures,
  blocks,
  timeZone,
}: {
  from: LocalDate;
  to: LocalDate;
  weekly: WeeklyInterval[];
  exceptions: Map<LocalDate, MinuteInterval[]>;
  closures: ReadonlySet<LocalDate> | ReadonlyMap<LocalDate, unknown>;
  blocks: { startsAt: Date; endsAt: Date }[];
  timeZone: string;
}): WorkingTime => {
  const raw: WorkingSegment[] = [];
  for (let date = from; daysBetween(date, to) >= 0; date = addDays(date, 1)) {
    if (closures.has(date)) {
      continue;
    }
    for (const interval of dayScheduleOf(date, weekly, exceptions).intervals) {
      const start = localDateTimeToInstant(date, interval.startMinute, timeZone).getTime();
      const end = localDateTimeToInstant(date, interval.endMinute, timeZone).getTime();
      if (end > start) {
        raw.push({ start, end });
      }
    }
  }
  raw.sort((a, b) => a.start - b.start);

  // Merge touching or overlapping intervals (e.g. across midnight), then cut out the blocks.
  const merged: WorkingSegment[] = [];
  for (const segment of raw) {
    const last = merged.at(-1);
    if (last !== undefined && segment.start <= last.end) {
      last.end = Math.max(last.end, segment.end);
    } else {
      merged.push({ ...segment });
    }
  }
  const cuts = blocks
    .map((block) => ({ start: block.startsAt.getTime(), end: block.endsAt.getTime() }))
    .sort((a, b) => a.start - b.start);
  const segments: WorkingSegment[] = [];
  for (const segment of merged) {
    let start = segment.start;
    for (const cut of cuts) {
      if (cut.end <= start || cut.start >= segment.end) {
        continue;
      }
      if (cut.start > start) {
        segments.push({ start, end: cut.start });
      }
      start = Math.max(start, cut.end);
    }
    if (start < segment.end) {
      segments.push({ start, end: segment.end });
    }
  }

  return {
    from: localDateTimeToInstant(from, 0, timeZone),
    to: localDateTimeToInstant(addDays(to, 1), 0, timeZone),
    segments,
  };
};

/** Working minutes in [from, to) (fractional when the bounds are not whole minutes). */
export const workingMinutesBetween = (from: Date, to: Date, working: WorkingTime): number => {
  const a = from.getTime();
  const b = to.getTime();
  let total = 0;
  for (const segment of working.segments) {
    const start = Math.max(segment.start, a);
    const end = Math.min(segment.end, b);
    if (end > start) {
      total += end - start;
    }
  }
  return total / MINUTE_MS;
};

/**
 * The moment when `minutes` of working time have passed since `now`: the
 * earliest allowed start (inclusive), so a start S is allowed iff
 * workingMinutesBetween(now, S) >= minutes. null when the known working time
 * does not hold that much.
 */
export const earliestStart = (now: Date, working: WorkingTime, minutes: number): Date | null => {
  let needed = minutes * MINUTE_MS;
  for (const segment of working.segments) {
    const start = Math.max(segment.start, now.getTime());
    if (segment.end <= start) {
      continue;
    }
    if (segment.end - start >= needed) {
      return new Date(start + needed);
    }
    needed -= segment.end - start;
  }
  return null;
};

/**
 * The lead-time rule, the one predicate for both a new booking and
 * rescheduling: a start is far enough from now when at least `minutes` of
 * working time lie between them (exactly `minutes` is enough), i.e.
 * earliestStart(now) <= startsAt.
 */
export const leadTimeMet = (now: Date, startsAt: Date, working: WorkingTime, minutes: number): boolean => {
  const earliest = earliestStart(now, working, minutes);
  return earliest !== null && earliest.getTime() <= startsAt.getTime();
};

/**
 * The last moment (inclusive) at which a start `startsAt` still meets the
 * lead-time rule: `minutes` of working time counted back from the start;
 * where the count ends is the limit, also when it ends exactly at the
 * beginning of a working stretch. For every now:
 * now <= rescheduleUntil ⇔ leadTimeMet(now, startsAt).
 *
 * When the known working time before the start holds less than `minutes`,
 * the limit is `working.from` (before every caller's now: callers load
 * their working time from days before now).
 */
export const rescheduleUntil = (startsAt: Date, working: WorkingTime, minutes: number): Date => {
  const limit = startsAt.getTime();
  let needed = minutes * MINUTE_MS;
  for (let index = working.segments.length - 1; index >= 0; index -= 1) {
    const segment = working.segments[index];
    if (segment === undefined || segment.start >= limit) {
      continue;
    }
    const end = Math.min(segment.end, limit);
    const length = end - segment.start;
    if (length >= needed) {
      return new Date(end - needed);
    }
    needed -= length;
  }
  return working.from;
};
