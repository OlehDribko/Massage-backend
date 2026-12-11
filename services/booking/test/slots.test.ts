import { describe, expect, it } from "vitest";
import { adminCancellationAllowed, clientChangeAllowed, clientChangeDeadline, phaseOf } from "../src/modules/bookings/booking.rules.js";
import { DEFAULT_BOOKING_RULES as RULES } from "../src/modules/schedule/booking-rules.js";
import { keepBookingsQuerySchema, scheduleDaysSchema, scheduleExceptionSchema, weeklyScheduleSchema } from "../src/modules/schedule/schedule.schema.js";
import {
  bookingWindow,
  daySlots,
  fitsWorkingIntervals,
  type MinuteInterval,
  type OccupiedTime,
} from "../src/modules/schedule/slots.js";
import type { WorkingTime } from "../src/modules/schedule/working-time.js";
import { localDateTimeToInstant } from "../src/modules/schedule/zoned-time.js";

const PARIS = "Europe/Paris";
const local = (date: string, hhmm: string): Date => {
  const [h = "0", m = "0"] = hhmm.split(":");
  return localDateTimeToInstant(date, Number(h) * 60 + Number(m), PARIS);
};
const iv = (from: string, to: string): MinuteInterval => {
  const minutes = (value: string) => {
    const [h = "0", m = "0"] = value.split(":");
    return Number(h) * 60 + Number(m);
  };
  return { startMinute: minutes(from), endMinute: minutes(to) };
};
const occupied = (date: string, from: string, durationMinutes: number): OccupiedTime => {
  const startsAt = local(date, from);
  return { startsAt, blockedUntil: new Date(startsAt.getTime() + (durationMinutes + RULES.breakMinutes) * 60_000) };
};
const localStarts = (_date: string, slots: { startsAt: Date }[]): string[] =>
  slots.map((slot) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: PARIS, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(slot.startsAt),
  );

/**
 * Working time without gaps from `now` for 60 days: the lead (2 working
 * hours) is then exactly 2 h, enough for the grid tests here. The working
 * time rules themselves are in working-time.test.ts.
 */
const continuous = (now: Date): WorkingTime => ({
  from: now,
  to: new Date(now.getTime() + 60 * 86_400_000),
  segments: [{ start: now.getTime(), end: now.getTime() + 60 * 86_400_000 }],
});
const windowAt = (now: Date, rules = RULES) => bookingWindow(now, rules, continuous(now));

// "now" far enough before the dates used so lead time and horizon do not interfere.
const NOW = new Date("2027-03-01T06:00:00Z");
const WINDOW = windowAt(NOW);
const slotsOf = (date: string, intervals: MinuteInterval[], durationMinutes: number, taken: OccupiedTime[] = []) =>
  localStarts(date, daySlots({ date, intervals, durationMinutes, occupied: taken, window: WINDOW, rules: RULES }));

