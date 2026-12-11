import { describe, expect, it } from "vitest";
import { clientChangeAllowed, clientChangeDeadline, rescheduleRange } from "../src/modules/bookings/booking.rules.js";
import { DEFAULT_BOOKING_RULES as RULES } from "../src/modules/schedule/booking-rules.js";
import type { WeeklyInterval } from "../src/modules/schedule/schedule.schema.js";
import { bookingWindow, daySlots, type MinuteInterval } from "../src/modules/schedule/slots.js";
import {
  buildWorkingTime,
  earliestStart,
  rescheduleUntil,
  workingMinutesBetween,
  type WorkingTime,
} from "../src/modules/schedule/working-time.js";
import { addDays, localDateTimeToInstant } from "../src/modules/schedule/zoned-time.js";

// The 2-working-hour rule (agreed 2026-11-30): earliest start of a new
// booking and the reschedule limit, counted in working time of the schedule
// (weekly rules, exceptions, closed dates, blocks), Europe/Paris.

const PARIS = "Europe/Paris";
const minutes = (value: string): number => {
  const [h = "0", m = "0"] = value.split(":");
  return Number(h) * 60 + Number(m);
};
const local = (date: string, hhmm: string): Date => localDateTimeToInstant(date, minutes(hhmm), PARIS);
const iv = (from: string, to: string): MinuteInterval => ({ startMinute: minutes(from), endMinute: minutes(to) });
const everyDay = (...intervals: MinuteInterval[]): WeeklyInterval[] =>
  [1, 2, 3, 4, 5, 6, 7].flatMap((weekday) => intervals.map((interval) => ({ weekday, ...interval })));
const formatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: PARIS,
  weekday: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
/** "Tue 02, 13:30" in Paris. */
const paris = (instant: Date | null): string => (instant === null ? "null" : formatter.format(instant));

// 2027-03-01 is a Monday.
const working = ({
  from = "2027-02-01",
  to = "2027-04-30",
  weekly = everyDay(iv("09:00", "19:00")),
  exceptions = new Map<string, MinuteInterval[]>(),
  closures = new Set<string>(),
  blocks = [],
}: {
  from?: string;
  to?: string;
  weekly?: WeeklyInterval[];
  exceptions?: Map<string, MinuteInterval[]>;
  closures?: Set<string>;
  blocks?: { startsAt: Date; endsAt: Date }[];
} = {}): WorkingTime => buildWorkingTime({ from, to, weekly, exceptions, closures, blocks, timeZone: PARIS });

const LEAD = RULES.minLeadWorkingMinutes;

describe("the rule value", () => {
  it("is 120 working minutes for both the lead and rescheduling", () => {
    expect(RULES.minLeadWorkingMinutes).toBe(120);
  });
});

