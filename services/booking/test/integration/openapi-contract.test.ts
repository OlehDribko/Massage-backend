import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { localDateTimeToInstant } from "../../src/modules/schedule/zoned-time.js";
import {
  adminBookingSchema,
  adminSaleBatchResultSchema,
  adminSaleDeletedSchema,
  adminSaleResultSchema,
  adminSaleUpdateResultSchema,
  adminServiceListSchema,
  adminGiftCardRequestListSchema,
  adminGiftCardRequestSchema,
  availabilitySchema,
  clientBookingSchema,
  clientGiftCardRequestSchema,
  errorSchema,
  liveSchema,
  publicServiceSchema,
  readySchema,
  scheduleChangeResultSchema,
  scheduleDaysChangeResultSchema,
  scheduleDaysViewSchema,
  scheduleExceptionChangeResultSchema,
  scheduleExceptionRemovedSchema,
  scheduleExceptionViewSchema,
  scheduleViewSchema,
  syncResponseSchema,
} from "../../src/openapi/schemas.js";
import { bearer, createUsers, insertService, resetCalendar, startBookingStack, type BookingStack } from "./helpers/booking-app.js";

// Contract: real responses (real application, PostgreSQL, booking emails on)
// parse with the documented response schemas, which are strict objects: a
// field the documentation does not describe fails the test.

let stack: BookingStack;
let users: Awaited<ReturnType<typeof createUsers>>;

const paris = (date: string, hhmm: string) => {
  const [h = "0", m = "0"] = hhmm.split(":");
  return localDateTimeToInstant(date, Number(h) * 60 + Number(m), "Europe/Paris").toISOString();
};

const serviceResponse = z.strictObject({ service: publicServiceSchema });
const bookingResponse = z.strictObject({ booking: clientBookingSchema });
const adminBookingResponse = z.strictObject({ booking: adminBookingSchema });
const write = (schema: z.ZodType) => z.strictObject({ booking: schema, changed: z.boolean() });

beforeAll(async () => {
  stack = await startBookingStack(1, { notifications: { wake: () => undefined } });
  users = await createUsers(stack);
  await resetCalendar(stack.db);
  stack.setNow("2027-03-01T06:00:00Z");
});

afterAll(async () => {
  await stack.close();
});

