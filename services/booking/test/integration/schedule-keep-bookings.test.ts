import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { localDateTimeToInstant } from "../../src/modules/schedule/zoned-time.js";
import { bearer, bookingIdOf, countRows, createUsers, insertService, resetCalendar, startBookingStack, type BookingStack } from "./helpers/booking-app.js";

// Owner's decision 2026-12-11: a schedule change that leaves active bookings
// outside the working hours is refused first (409 SCHEDULE_CONFLICT, nothing
// saved) and saved when repeated with keepBookings; the bookings stay valid,
// unchanged, and are listed in `bookings`. Weekly, several days, one date and
// back to the weekly rule, against real PostgreSQL. Clock: Monday 2027-03-01 07:00 Paris.

let stack: BookingStack;
let users: Awaited<ReturnType<typeof createUsers>>;
let serviceId: string;

const NOW = "2027-03-01T06:00:00Z";
const DAY = { start: "09:00", end: "20:30" };
const WEEK = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, ...DAY }));

const paris = (date: string, hhmm: string): string => {
  const [h = "0", m = "0"] = hhmm.split(":");
  return localDateTimeToInstant(date, Number(h) * 60 + Number(m), "Europe/Paris").toISOString();
};

const admin = () => bearer(users.admin);
let keyCounter = 0;
const book = async (token: string, startsAt: string): Promise<string> =>
  bookingIdOf(
    await request(stack.app)
      .post("/api/bookings")
      .set(bearer(token))
      .set("Idempotency-Key", `keep-bookings-${String((keyCounter += 1)).padStart(4, "0")}`)
      .send({ serviceId, startsAt })
      .expect(201),
  );

const outsideSchema = z.array(z.strictObject({ bookingId: z.string(), date: z.string(), startsAt: z.string(), endsAt: z.string(), serviceName: z.string() }));
const bookingsOf = (body: unknown) => z.object({ bookings: outsideSchema }).parse(body).bookings;

const slotsOn = async (date: string): Promise<string[]> => {
  const response = await request(stack.app).get(`/api/services/${serviceId}/availability?from=${date}&to=${date}`).expect(200);
  const parsed = z.object({ days: z.array(z.object({ date: z.string(), slots: z.array(z.object({ startsAt: z.string() })) })) }).parse(response.body);
  return parsed.days.find((day) => day.date === date)?.slots.map((slot) => slot.startsAt) ?? [];
};

const bookingRow = async (id: string) => {
  const result = await stack.db.query("admin", `SELECT status, "startsAt", "endsAt", "priceCents", "cancelledAt" FROM "Booking" WHERE id = '${id}'`);
  const row: unknown = result.rows[0];
  return row;
};
const events = () => countRows(stack.db, `SELECT count(*)::int AS n FROM "OutboxEvent"`);
const exceptionsCount = () => countRows(stack.db, `SELECT count(*)::int AS n FROM "ScheduleException"`);

beforeAll(async () => {
  stack = await startBookingStack(1);
  users = await createUsers(stack);
});

beforeEach(async () => {
  stack.setNow(NOW);
  await resetCalendar(stack.db);
  serviceId = await insertService(stack.db, { name: "Massage 60", durationMinutes: 60 });
  await request(stack.app).put("/api/admin/schedule/weekly").set(admin()).send({ intervals: WEEK }).expect(200);
});

afterAll(async () => {
  await stack.close();
});