describe("possible starts (15-minute grid, session fits the interval, latest start 19:00)", () => {
  it("steps every 15 minutes from the interval start; the session must end inside the interval", () => {
    expect(slotsOf("2027-03-02", [iv("09:00", "10:30")], 60)).toEqual(["09:00", "09:15", "09:30"]);
    // Grid follows the interval start.
    expect(slotsOf("2027-03-02", [iv("09:10", "10:40")], 60)).toEqual(["09:10", "09:25", "09:40"]);
  });

  it("never offers a start after 19:00, whatever the interval or duration", () => {
    const evening = slotsOf("2027-03-02", [iv("18:00", "22:00")], 90);
    expect(evening.at(-1)).toBe("19:00");
    expect(evening).not.toContain("19:15");
    // 90 minutes at 19:00 ends at 20:30: offered only if the interval reaches 20:30.
    expect(slotsOf("2027-03-02", [iv("18:00", "20:00")], 90).at(-1)).toBe("18:30");
    expect(slotsOf("2027-03-02", [iv("18:00", "20:30")], 90).at(-1)).toBe("19:00");
  });

  it("does not run into a lunch break between intervals", () => {
    const day = slotsOf("2027-03-02", [iv("09:00", "13:00"), iv("14:00", "18:00")], 60);
    expect(day).toContain("12:00");
    expect(day).not.toContain("12:15");
    expect(day).toContain("14:00");
  });

  it("keeps one 15-minute break between sessions (not 15 before plus 15 after)", () => {
    // Booked 10:00–11:00: occupied until 11:15.
    const day = slotsOf("2027-03-02", [iv("08:00", "13:00")], 60, [occupied("2027-03-02", "10:00", 60)]);
    // Before: the session must end by 09:45 → last start 08:45.
    expect(day.slice(0, 4)).toEqual(["08:00", "08:15", "08:30", "08:45"]);
    expect(day).not.toContain("09:00");
    // After: exactly when the break ends.
    expect(day[4]).toBe("11:15");
    // The last session may end exactly at the interval end (no break needed after it).
    expect(day.at(-1)).toBe("12:00");
  });

  it("the grid restarts after the break: a session ending 14:10 leaves 14:25, not 14:30", () => {
    // 55-minute booking 13:15–14:10, break until 14:25.
    const day = slotsOf("2027-03-02", [iv("09:00", "18:00")], 60, [occupied("2027-03-02", "13:15", 55)]);
    expect(day).toContain("14:25");
    expect(day).toContain("14:40");
    expect(day).not.toContain("14:30");
    // Before the booking the grid still follows the interval start; 12:00 + 60 + 15 = 13:15.
    expect(day).toContain("12:00");
    expect(day).not.toContain("12:15");
  });

  it("two bookings: each free stretch has its own grid; a gap too short for the session offers nothing", () => {
    // 09:00–10:00 (break to 10:15) and 11:00–12:00: 10:15 + 60 + 15 = 11:30 > 11:00.
    const day = slotsOf("2027-03-02", [iv("09:00", "14:00")], 60, [
      occupied("2027-03-02", "09:00", 60),
      occupied("2027-03-02", "11:00", 60),
    ]);
    expect(day).toEqual(["12:15", "12:30", "12:45", "13:00"]);
    // A 30-minute session fits in the gap: 10:15 + 30 + 15 = 11:00.
    const short = slotsOf("2027-03-02", [iv("09:00", "14:00")], 30, [
      occupied("2027-03-02", "09:00", 60),
      occupied("2027-03-02", "11:00", 60),
    ]);
    expect(short.slice(0, 2)).toEqual(["10:15", "12:15"]);
  });

  it("an empty day (day off) has no starts", () => {
    expect(slotsOf("2027-03-02", [], 60)).toEqual([]);
  });

  it("handles daylight saving days with real offsets", () => {
    const spring = daySlots({ date: "2027-03-28", intervals: [iv("09:00", "10:00")], durationMinutes: 60, occupied: [], window: windowAt(new Date("2027-03-20T00:00:00Z")), rules: RULES });
    expect(spring.map((slot) => slot.startsAt.toISOString())).toEqual(["2027-03-28T07:00:00.000Z"]);
    const autumn = daySlots({ date: "2027-10-31", intervals: [iv("09:00", "10:00")], durationMinutes: 60, occupied: [], window: windowAt(new Date("2027-10-20T00:00:00Z")), rules: RULES });
    expect(autumn.map((slot) => slot.startsAt.toISOString())).toEqual(["2027-10-31T08:00:00.000Z"]);
    // An interval over the spring gap (01:00–04:00 local) lasts 2 real hours.
    const gap = daySlots({ date: "2027-03-28", intervals: [iv("01:00", "04:00")], durationMinutes: 60, occupied: [], window: windowAt(new Date("2027-03-20T00:00:00Z"), { ...RULES, slotStepMinutes: 60 }), rules: { ...RULES, slotStepMinutes: 60 } });
    expect(gap.map((slot) => slot.startsAt.toISOString())).toEqual(["2027-03-28T00:00:00.000Z", "2027-03-28T01:00:00.000Z"]);
  });
});