describe("documented responses (catalogue, availability, bookings, administration)", () => {
  it("match real responses", async () => {
    const serviceId = await insertService(stack.db, { name: "Massage example", durationMinutes: 60, priceCents: 8500 });
    const admin = bearer(users.admin);
    const anna = bearer(users.clientA);

    // Seasonal sales (admin): one running now, one to change, end and delete.
    const sales = adminSaleBatchResultSchema.parse(
      (
        await request(stack.app)
          .post("/api/admin/service-sales")
          .set(admin)
          .set("Idempotency-Key", "contract-sale-0001")
          .send({ startsOn: "2027-03-01", endsOn: "2027-03-10", items: [{ serviceId, salePriceCents: 6900 }] })
          .expect(201)
      ).body,
    ).sales;
    const scheduled = adminSaleBatchResultSchema.parse(
      (
        await request(stack.app)
          .post("/api/admin/service-sales")
          .set(admin)
          .set("Idempotency-Key", "contract-sale-0002")
          .send({ startsOn: "2027-03-20", endsOn: "2027-03-22", items: [{ serviceId, salePriceCents: 7500 }] })
          .expect(201)
      ).body,
    ).sales;
    adminServiceListSchema.parse((await request(stack.app).get("/api/admin/services").set(admin).expect(200)).body);
    const scheduledId = scheduled[0]?.id ?? "";
    adminSaleUpdateResultSchema.parse((await request(stack.app).patch(`/api/admin/service-sales/${scheduledId}`).set(admin).send({ salePriceCents: 7400 }).expect(200)).body);
    adminSaleDeletedSchema.parse((await request(stack.app).delete(`/api/admin/service-sales/${scheduledId}`).set(admin).expect(200)).body);
    errorSchema.parse((await request(stack.app).post(`/api/admin/service-sales/${scheduledId}/end`).set(admin).expect(404)).body);
    errorSchema.parse(
      (
        await request(stack.app)
          .post("/api/admin/service-sales")
          .set(admin)
          .set("Idempotency-Key", "contract-sale-0003")
          .send({ startsOn: "2027-03-05", endsOn: "2027-03-06", items: [{ serviceId, salePriceCents: 7000 }] })
          .expect(409)
      ).body,
    );

    // Health and profile sync.
    liveSchema.parse((await request(stack.app).get("/health/live").expect(200)).body);
    readySchema.parse((await request(stack.app).get("/health/ready").expect(200)).body);
    syncResponseSchema.parse((await request(stack.app).post("/api/me/sync").set(anna).expect(200)).body);

    // Catalogue and availability (public).
    z.strictObject({ services: z.array(publicServiceSchema) }).parse((await request(stack.app).get("/api/services").expect(200)).body);
    const service = serviceResponse.parse((await request(stack.app).get(`/api/services/${serviceId}`).expect(200)).body);
    expect(service.service).toMatchObject({ priceCents: 8500, effectivePriceCents: 6900, salePriceCents: 6900 });
    expect(sales).toHaveLength(1);
    // Ending it is the last sale call here; the bookings below are priced regularly.
    // A sale from today starts when created (06:00:00): end it a moment later, as a real "Cancel" would.
    stack.setNow("2027-03-01T06:00:01Z");
    adminSaleResultSchema.parse((await request(stack.app).post(`/api/admin/service-sales/${sales[0]?.id ?? ""}/end`).set(admin).expect(200)).body);

    // Admin schedule.
    scheduleChangeResultSchema.parse(
      (
        await request(stack.app)
          .put("/api/admin/schedule/weekly")
          .set(admin)
          .send({ intervals: [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: "09:00", end: "20:00" })) })
          .expect(200)
      ).body,
    );
    scheduleViewSchema.parse((await request(stack.app).get("/api/admin/schedule").set(admin).expect(200)).body);
    scheduleExceptionChangeResultSchema.parse(
      (await request(stack.app).put("/api/admin/schedule/exceptions/2027-03-08").set(admin).send({ closed: true }).expect(200)).body,
    );
    scheduleDaysChangeResultSchema.parse(
      (
        await request(stack.app)
          .put("/api/admin/schedule/days")
          .set(admin)
          .send({ days: [{ date: "2027-03-09", intervals: [{ start: "10:00", end: "14:00" }] }, { date: "2027-03-10", useWeekly: true }] })
          .expect(200)
      ).body,
    );
    scheduleDaysViewSchema.parse((await request(stack.app).get("/api/admin/schedule/days?from=2027-03-01&to=2027-03-31").set(admin).expect(200)).body);
    z.strictObject({ timeZone: z.literal("Europe/Paris"), exceptions: z.array(scheduleExceptionViewSchema) }).parse(
      (await request(stack.app).get("/api/admin/schedule/exceptions?from=2027-03-01&to=2027-03-31").set(admin).expect(200)).body,
    );
    scheduleExceptionRemovedSchema.parse((await request(stack.app).delete("/api/admin/schedule/exceptions/2027-03-08").set(admin).expect(200)).body);
    availabilitySchema.parse((await request(stack.app).get(`/api/services/${serviceId}/availability?from=2027-03-02&to=2027-03-03`).expect(200)).body);

    // Client bookings.
    const created = bookingResponse.parse(
      (
        await request(stack.app)
          .post("/api/bookings")
          .set(anna)
          .set("Idempotency-Key", "contract-0001")
          .send({ serviceId, startsAt: paris("2027-03-02", "09:00") })
          .expect(201)
      ).body,
    );
    // The running sale was ended above: the visit costs the regular price.
    expect(created.booking.service).toMatchObject({ priceCents: 8500, regularPriceCents: 8500, salePriceCents: null });
    const bookingId = created.booking.id;
    bookingResponse.parse(
      (
        await request(stack.app)
          .post("/api/bookings")
          .set(anna)
          .set("Idempotency-Key", "contract-0001")
          .send({ serviceId, startsAt: paris("2027-03-02", "09:00") })
          .expect(200)
      ).body,
    );
    z.strictObject({ bookings: z.array(clientBookingSchema) }).parse((await request(stack.app).get("/api/bookings").set(anna).expect(200)).body);
    bookingResponse.parse((await request(stack.app).get(`/api/bookings/${bookingId}`).set(anna).expect(200)).body);
    write(clientBookingSchema).parse(
      (await request(stack.app).post(`/api/bookings/${bookingId}/reschedule`).set(anna).send({ startsAt: paris("2027-03-03", "10:00") }).expect(200)).body,
    );

    // Admin bookings.
    z.strictObject({ date: z.iso.date(), timeZone: z.literal("Europe/Paris"), bookings: z.array(adminBookingSchema) }).parse(
      (await request(stack.app).get("/api/admin/bookings?date=2027-03-03").set(admin).expect(200)).body,
    );
    adminBookingResponse.parse((await request(stack.app).get(`/api/admin/bookings/${bookingId}`).set(admin).expect(200)).body);
    write(adminBookingSchema).parse(
      (await request(stack.app).post(`/api/admin/bookings/${bookingId}/cancel`).set(admin).send({ reason: "Fermeture" }).expect(200)).body,
    );
    const second = bookingResponse.parse(
      (
        await request(stack.app)
          .post("/api/bookings")
          .set(anna)
          .set("Idempotency-Key", "contract-0002")
          .send({ serviceId, startsAt: paris("2027-03-04", "09:00") })
          .expect(201)
      ).body,
    );
    write(clientBookingSchema).parse((await request(stack.app).post(`/api/bookings/${second.booking.id}/cancel`).set(anna).send({}).expect(200)).body);
  });

  it("gift card requests: real responses and errors match the documentation", async () => {
    const anna = bearer(users.clientA);
    const admin = bearer(users.admin);
    const created = z.strictObject({ giftCardRequest: clientGiftCardRequestSchema }).parse(
      (
        await request(stack.app)
          .post("/api/gift-card-requests")
          .set(anna)
          .set("Idempotency-Key", "contract-gift-0001")
          .send({ amountCents: 5000, description: "Pour un ami", preferredContactChannel: "email" })
          .expect(201)
      ).body,
    );
    const id = created.giftCardRequest.id;
    const adminResponse = z.strictObject({ giftCardRequest: adminGiftCardRequestSchema });
    adminGiftCardRequestListSchema.parse((await request(stack.app).get("/api/admin/gift-card-requests").set(admin).expect(200)).body);
    adminResponse.parse((await request(stack.app).get(`/api/admin/gift-card-requests/${id}`).set(admin).expect(200)).body);
    z.strictObject({ giftCardRequest: adminGiftCardRequestSchema, changed: z.boolean() }).parse(
      (await request(stack.app).patch(`/api/admin/gift-card-requests/${id}/status`).set(admin).send({ status: "completed" }).expect(200)).body,
    );
    const errors = [
      (await request(stack.app).post("/api/gift-card-requests").set(bearer(users.unverified)).set("Idempotency-Key", "contract-gift-0002").send({ amountCents: 5000, preferredContactChannel: "email" }).expect(403)).body,
      (await request(stack.app).post("/api/gift-card-requests").set(anna).set("Idempotency-Key", "contract-gift-0003").send({ amountCents: 0, preferredContactChannel: "email" }).expect(400)).body,
      (await request(stack.app).patch(`/api/admin/gift-card-requests/${id}/status`).set(admin).send({ status: "new" }).expect(409)).body,
      (await request(stack.app).get("/api/admin/gift-card-requests/5b6c7d8e-9f01-4a2b-8c3d-4e5f6a7b8c9d").set(admin).expect(404)).body,
    ];
    for (const body of errors) {
      errorSchema.parse(body);
    }
    expect(errorSchema.parse(errors[2])).toMatchObject({ from: "completed", to: "new", allowed: ["in_progress"] });
  });

  it("error bodies keep the documented shape", async () => {
    const serviceId = await insertService(stack.db, { name: "Other", durationMinutes: 30, priceCents: 3000 });
    const anna = bearer(users.clientA);
    const bodies = [
      (await request(stack.app).get(`/api/services/${serviceId}/availability?from=nope`).expect(400)).body,
      (await request(stack.app).post("/api/bookings").set(anna).send({ serviceId, startsAt: paris("2027-03-02", "11:00") }).expect(400)).body,
      (await request(stack.app).post("/api/bookings").set(bearer(users.guest)).set("Idempotency-Key", "contract-0003").send({ serviceId, startsAt: paris("2027-03-02", "11:00") }).expect(403)).body,
      (await request(stack.app).post("/api/bookings").set(anna).set("Idempotency-Key", "contract-0004").send({ serviceId, startsAt: paris("2027-03-01", "10:00") }).expect(409)).body,
      (await request(stack.app).get("/api/admin/schedule").set(anna).expect(403)).body,
      (await request(stack.app).get("/api/bookings").expect(401)).body,
      (await request(stack.app).get("/api/services/8f0c2b1e-4a5d-4c6e-9f7a-1b2c3d4e5f60").expect(404)).body,
    ];
    for (const body of bodies) {
      errorSchema.parse(body);
    }
    expect(errorSchema.parse(bodies[2]).blockers).toContain("anonymous_session");
    expect(errorSchema.parse(bodies[3]).reason).toBe("too_soon");
  });
});