describe("earliest start: 120 working minutes after now (shift 09:00–19:00 every day)", () => {
  const daily = working();

  it.each([
    ["00:00 (night)", "2027-03-02", "00:00", "Tue 02, 11:00"],
    ["09:00", "2027-03-02", "09:00", "Tue 02, 11:00"],
    ["14:00", "2027-03-02", "14:00", "Tue 02, 16:00"],
    ["17:00 (2 h left in the shift)", "2027-03-02", "17:00", "Tue 02, 19:00"],
    ["18:00 (1 h left in the shift)", "2027-03-02", "18:00", "Wed 03, 10:00"],
    ["21:00 (evening)", "2027-03-02", "21:00", "Wed 03, 11:00"],
  ])("now %s", (_label, date, time, expected) => {
    expect(paris(earliestStart(local(date, time), daily, LEAD))).toBe(expected);
  });

  const startsOn = (now: Date, date: string, w: WorkingTime = daily, intervals = [iv("09:00", "19:00")]) =>
    daySlots({ date, intervals, durationMinutes: 60, occupied: [], window: bookingWindow(now, RULES, w), rules: RULES }).map((slot) =>
      paris(slot.startsAt).slice(-5),
    );

  it("now 00:00: 09:00 and 10:00 are not offered, 11:00 is the first", () => {
    const starts = startsOn(local("2027-03-02", "00:00"), "2027-03-02");
    expect(starts).not.toContain("09:00");
    expect(starts).not.toContain("10:00");
    expect(starts[0]).toBe("11:00");
  });

  it("now 17:00: tomorrow 09:00 is offered; now 18:00: tomorrow from 10:00", () => {
    expect(startsOn(local("2027-03-02", "17:00"), "2027-03-03")[0]).toBe("09:00");
    expect(startsOn(local("2027-03-02", "17:00"), "2027-03-02")).toEqual([]);
    const at18 = startsOn(local("2027-03-02", "18:00"), "2027-03-03");
    expect(at18[0]).toBe("10:00");
    expect(at18).not.toContain("09:45");
  });

  it("exactly 120 working minutes is enough, one minute less is not", () => {
    const now = local("2027-03-02", "09:00");
    expect(startsOn(now, "2027-03-02")[0]).toBe("11:00");
    expect(workingMinutesBetween(now, local("2027-03-02", "11:00"), daily)).toBe(120);
    // One minute later, 11:00 has only 119 working minutes before it; the next grid start is 11:15.
    expect(startsOn(new Date(now.getTime() + 60_000), "2027-03-02")[0]).toBe("11:15");
  });

  it("Saturday 18:00, Sunday off, Monday from 09:00 → Monday 10:00", () => {
    const weekdaysAndSaturday = working({ weekly: [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, ...iv("09:00", "19:00") })) });
    // 2027-03-06 is a Saturday.
    expect(paris(earliestStart(local("2027-03-06", "18:00"), weekdaysAndSaturday, LEAD))).toBe("Mon 08, 10:00");
  });

  it("a gap in the schedule (09–13, 15–19), now 12:00 → 16:00", () => {
    const split = working({ weekly: everyDay(iv("09:00", "13:00"), iv("15:00", "19:00")) });
    const now = local("2027-03-02", "12:00");
    expect(paris(earliestStart(now, split, LEAD))).toBe("Tue 02, 16:00");
    expect(startsOn(now, "2027-03-02", split, [iv("09:00", "13:00"), iv("15:00", "19:00")])[0]).toBe("16:00");
    expect(workingMinutesBetween(now, local("2027-03-02", "15:45"), split)).toBe(105);
  });

  it("a block 09:00–12:00 on Tuesday, now Monday 18:30 → Tuesday 13:30", () => {
    const blocked = working({ blocks: [{ startsAt: local("2027-03-02", "09:00"), endsAt: local("2027-03-02", "12:00") }] });
    expect(paris(earliestStart(local("2027-03-01", "18:30"), blocked, LEAD))).toBe("Tue 02, 13:30");
  });

  it("closed dates and exceptions count: a closed day adds nothing, an exception replaces the weekly rule", () => {
    const closed = working({ closures: new Set(["2027-03-03"]) });
    expect(paris(earliestStart(local("2027-03-02", "18:00"), closed, LEAD))).toBe("Thu 04, 10:00");
    const shortDay = working({ exceptions: new Map([["2027-03-03", [iv("09:00", "09:30")]]]) });
    // Tue 18:00–19:00 (60) + Wed 09:00–09:30 (30) + Thu 09:00–09:30 (30).
    expect(paris(earliestStart(local("2027-03-02", "18:00"), shortDay, LEAD))).toBe("Thu 04, 09:30");
  });

  it("other clients' bookings do not reduce working time (only blocks do)", () => {
    // Working time is built from the schedule and blocks only; the function has no bookings input.
    expect(workingMinutesBetween(local("2027-03-02", "09:00"), local("2027-03-02", "19:00"), daily)).toBe(600);
  });

  it("nothing reachable: the window offers nothing (earliestStart = horizonEnd)", () => {
    const none = working({ weekly: [] });
    const window = bookingWindow(local("2027-03-02", "09:00"), RULES, none);
    expect(earliestStart(local("2027-03-02", "09:00"), none, LEAD)).toBeNull();
    expect(window.earliestStart).toEqual(window.horizonEnd);
  });
});