describe("minimum lead time and horizon (end of local day today + 45)", () => {
  it("the earliest start is inclusive: a start exactly at it is offered; one minute later it is not", () => {
    const now = new Date("2027-03-02T16:00:00Z"); // 17:00 Paris; continuous working time → lead = 2 h
    const window = windowAt(now);
    expect(window.earliestStart.toISOString()).toBe("2027-03-02T18:00:00.000Z"); // 19:00 Paris
    const starts = daySlots({ date: "2027-03-02", intervals: [iv("18:30", "21:00")], durationMinutes: 60, occupied: [], window, rules: RULES });
    expect(localStarts("2027-03-02", starts)).toEqual(["19:00"]);
    const later = windowAt(new Date(now.getTime() + 60_000));
    expect(daySlots({ date: "2027-03-02", intervals: [iv("18:30", "21:00")], durationMinutes: 60, occupied: [], window: later, rules: RULES })).toEqual([]);
  });

  it("allows starts until the end of the local day today + 45, never the day after", () => {
    const now = new Date("2027-03-01T22:30:00Z"); // 23:30 Paris on 03-01
    const window = windowAt(now);
    expect(window.today).toBe("2027-03-01");
    expect(window.lastDate).toBe("2027-04-15");
    expect(window.horizonEnd.toISOString()).toBe(local("2027-04-16", "00:00").toISOString());
    const last = daySlots({ date: "2027-04-15", intervals: [iv("09:00", "10:00")], durationMinutes: 60, occupied: [], window, rules: RULES });
    expect(last).toHaveLength(1);
    const after = daySlots({ date: "2027-04-16", intervals: [iv("09:00", "10:00")], durationMinutes: 60, occupied: [], window, rules: RULES });
    expect(after).toEqual([]);
  });
});

describe("existing booking rules", () => {
  const start = new Date("2027-03-10T09:00:00Z");
  const minus = (ms: number) => new Date(start.getTime() - ms);
  const H2 = 2 * 3_600_000;

  it("the client's changes (moving and cancelling) need at least 2 working hours, like a new booking; exactly 2 is enough (continuous working time)", () => {
    const working = continuous(new Date("2027-03-01T00:00:00Z"));
    expect(clientChangeAllowed(start, minus(H2 + 1), RULES, working)).toBe(true);
    expect(clientChangeAllowed(start, minus(H2), RULES, working)).toBe(true);
    expect(clientChangeAllowed(start, minus(H2 - 1), RULES, working)).toBe(false);
  });

  it("one limit for both client actions: the deadline is the last allowed moment (inclusive)", () => {
    const working = continuous(new Date("2027-03-01T00:00:00Z"));
    const until = clientChangeDeadline(start, RULES, working);
    expect(until).toEqual(minus(H2));
    expect(clientChangeAllowed(start, until, RULES, working)).toBe(true);
    expect(clientChangeAllowed(start, new Date(until.getTime() + 1), RULES, working)).toBe(false);
  });

  it("the admin cancels until the start, even a minute before, never from the start on", () => {
    expect(adminCancellationAllowed(start, minus(60_000))).toBe(true);
    expect(adminCancellationAllowed(start, minus(1))).toBe(true);
    expect(adminCancellationAllowed(start, start)).toBe(false);
    expect(adminCancellationAllowed(start, new Date(start.getTime() + 1))).toBe(false);
  });

  it("phase is derived from the clock", () => {
    const booking: { status: "confirmed" | "cancelled"; startsAt: Date; endsAt: Date } = {
      status: "confirmed",
      startsAt: start,
      endsAt: new Date(start.getTime() + 3_600_000),
    };
    expect(phaseOf(booking, minus(1))).toBe("upcoming");
    expect(phaseOf(booking, start)).toBe("in_progress");
    expect(phaseOf(booking, booking.endsAt)).toBe("finished");
    expect(phaseOf({ ...booking, status: "cancelled" }, minus(1))).toBe("cancelled");
  });

  it("a booking fits the schedule only inside one working interval", () => {
    const booking = { startsAt: local("2027-03-02", "12:30"), endsAt: local("2027-03-02", "13:30") };
    expect(fitsWorkingIntervals(booking, "2027-03-02", [iv("09:00", "14:00")], PARIS)).toBe(true);
    expect(fitsWorkingIntervals(booking, "2027-03-02", [iv("09:00", "13:00"), iv("13:00", "18:00")], PARIS)).toBe(false);
    expect(fitsWorkingIntervals(booking, "2027-03-02", [], PARIS)).toBe(false);
  });
});

