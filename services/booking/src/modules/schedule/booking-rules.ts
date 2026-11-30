/**
 * Domain configuration of the booking calendar. Values live here (not in
 * env, no admin API in this stage); services receive them as a dependency so
 * tests can vary them. Agreed with the owner on 2026-10-30 (break and grid
 * revised the same day: one 15-minute break, grid from the end of the break;
 * lead time in working hours since 2026-11-30); see
 * docs/booking.md, "Правила часу".
 */
export type BookingRules = {
  /** IANA time zone of the studio; weekly rules and exceptions are local to it. */
  timeZone: string;
  /**
   * The one rest break between two consecutive sessions, minutes: the next
   * session starts at least this long after the previous one ends (one
   * break, not one before plus one after). The session itself must fit in a
   * working interval; the break after the last session of an interval need not.
   */
  breakMinutes: number;
  /**
   * Lead time in WORKING minutes (working intervals of the schedule minus
   * closed dates and calendar blocks; nights, days off and other clients'
   * bookings do not count, src/modules/schedule/working-time.ts):
   * - a new start (booking or rescheduling) is allowed when at least this much
   *   working time lies between now and it (inclusive);
   * - an existing booking may be rescheduled while strictly more than this
   *   remains between now and its current start.
   * Agreed with the owner on 2026-11-30 (2 working hours), replacing the
   * earlier 12 h of calendar time for both rules.
   */
  minLeadWorkingMinutes: number;
  /** Starts allowed up to the end of the local day `today + horizonDays`. */
  horizonDays: number;
  /**
   * Possible starts: every N minutes from the start of a free stretch (the
   * interval start, or the end of the previous session plus its break).
   */
  slotStepMinutes: number;
  /** No session starts later than this local time, minutes since midnight (inclusive). */
  latestStartMinuteOfDay: number;
};

export const DEFAULT_BOOKING_RULES: BookingRules = {
  timeZone: "Europe/Paris",
  breakMinutes: 15,
  minLeadWorkingMinutes: 120,
  horizonDays: 45,
  slotStepMinutes: 15,
  latestStartMinuteOfDay: 19 * 60,
};