describe("daylight saving time (real elapsed minutes)", () => {
  it("March (2027-03-28, 02:00 → 03:00): an interval 01:00–04:00 lasts 2 h, so now 01:00 → 04:00", () => {
    const night = working({ from: "2027-03-27", to: "2027-03-29", weekly: everyDay(iv("01:00", "04:00")) });
    const earliest = earliestStart(local("2027-03-28", "01:00"), night, LEAD);
    expect(earliest?.toISOString()).toBe("2027-03-28T02:00:00.000Z"); // 04:00 CEST
  });

  it("March: Saturday 18:00 with a 09–19 shift → Sunday 10:00 (UTC+2 after the change)", () => {
    const daily = working({ from: "2027-03-26", to: "2027-03-30" });
    expect(earliestStart(local("2027-03-27", "18:00"), daily, LEAD)?.toISOString()).toBe("2027-03-28T08:00:00.000Z");
    expect(rescheduleUntil(local("2027-03-28", "10:00"), daily, LEAD).toISOString()).toBe("2027-03-27T17:00:00.000Z"); // Sat 18:00 CET
  });

  it("October (2027-10-31, 03:00 → 02:00): an interval 01:00–04:00 lasts 4 h, so now 01:00 → the second 02:00", () => {
    const night = working({ from: "2027-10-30", to: "2027-11-01", weekly: everyDay(iv("01:00", "04:00")) });
    const now = local("2027-10-31", "01:00"); // 2027-10-30T23:00Z (CEST)
    expect(now.toISOString()).toBe("2027-10-30T23:00:00.000Z");
    expect(earliestStart(now, night, LEAD)?.toISOString()).toBe("2027-10-31T01:00:00.000Z"); // 02:00 CET
    expect(workingMinutesBetween(local("2027-10-31", "01:00"), local("2027-10-31", "04:00"), night)).toBe(240);
  });

  it("October: Saturday 18:00 with a 09–19 shift → Sunday 10:00 (UTC+1 after the change)", () => {
    const daily = working({ from: "2027-10-29", to: "2027-11-02" });
    expect(earliestStart(local("2027-10-30", "18:00"), daily, LEAD)?.toISOString()).toBe("2027-10-31T09:00:00.000Z");
  });
});