describe("schedule input validation", () => {
  it("accepts HH:MM up to 24:00 and rejects overlaps and reversed intervals", () => {
    const ok = weeklyScheduleSchema.safeParse({ intervals: [{ weekday: 1, start: "09:00", end: "13:00" }, { weekday: 1, start: "14:00", end: "24:00" }] });
    expect(ok.success && ok.data).toEqual({
      intervals: [
        { weekday: 1, startMinute: 540, endMinute: 780 },
        { weekday: 1, startMinute: 840, endMinute: 1440 },
      ],
      keepBookings: false,
    });
    expect(weeklyScheduleSchema.safeParse({ intervals: [{ weekday: 1, start: "09:00", end: "13:00" }, { weekday: 1, start: "12:00", end: "15:00" }] }).success).toBe(false);
    expect(weeklyScheduleSchema.safeParse({ intervals: [{ weekday: 8, start: "09:00", end: "13:00" }] }).success).toBe(false);
    expect(weeklyScheduleSchema.safeParse({ intervals: [{ weekday: 1, start: "13:00", end: "09:00" }] }).success).toBe(false);
    expect(weeklyScheduleSchema.safeParse({ intervals: [{ weekday: 1, start: "24:30", end: "25:00" }] }).success).toBe(false);
  });

  it("an exception is either a day off or its own intervals", () => {
    const closed = scheduleExceptionSchema.safeParse({ closed: true });
    expect(closed.success && closed.data).toEqual({ intervals: [], keepBookings: false });
    const custom = scheduleExceptionSchema.safeParse({ intervals: [{ start: "10:00", end: "12:00" }] });
    expect(custom.success && custom.data).toEqual({ intervals: [{ startMinute: 600, endMinute: 720 }], keepBookings: false });
    expect(scheduleExceptionSchema.safeParse({ intervals: [] }).success).toBe(false);
    expect(scheduleExceptionSchema.safeParse({ closed: false }).success).toBe(false);
  });

  it("keepBookings: an optional boolean in the body of weekly, days and one date; the query value of DELETE is true or false", () => {
    expect(weeklyScheduleSchema.parse({ intervals: [], keepBookings: true })).toEqual({ intervals: [], keepBookings: true });
    expect(scheduleExceptionSchema.parse({ closed: true, keepBookings: true })).toEqual({ intervals: [], keepBookings: true });
    expect(scheduleDaysSchema.parse({ days: [{ date: "2027-03-02", closed: true }], keepBookings: true })).toEqual({
      changes: [{ date: "2027-03-02", kind: "exception", intervals: [] }],
      keepBookings: true,
    });
    expect(scheduleDaysSchema.parse({ days: [{ date: "2027-03-02", useWeekly: true }] }).keepBookings).toBe(false);
    for (const bad of ["true", 1, null]) {
      expect(weeklyScheduleSchema.safeParse({ intervals: [], keepBookings: bad }).success, String(bad)).toBe(false);
    }
    expect(keepBookingsQuerySchema.parse(undefined)).toBe(false);
    expect(keepBookingsQuerySchema.parse("false")).toBe(false);
    expect(keepBookingsQuerySchema.parse("true")).toBe(true);
    for (const bad of ["yes", "1", "TRUE", ""]) {
      expect(keepBookingsQuerySchema.safeParse(bad).success, bad).toBe(false);
    }
  });
});