describe("weekly schedule", () => {
  it("without keepBookings: 409 listing the booking, nothing saved; with it: 200, saved, the booking listed and unchanged", async () => {
    // Wednesday 2027-03-03 15:00; the new week has no Wednesday.
    const id = await book(users.clientA, paris("2027-03-03", "15:00"));
    const before = await bookingRow(id);
    const eventsBefore = await events();
    const noWednesday = WEEK.filter((interval) => interval.weekday !== 3);

    const refused = await request(stack.app).put("/api/admin/schedule/weekly").set(admin()).send({ intervals: noWednesday });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "SCHEDULE_CONFLICT", conflicts: [{ bookingId: id, startsAt: paris("2027-03-03", "15:00"), serviceName: "Massage 60" }] });
    const weekly = z.object({ weekly: z.array(z.object({ weekday: z.number(), start: z.string(), end: z.string() })) }).parse((await request(stack.app).get("/api/admin/schedule").set(admin())).body).weekly;
    expect(weekly).toContainEqual({ weekday: 3, ...DAY });
    expect((await slotsOn("2027-03-03")).length).toBeGreaterThan(0);

    const saved = await request(stack.app).put("/api/admin/schedule/weekly").set(admin()).send({ intervals: noWednesday, keepBookings: true });
    expect(saved.status).toBe(200);
    expect(bookingsOf(saved.body)).toEqual([
      { bookingId: id, date: "2027-03-03", startsAt: paris("2027-03-03", "15:00"), endsAt: paris("2027-03-03", "16:00"), serviceName: "Massage 60" },
    ]);
    expect(saved.body).toMatchObject({ timeZone: "Europe/Paris", exceptions: [] });
    expect(z.object({ weekly: z.array(z.object({ weekday: z.number() })) }).parse(saved.body).weekly.map((interval) => interval.weekday)).toEqual([1, 2, 4, 5, 6, 7]);
    // The booking stays as it was; no event, no email.
    expect(await bookingRow(id)).toEqual(before);
    expect(await events()).toBe(eventsBefore);
    // The new hours apply at once: no slot on Wednesday.
    expect(await slotsOn("2027-03-03")).toEqual([]);
  });

  it("with keepBookings and nothing left outside: 200 with bookings: []; the same booking is listed again by a later change of its date", async () => {
    const id = await book(users.clientA, paris("2027-03-03", "15:00"));
    const same = await request(stack.app).put("/api/admin/schedule/weekly").set(admin()).send({ intervals: WEEK, keepBookings: true });
    expect(bookingsOf(same.body)).toEqual([]);
    // Without keepBookings and without conflicts: also bookings: [].
    expect(bookingsOf((await request(stack.app).put("/api/admin/schedule/weekly").set(admin()).send({ intervals: WEEK }).expect(200)).body)).toEqual([]);

    const morningOnly = WEEK.map((interval) => (interval.weekday === 3 ? { weekday: 3, start: "09:00", end: "12:00" } : interval));
    await request(stack.app).put("/api/admin/schedule/weekly").set(admin()).send({ intervals: morningOnly, keepBookings: true }).expect(200);
    const shorter = WEEK.map((interval) => (interval.weekday === 3 ? { weekday: 3, start: "09:00", end: "11:00" } : interval));
    expect((await request(stack.app).put("/api/admin/schedule/weekly").set(admin()).send({ intervals: shorter })).body).toMatchObject({
      code: "SCHEDULE_CONFLICT",
      conflicts: [{ bookingId: id }],
    });
  });
});

describe("several days (PUT /days) and one date (PUT /exceptions/:date)", () => {
  it("days: 409 without keepBookings (nothing saved), 200 with it; only the dates changed are listed", async () => {
    const id = await book(users.clientA, paris("2027-03-03", "15:00"));
    const elsewhere = await book(users.clientB, paris("2027-03-04", "15:00"));
    const days = [
      { date: "2027-03-02", closed: true },
      { date: "2027-03-03", intervals: [{ start: "09:00", end: "12:00" }] },
    ];
    expect((await request(stack.app).put("/api/admin/schedule/days").set(admin()).send({ days })).status).toBe(409);
    expect(await exceptionsCount()).toBe(0);

    const saved = await request(stack.app).put("/api/admin/schedule/days").set(admin()).send({ days, keepBookings: true });
    expect(saved.status).toBe(200);
    expect(bookingsOf(saved.body)).toEqual([expect.objectContaining({ bookingId: id, date: "2027-03-03" })]);
    expect(saved.body).toMatchObject({ days: [{ date: "2027-03-02", closed: true }, { date: "2027-03-03", intervals: [{ start: "09:00", end: "12:00" }] }] });
    expect(await exceptionsCount()).toBe(2);
    expect(await bookingRow(id)).toMatchObject({ status: "confirmed", cancelledAt: null });
    expect(bookingsOf(saved.body).map((booking) => booking.bookingId)).not.toContain(elsewhere);
    // No slot outside the new hours of 2027-03-03.
    expect((await slotsOn("2027-03-03")).every((slot) => Date.parse(slot) < Date.parse(paris("2027-03-03", "12:00")))).toBe(true);
  });

  it("one date: a day off and shorter hours, 409 then 200 with the booking", async () => {
    const id = await book(users.clientA, paris("2027-03-03", "15:00"));
    for (const body of [{ closed: true }, { intervals: [{ start: "09:00", end: "12:00" }] }]) {
      const refused = await request(stack.app).put("/api/admin/schedule/exceptions/2027-03-03").set(admin()).send(body);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: "SCHEDULE_CONFLICT", conflicts: [{ bookingId: id }] });
    }
    expect(await exceptionsCount()).toBe(0);

    const closed = await request(stack.app).put("/api/admin/schedule/exceptions/2027-03-03").set(admin()).send({ closed: true, keepBookings: true });
    expect(closed.status).toBe(200);
    expect(closed.body).toEqual({
      date: "2027-03-03",
      closed: true,
      intervals: [],
      bookings: [{ bookingId: id, date: "2027-03-03", startsAt: paris("2027-03-03", "15:00"), endsAt: paris("2027-03-03", "16:00"), serviceName: "Massage 60" }],
    });
    expect(await slotsOn("2027-03-03")).toEqual([]);

    const shorter = await request(stack.app)
      .put("/api/admin/schedule/exceptions/2027-03-03")
      .set(admin())
      .send({ intervals: [{ start: "09:00", end: "12:00" }], keepBookings: true });
    expect(shorter.status).toBe(200);
    expect(bookingsOf(shorter.body)).toEqual([expect.objectContaining({ bookingId: id })]);
    expect(await bookingRow(id)).toMatchObject({ status: "confirmed" });
  });

  it("DELETE (back to the weekly rule): an exception with longer hours, a booking in the extra time → 409 without ?keepBookings, 200 with it", async () => {
    // 2027-03-03: 07:00–22:00 instead of 09:00–20:30; a booking at 07:30 in the extra time (booked at 05:00, 2 working hours before).
    await request(stack.app).put("/api/admin/schedule/exceptions/2027-03-03").set(admin()).send({ intervals: [{ start: "07:00", end: "22:00" }] }).expect(200);
    stack.setNow(paris("2027-03-02", "18:00"));
    const id = await book(users.clientA, paris("2027-03-03", "07:30"));

    const refused = await request(stack.app).delete("/api/admin/schedule/exceptions/2027-03-03").set(admin());
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "SCHEDULE_CONFLICT", conflicts: [{ bookingId: id }] });
    expect(await exceptionsCount()).toBe(1);
    expect((await request(stack.app).delete("/api/admin/schedule/exceptions/2027-03-03?keepBookings=false").set(admin())).status).toBe(409);
    for (const bad of ["yes", "1", "TRUE"]) {
      const invalid = await request(stack.app).delete(`/api/admin/schedule/exceptions/2027-03-03?keepBookings=${bad}`).set(admin());
      expect(invalid.status, bad).toBe(400);
      expect(invalid.body).toMatchObject({ code: "VALIDATION_FAILED", errors: [{ field: ["keepBookings"] }] });
    }

    const removed = await request(stack.app).delete("/api/admin/schedule/exceptions/2027-03-03?keepBookings=true").set(admin());
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({
      date: "2027-03-03",
      removed: true,
      bookings: [{ bookingId: id, date: "2027-03-03", startsAt: paris("2027-03-03", "07:30"), endsAt: paris("2027-03-03", "08:30"), serviceName: "Massage 60" }],
    });
    expect(await exceptionsCount()).toBe(0);
    expect(await bookingRow(id)).toMatchObject({ status: "confirmed" });
    // Without an exception left: removed false, bookings still listed with the flag, [] when none.
    expect((await request(stack.app).delete("/api/admin/schedule/exceptions/2027-03-05").set(admin()).expect(200)).body).toEqual({ date: "2027-03-05", removed: false, bookings: [] });
  });
});