describe("rescheduling: the same rule as a new booking (at least 120 working minutes, inclusive limit)", () => {
  const daily = working();

  it("booking Tuesday 11:00 → limit Tuesday 09:00: still possible at 09:00 (and Monday 20:00), not at 09:01", () => {
    const start = local("2027-03-02", "11:00");
    const until = rescheduleUntil(start, daily, LEAD);
    expect(paris(until)).toBe("Tue 02, 09:00");
    expect(clientChangeAllowed(start, local("2027-03-02", "09:00"), RULES, daily)).toBe(true);
    expect(clientChangeAllowed(start, local("2027-03-02", "09:01"), RULES, daily)).toBe(false);
    expect(clientChangeAllowed(start, local("2027-03-01", "20:00"), RULES, daily)).toBe(true);
    expect(clientChangeAllowed(start, local("2027-03-02", "03:00"), RULES, daily)).toBe(true);
  });

  it("booking Tuesday 09:00 → limit Monday 17:00 (inclusive)", () => {
    const start = local("2027-03-02", "09:00");
    const until = rescheduleUntil(start, daily, LEAD);
    expect(paris(until)).toBe("Mon 01, 17:00");
    expect(clientChangeAllowed(start, until, RULES, daily)).toBe(true);
    expect(clientChangeAllowed(start, new Date(until.getTime() + 1), RULES, daily)).toBe(false);
    expect(workingMinutesBetween(until, start, daily)).toBe(120);
  });

  it("booking Tuesday 13:00 → limit Tuesday 11:00", () => {
    expect(paris(rescheduleUntil(local("2027-03-02", "13:00"), daily, LEAD))).toBe("Tue 02, 11:00");
  });

  it("with a block 09:00–12:00 on Tuesday, booking Tuesday 13:30 → limit Monday 18:30", () => {
    const blocked = working({ blocks: [{ startsAt: local("2027-03-02", "09:00"), endsAt: local("2027-03-02", "12:00") }] });
    expect(paris(rescheduleUntil(local("2027-03-02", "13:30"), blocked, LEAD))).toBe("Mon 01, 18:30");
  });

  it("gap in the schedule (09–13, 15–19): booking 16:00 → limit 12:00; booking 17:00 → limit 15:00 (start of the stretch)", () => {
    const split = working({ weekly: everyDay(iv("09:00", "13:00"), iv("15:00", "19:00")) });
    expect(paris(rescheduleUntil(local("2027-03-02", "16:00"), split, LEAD))).toBe("Tue 02, 12:00");
    expect(paris(rescheduleUntil(local("2027-03-02", "17:00"), split, LEAD))).toBe("Tue 02, 15:00");
  });

  it("at every minute: rescheduling allowed ⇔ now <= rescheduleUntil ⇔ a new booking at that start passes too_soon", () => {
    // Monday–Saturday 09–13 and 15–19, Sunday off, a block on Tuesday 10:00–10:45; nights in between.
    const calendar = working({
      from: "2027-02-20",
      to: "2027-03-20",
      weekly: [1, 2, 3, 4, 5, 6].flatMap((weekday) => [
        { weekday, ...iv("09:00", "13:00") },
        { weekday, ...iv("15:00", "19:00") },
      ]),
      blocks: [{ startsAt: local("2027-03-09", "10:00"), endsAt: local("2027-03-09", "10:45") }],
    });
    // 2027-03-06 is a Saturday, 03-07 the Sunday off.
    const starts = [
      local("2027-03-08", "09:00"),
      local("2027-03-08", "10:00"),
      local("2027-03-08", "11:00"),
      local("2027-03-08", "15:00"),
      local("2027-03-08", "16:30"),
      local("2027-03-09", "09:00"),
      local("2027-03-09", "11:00"),
      local("2027-03-09", "11:45"),
      local("2027-03-09", "15:30"),
    ];
    for (const start of starts) {
      const until = rescheduleUntil(start, calendar, LEAD);
      for (let t = local("2027-03-06", "00:00").getTime(); t <= start.getTime(); t += 60_000) {
        const now = new Date(t);
        const allowed = clientChangeAllowed(start, now, RULES, calendar);
        expect(now.getTime() <= until.getTime()).toBe(allowed);
        // What checkStart and the offered slots use for too_soon.
        expect(bookingWindow(now, RULES, calendar).earliestStart.getTime() <= start.getTime()).toBe(allowed);
        expect(workingMinutesBetween(now, start, calendar) >= LEAD).toBe(allowed);
      }
    }
  });

  it("not enough working time known before the start: the limit is the beginning of the data (already past)", () => {
    const none = working({ weekly: [], from: "2027-03-01", to: "2027-03-10" });
    const start = local("2027-03-05", "10:00");
    expect(clientChangeDeadline(start, RULES, none)).toEqual(local("2027-03-01", "00:00"));
    expect(clientChangeAllowed(start, local("2027-03-02", "00:00"), RULES, none)).toBe(false);
  });

  it("the range read for limits starts 31 days before the earlier of today and the first start", () => {
    const range = rescheduleRange(local("2027-03-02", "12:00"), [local("2027-03-20", "10:00"), local("2027-01-10", "10:00")], RULES);
    expect(range).toEqual({ from: addDays("2027-01-10", -31), to: "2027-03-20" });
    expect(rescheduleRange(local("2027-03-02", "12:00"), [], RULES)).toEqual({ from: addDays("2027-03-02", -31), to: "2027-03-02" });
  });
});