describe("a booking left outside the hours", () => {
  it("is in the admin calendar; the client can move it to working time or cancel it; the admin can cancel it", async () => {
    const moved = await book(users.clientA, paris("2027-03-03", "15:00"));
    const cancelledByClient = await book(users.clientB, paris("2027-03-03", "17:00"));
    const cancelledByAdmin = await book(users.clientA, paris("2027-03-03", "11:00"));
    await request(stack.app).put("/api/admin/schedule/exceptions/2027-03-03").set(admin()).send({ closed: true, keepBookings: true }).expect(200);

    // Admin calendar: by date and by range.
    const day = await request(stack.app).get("/api/admin/bookings?date=2027-03-03").set(admin()).expect(200);
    expect(z.object({ bookings: z.array(z.object({ id: z.string() })) }).parse(day.body).bookings.map((booking) => booking.id)).toEqual([cancelledByAdmin, moved, cancelledByClient]);
    const week = await request(stack.app).get("/api/admin/bookings?from=2027-03-01&to=2027-03-07").set(admin()).expect(200);
    expect(z.object({ bookings: z.array(z.object({ id: z.string() })) }).parse(week.body).bookings).toHaveLength(3);

    // The client moves it to working time (well before the 2-working-hour limit).
    const target = paris("2027-03-04", "10:00");
    const rescheduled = await request(stack.app).post(`/api/bookings/${moved}/reschedule`).set(bearer(users.clientA)).send({ startsAt: target });
    expect(rescheduled.status).toBe(200);
    expect(rescheduled.body).toMatchObject({ changed: true, booking: { startsAt: target, status: "confirmed" } });
    // Moving into the closed day (a free time there) is refused like for anyone.
    expect((await request(stack.app).post(`/api/bookings/${moved}/reschedule`).set(bearer(users.clientA)).send({ startsAt: paris("2027-03-03", "09:30") })).body).toMatchObject({
      code: "SLOT_UNAVAILABLE",
      reason: "outside_schedule",
    });

    // The client cancels early (Monday 07:00 for Wednesday 17:00): allowed under today's and under the 2-working-hour rule.
    const cancelled = await request(stack.app).post(`/api/bookings/${cancelledByClient}/cancel`).set(bearer(users.clientB)).send({});
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ changed: true, booking: { status: "cancelled", cancellation: { by: "client" } } });

    // The admin cancels it, e.g. 30 minutes before.
    stack.setNow(paris("2027-03-03", "10:30"));
    const byAdmin = await request(stack.app).post(`/api/admin/bookings/${cancelledByAdmin}/cancel`).set(admin()).send({ reason: "Fermeture" });
    expect(byAdmin.status).toBe(200);
    expect(byAdmin.body).toMatchObject({ changed: true, booking: { status: "cancelled", cancellation: { by: "admin" } } });
  });
});
