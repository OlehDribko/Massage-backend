import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { localDateTimeToInstant } from "../../src/modules/schedule/zoned-time.js";
import {
  bearer,
  bookingIdOf,
  countRows,
  createUsers,
  insertService,
  resetCalendar,
  startBookingStack,
  type BookingStack,
} from "./helpers/booking-app.js";

// Seasonal sales (owner's decisions 2026-12-01) over HTTP against real
// PostgreSQL: the admin API, the public catalogue, and the price fixed in a
// booking when it is created. Clock: Monday 2027-03-01 07:00 Paris.

let stack: BookingStack;
let users: Awaited<ReturnType<typeof createUsers>>;

const paris = (date: string, hhmm: string): string => {
  const [h = "0", m = "0"] = hhmm.split(":");
  return localDateTimeToInstant(date, Number(h) * 60 + Number(m), "Europe/Paris").toISOString();
};
const EVERY_DAY = { intervals: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: "09:00", end: "20:30" })) };

let keyCounter = 0;
const nextKey = (prefix = "sale") => `${prefix}-${String((keyCounter += 1)).padStart(8, "0")}`;

const asAdmin = () => bearer(users.admin);
const createSales = (body: object, key = nextKey()) =>
  request(stack.app).post("/api/admin/service-sales").set(asAdmin()).set("Idempotency-Key", key).send(body);
const patchSale = (id: string, body: object) => request(stack.app).patch(`/api/admin/service-sales/${id}`).set(asAdmin()).send(body);
const endSale = (id: string) => request(stack.app).post(`/api/admin/service-sales/${id}/end`).set(asAdmin()).send();
const deleteSale = (id: string) => request(stack.app).delete(`/api/admin/service-sales/${id}`).set(asAdmin());
const book = (token: string, serviceId: string, startsAt: string) =>
  request(stack.app).post("/api/bookings").set(bearer(token)).set("Idempotency-Key", nextKey("book")).send({ serviceId, startsAt });
const reschedule = (token: string, id: string, startsAt: string) =>
  request(stack.app).post(`/api/bookings/${id}/reschedule`).set(bearer(token)).send({ startsAt });

const saleSchema = z.object({
  id: z.uuid(),
  serviceId: z.uuid(),
  salePriceCents: z.number(),
  startsOn: z.string(),
  endsOn: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  status: z.enum(["scheduled", "active", "finished"]),
  endedEarlyAt: z.string().nullable(),
});
const salesOf = (response: request.Response) => {
  const body: unknown = response.body;
  return z.object({ sales: z.array(saleSchema) }).parse(body).sales;
};
const firstSaleId = (response: request.Response): string => {
  const [sale] = salesOf(response);
  if (sale === undefined) {
    throw new Error("no sale in the response");
  }
  return sale.id;
};

const priceSchema = z.object({ priceCents: z.number(), regularPriceCents: z.number(), salePriceCents: z.number().nullable() });
/** The price of a booking, as the client and as the admin see it (they must agree). */
const visitPriceOf = async (id: string, token = users.clientA) => {
  const own = z.object({ booking: z.object({ service: priceSchema }) }).parse((await request(stack.app).get(`/api/bookings/${id}`).set(bearer(token))).body).booking.service;
  const admin = z.object({ booking: z.object({ service: priceSchema }) }).parse((await request(stack.app).get(`/api/admin/bookings/${id}`).set(asAdmin())).body).booking.service;
  expect(admin).toEqual(own);
  return { priceCents: own.priceCents, regularPriceCents: own.regularPriceCents, salePriceCents: own.salePriceCents };
};

let tuina: string;
let shiatsu: string;

beforeAll(async () => {
  stack = await startBookingStack(1);
  users = await createUsers(stack);
});

afterAll(async () => {
  await stack.close();
});

beforeEach(async () => {
  await resetCalendar(stack.db);
  stack.setNow("2027-03-01T06:00:00Z");
  tuina = await insertService(stack.db, { name: "Tuina 60 min", durationMinutes: 60, priceCents: 8500 });
  shiatsu = await insertService(stack.db, { name: "Shiatsu 60 min", durationMinutes: 60, priceCents: 9000 });
  await request(stack.app).put("/api/admin/schedule/weekly").set(asAdmin()).send(EVERY_DAY).expect(200);
});

describe("access", () => {
  it("only a verified admin: a client gets 403 on every sale route", async () => {
    for (const call of [
      request(stack.app).get("/api/admin/services").set(bearer(users.clientA)),
      request(stack.app).post("/api/admin/service-sales").set(bearer(users.clientA)).set("Idempotency-Key", nextKey()).send({}),
      request(stack.app).patch(`/api/admin/service-sales/${tuina}`).set(bearer(users.clientA)).send({ salePriceCents: 1 }),
      request(stack.app).post(`/api/admin/service-sales/${tuina}/end`).set(bearer(users.clientA)).send(),
      request(stack.app).delete(`/api/admin/service-sales/${tuina}`).set(bearer(users.clientA)),
    ]) {
      expect((await call).status).toBe(403);
    }
    expect((await request(stack.app).get("/api/admin/services")).status).toBe(401);
  });
});

describe("creating sales: one period, several services, all or nothing", () => {
  it("creates both, lists them for the admin with their dates, and a repeat with the same key returns them", async () => {
    const body = { startsOn: "2027-03-03", endsOn: "2027-03-05", items: [{ serviceId: tuina, salePriceCents: 6900 }, { serviceId: shiatsu, salePriceCents: 7500 }] };
    const created = await createSales(body, "sale-batch-0001");
    expect(created.status).toBe(201);
    const sales = salesOf(created);
    expect(sales).toMatchObject([
      { serviceId: tuina, salePriceCents: 6900, startsOn: "2027-03-03", endsOn: "2027-03-05", status: "scheduled", endedEarlyAt: null },
      { serviceId: shiatsu, salePriceCents: 7500, startsOn: "2027-03-03", endsOn: "2027-03-05", status: "scheduled" },
    ]);
    // 00:00 of the first date to 24:00 of the last, Paris (winter time: UTC+1).
    expect(sales[0]).toMatchObject({ startsAt: "2027-03-02T23:00:00.000Z", endsAt: "2027-03-05T23:00:00.000Z" });

    const repeat = await createSales(body, "sale-batch-0001");
    expect(repeat.status).toBe(200);
    expect(repeat.headers["idempotent-replayed"]).toBe("true");
    expect(salesOf(repeat).map((sale) => sale.id)).toEqual(sales.map((sale) => sale.id));
    expect((await createSales({ ...body, endsOn: "2027-03-06" }, "sale-batch-0001")).body).toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "ServiceSale"`)).toBe(2);

    const admin = await request(stack.app).get("/api/admin/services").set(asAdmin());
    expect(admin.status).toBe(200);
    expect(admin.body).toMatchObject({
      timeZone: "Europe/Paris",
      services: [
        { id: shiatsu, name: "Shiatsu 60 min", priceCents: 9000, currency: "EUR", sales: [{ salePriceCents: 7500 }] },
        { id: tuina, name: "Tuina 60 min", durationMinutes: 60, priceCents: 8500, sales: [{ salePriceCents: 6900, status: "scheduled" }] },
      ],
    });
  });

  it("an invalid item refuses the whole batch, with the errors per item index", async () => {
    await stack.db.query("migrator", `UPDATE "Service" SET "archivedAt" = now() WHERE id = '${shiatsu}'`);
    const unknown = "00000000-0000-4000-8000-00000000dead";
    const response = await createSales({
      startsOn: "2027-03-03",
      endsOn: "2027-03-05",
      items: [
        { serviceId: tuina, salePriceCents: 6900 },
        { serviceId: tuina, salePriceCents: 7000 },
      ],
    });
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ code: "VALIDATION_FAILED", errors: [{ field: ["items", 1, "serviceId"] }] });

    const rows = await createSales({
      startsOn: "2027-03-03",
      endsOn: "2027-03-05",
      items: [
        { serviceId: tuina, salePriceCents: 8500 },
        { serviceId: shiatsu, salePriceCents: 5000 },
        { serviceId: unknown, salePriceCents: 5000 },
        { serviceId: "00000000-0000-4000-8000-00000000beef", salePriceCents: 1 },
      ],
    });
    expect(rows.status).toBe(400);
    expect(rows.body).toMatchObject({
      code: "VALIDATION_FAILED",
      errors: [
        { field: ["items", 0, "salePriceCents"], message: "must be below the regular price (8500 cents)" },
        { field: ["items", 1, "serviceId"], message: "the service is archived" },
        { field: ["items", 2, "serviceId"], message: "no such service" },
        { field: ["items", 3, "serviceId"], message: "no such service" },
      ],
    });
    for (const salePriceCents of [0, -100, 69.5]) {
      const bad = await createSales({ startsOn: "2027-03-03", endsOn: "2027-03-05", items: [{ serviceId: tuina, salePriceCents }] });
      expect(bad.body).toMatchObject({ code: "VALIDATION_FAILED", errors: [{ field: ["items", 0, "salePriceCents"] }] });
    }
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "ServiceSale"`)).toBe(0);
  });

  it("dates: the start today (Paris) or later, the end not before the start", async () => {
    const reversed = await createSales({ startsOn: "2027-03-05", endsOn: "2027-03-03", items: [{ serviceId: tuina, salePriceCents: 6900 }] });
    expect(reversed.body).toMatchObject({ code: "VALIDATION_FAILED", errors: [{ field: ["endsOn"], message: "must not be before startsOn" }] });
    const past = await createSales({ startsOn: "2027-02-28", endsOn: "2027-03-05", items: [{ serviceId: tuina, salePriceCents: 6900 }] });
    expect(past.body).toMatchObject({ code: "VALIDATION_FAILED", errors: [{ field: ["startsOn"], message: "must be today (2027-03-01) or later" }] });
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "ServiceSale"`)).toBe(0);
    const today = await createSales({ startsOn: "2027-03-01", endsOn: "2027-03-01", items: [{ serviceId: tuina, salePriceCents: 6900 }] });
    expect(today.status).toBe(201);
    // From today: it starts when it is created (07:00 Paris), not at 00:00.
    expect(salesOf(today)[0]).toMatchObject({ status: "active", startsOn: "2027-03-01", startsAt: "2027-03-01T06:00:00.000Z" });
  });

  it("overlapping an existing sale of the service: 409 SALE_OVERLAP listing it, nothing created; adjacent periods are fine", async () => {
    const first = firstSaleId(await createSales({ startsOn: "2027-03-03", endsOn: "2027-03-05", items: [{ serviceId: tuina, salePriceCents: 6900 }] }));
    const overlap = await createSales({
      startsOn: "2027-03-05",
      endsOn: "2027-03-08",
      items: [
        { serviceId: shiatsu, salePriceCents: 7500 },
        { serviceId: tuina, salePriceCents: 7000 },
      ],
    });
    expect(overlap.status).toBe(409);
    expect(overlap.body).toMatchObject({
      code: "SALE_OVERLAP",
      saleConflicts: [{ itemIndex: 1, serviceId: tuina, serviceName: "Tuina 60 min", sale: { id: first, startsOn: "2027-03-03", endsOn: "2027-03-05", salePriceCents: 6900 } }],
    });
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "ServiceSale"`)).toBe(1);

    const adjacent = await createSales({ startsOn: "2027-03-06", endsOn: "2027-03-08", items: [{ serviceId: tuina, salePriceCents: 7000 }] });
    expect(adjacent.status).toBe(201);
  });

  it("two admins creating overlapping sales at once: exactly one wins", async () => {
    const [a, b] = await Promise.all([
      createSales({ startsOn: "2027-03-03", endsOn: "2027-03-05", items: [{ serviceId: tuina, salePriceCents: 6900 }, { serviceId: shiatsu, salePriceCents: 7500 }] }),
      createSales({ startsOn: "2027-03-04", endsOn: "2027-03-06", items: [{ serviceId: shiatsu, salePriceCents: 7000 }, { serviceId: tuina, salePriceCents: 7000 }] }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "ServiceSale"`)).toBe(2);
  });
});

/** The price columns of a booking row. */
const priceRow = async (id: string) => {
  const result = await stack.db.query("admin", `SELECT "priceCents", "regularPriceCents", "salePriceCents" FROM "Booking" WHERE id = '${id}'`);
  const row: unknown = result.rows[0];
  return z.object({ priceCents: z.number(), regularPriceCents: z.number().nullable(), salePriceCents: z.number().nullable() }).parse(row);
};

describe("the price is fixed when the booking is created", () => {
  it("bounds of the period: 00:00 of the first date to 24:00 of the last; stored in the booking and its event", async () => {
    await createSales({ startsOn: "2027-03-03", endsOn: "2027-03-05", items: [{ serviceId: tuina, salePriceCents: 6900 }] }).expect(201);
    const before = bookingIdOf(await book(users.clientA, tuina, paris("2027-03-02", "19:00")));
    const first = bookingIdOf(await book(users.clientA, tuina, paris("2027-03-03", "09:00")));
    const last = bookingIdOf(await book(users.clientA, tuina, paris("2027-03-05", "19:00")));
    const after = bookingIdOf(await book(users.clientA, tuina, paris("2027-03-06", "09:00")));
    expect(await visitPriceOf(before)).toEqual({ priceCents: 8500, regularPriceCents: 8500, salePriceCents: null });
    expect(await visitPriceOf(first)).toEqual({ priceCents: 6900, regularPriceCents: 8500, salePriceCents: 6900 });
    expect(await visitPriceOf(last)).toEqual({ priceCents: 6900, regularPriceCents: 8500, salePriceCents: 6900 });
    expect(await visitPriceOf(after)).toEqual({ priceCents: 8500, regularPriceCents: 8500, salePriceCents: null });
    expect(await priceRow(first)).toEqual({ priceCents: 6900, regularPriceCents: 8500, salePriceCents: 6900 });
    expect(await priceRow(before)).toEqual({ priceCents: 8500, regularPriceCents: 8500, salePriceCents: null });
    // The event (emails) carries the booking's price.
    const payload = await stack.db.query("admin", `SELECT payload -> 'service' ->> 'priceCents' AS price FROM "OutboxEvent" WHERE "aggregateId" = '${first}'`);
    expect(payload.rows).toEqual([{ price: "6900" }]);
    // Another service is not on sale.
    expect(await visitPriceOf(bookingIdOf(await book(users.clientB, shiatsu, paris("2027-03-04", "10:00"))), users.clientB)).toMatchObject({ priceCents: 9000 });
  });

  it("a booking made before the sale was created keeps the regular price (28 Nov for 10 Dec, sale 1–15 Dec created on 1 Dec)", async () => {
    // Scaled to the test calendar: booked on 1 March for 10 March, sale 5–15 March created on 3 March.
    const id = bookingIdOf(await book(users.clientA, tuina, paris("2027-03-10", "10:00")));
    stack.setNow(paris("2027-03-03", "08:00"));
    await createSales({ startsOn: "2027-03-05", endsOn: "2027-03-15", items: [{ serviceId: tuina, salePriceCents: 6900 }] }).expect(201);
    expect(await visitPriceOf(id)).toEqual({ priceCents: 8500, regularPriceCents: 8500, salePriceCents: null });
    // A booking made now for the same day gets the sale price.
    expect(await visitPriceOf(bookingIdOf(await book(users.clientB, tuina, paris("2027-03-10", "12:00"))), users.clientB)).toMatchObject({ priceCents: 6900 });
  });

  it("a booking made during a sale keeps the sale price after the sale is cancelled (ended early)", async () => {
    // Booked on 2 March for 10 March during a sale 1–15 March; the sale is ended on 5 March.
    const saleId = firstSaleId(await createSales({ startsOn: "2027-03-01", endsOn: "2027-03-15", items: [{ serviceId: tuina, salePriceCents: 6900 }] }));
    stack.setNow(paris("2027-03-02", "08:00"));
    const id = bookingIdOf(await book(users.clientA, tuina, paris("2027-03-10", "10:00")));
    stack.setNow(paris("2027-03-05", "08:00"));
    const ended = await endSale(saleId);
    expect(ended.body).toMatchObject({ sale: { status: "finished", endedEarlyAt: paris("2027-03-05", "08:00"), endsOn: "2027-03-05" } });
    expect(await visitPriceOf(id)).toEqual({ priceCents: 6900, regularPriceCents: 8500, salePriceCents: 6900 });
    // A new booking for the same day after the end: the regular price.
    expect(await visitPriceOf(bookingIdOf(await book(users.clientB, tuina, paris("2027-03-10", "12:00"))), users.clientB)).toMatchObject({ priceCents: 8500 });
    expect((await endSale(saleId)).body).toMatchObject({ code: "SALE_NOT_ACTIVE", saleStatus: "finished" });
  });

  it("changing or deleting a sale that has not started does not touch bookings already made", async () => {
    const saleId = firstSaleId(await createSales({ startsOn: "2027-03-03", endsOn: "2027-03-05", items: [{ serviceId: tuina, salePriceCents: 6900 }] }));
    const inside = bookingIdOf(await book(users.clientA, tuina, paris("2027-03-04", "10:00")));
    expect((await patchSale(saleId, { salePriceCents: 6000, endsOn: "2027-03-10" })).body).toMatchObject({ changed: true, sale: { salePriceCents: 6000, endsOn: "2027-03-10" } });
    expect(await visitPriceOf(inside)).toMatchObject({ priceCents: 6900 });
    expect((await deleteSale(saleId)).body).toEqual({ id: saleId, deleted: true });
    expect(await visitPriceOf(inside)).toEqual({ priceCents: 6900, regularPriceCents: 8500, salePriceCents: 6900 });
    expect((await deleteSale(saleId)).status).toBe(404);
  });

  it("rescheduling keeps the price: into a sale stays regular, out of a sale stays on sale", async () => {
    await createSales({ startsOn: "2027-03-03", endsOn: "2027-03-05", items: [{ serviceId: tuina, salePriceCents: 6900 }] }).expect(201);
    const regular = bookingIdOf(await book(users.clientA, tuina, paris("2027-03-02", "10:00")));
    const onSale = bookingIdOf(await book(users.clientA, tuina, paris("2027-03-04", "10:00")));
    expect((await reschedule(users.clientA, regular, paris("2027-03-04", "14:00"))).body).toMatchObject({ booking: { service: { priceCents: 8500, salePriceCents: null } } });
    expect((await reschedule(users.clientA, onSale, paris("2027-03-08", "10:00"))).body).toMatchObject({ booking: { service: { priceCents: 6900, regularPriceCents: 8500, salePriceCents: 6900 } } });
    const events = await stack.db.query("admin", `SELECT payload -> 'service' ->> 'priceCents' AS price FROM "OutboxEvent" WHERE "aggregateId" = '${onSale}' ORDER BY position`);
    expect(events.rows).toEqual([{ price: "6900" }, { price: "6900" }]);
  });

  it("a sale over the March change of time (2027-03-28) covers the whole local days", async () => {
    stack.setNow("2027-03-20T08:00:00Z");
    await createSales({ startsOn: "2027-03-28", endsOn: "2027-03-28", items: [{ serviceId: tuina, salePriceCents: 6900 }] }).expect(201);
    const service = await request(stack.app).get(`/api/services/${tuina}`);
    expect(service.body).toMatchObject({ service: { sales: [{ salePriceCents: 6900, startsAt: "2027-03-27T23:00:00.000Z", endsAt: "2027-03-28T22:00:00.000Z" }] } });
    expect(await visitPriceOf(bookingIdOf(await book(users.clientA, tuina, paris("2027-03-28", "19:00"))))).toMatchObject({ priceCents: 6900 });
    expect(await visitPriceOf(bookingIdOf(await book(users.clientA, tuina, paris("2027-03-29", "09:00"))))).toMatchObject({ priceCents: 8500 });
  });

  it("a sale over the October change of time (2027-10-31) ends at 24:00 of the 25-hour day", async () => {
    stack.setNow("2027-10-25T08:00:00Z");
    const sale = salesOf(await createSales({ startsOn: "2027-10-30", endsOn: "2027-10-31", items: [{ serviceId: tuina, salePriceCents: 6900 }] }))[0];
    expect(sale).toMatchObject({ startsAt: "2027-10-29T22:00:00.000Z", endsAt: "2027-10-31T23:00:00.000Z", startsOn: "2027-10-30", endsOn: "2027-10-31" });
    expect(await visitPriceOf(bookingIdOf(await book(users.clientA, tuina, paris("2027-10-31", "19:00"))))).toMatchObject({ priceCents: 6900 });
    expect(await visitPriceOf(bookingIdOf(await book(users.clientA, tuina, paris("2027-11-01", "09:00"))))).toMatchObject({ priceCents: 8500 });
  });
});

describe("managing a sale", () => {
  it("a sale that has not started can be changed (with the checks of a new one); one that has started cannot be changed or deleted, only ended", async () => {
    const saleId = firstSaleId(await createSales({ startsOn: "2027-03-03", endsOn: "2027-03-05", items: [{ serviceId: tuina, salePriceCents: 6900 }] }));
    expect((await patchSale(saleId, { endsOn: "2027-03-06" })).body).toMatchObject({ changed: true, sale: { endsOn: "2027-03-06" } });
    expect((await patchSale(saleId, { endsOn: "2027-03-06" })).body).toMatchObject({ changed: false });
    expect((await patchSale(saleId, { salePriceCents: 8500 })).body).toMatchObject({
      code: "VALIDATION_FAILED",
      errors: [{ field: ["salePriceCents"], message: "must be below the regular price (8500 cents)" }],
    });
    expect((await patchSale(saleId, { startsOn: "2027-02-28" })).body).toMatchObject({
      code: "VALIDATION_FAILED",
      errors: [{ field: ["startsOn"], message: "must be today (2027-03-01) or later" }],
    });
    await createSales({ startsOn: "2027-03-12", endsOn: "2027-03-14", items: [{ serviceId: tuina, salePriceCents: 7000 }] }).expect(201);
    expect((await patchSale(saleId, { endsOn: "2027-03-12" })).body).toMatchObject({
      code: "SALE_OVERLAP",
      saleConflicts: [{ itemIndex: null, serviceId: tuina, sale: { startsOn: "2027-03-12", endsOn: "2027-03-14", salePriceCents: 7000 } }],
    });
    expect((await endSale(saleId)).body).toMatchObject({ code: "SALE_NOT_ACTIVE", saleStatus: "scheduled" });

    // Started: no change, no delete; ending is the only way.
    stack.setNow(paris("2027-03-04", "12:00"));
    expect((await patchSale(saleId, { salePriceCents: 6000 })).body).toMatchObject({ code: "SALE_ALREADY_STARTED", saleStatus: "active" });
    expect((await patchSale(saleId, { endsOn: "2027-03-10" })).status).toBe(409);
    expect((await deleteSale(saleId)).body).toMatchObject({ code: "SALE_ALREADY_STARTED", saleStatus: "active" });
    const ended = await endSale(saleId);
    expect(ended.body).toMatchObject({ sale: { status: "finished", endsAt: paris("2027-03-04", "12:00"), endedEarlyAt: paris("2027-03-04", "12:00"), endsOn: "2027-03-04" } });
    expect((await patchSale(saleId, { salePriceCents: 6000 })).body).toMatchObject({ code: "SALE_ALREADY_STARTED", saleStatus: "finished" });
    expect((await request(stack.app).patch("/api/admin/service-sales/00000000-0000-4000-8000-00000000dead").set(asAdmin()).send({ salePriceCents: 1 })).status).toBe(404);
  });
});

describe("a sale from today starts when it is written (a sale ended early today does not block a new one)", () => {
  const catalogueSalesOf = async (serviceId: string) =>
    z
      .object({ service: z.object({ effectivePriceCents: z.number(), sales: z.array(z.object({ salePriceCents: z.number(), startsAt: z.string(), endsAt: z.string() })) }) })
      .parse((await request(stack.app).get(`/api/services/${serviceId}`)).body).service;

  it("ended today at 14:05, a new one from today at the same moment: 201, it starts at 14:05; slots still to come get the new price", async () => {
    const ended = firstSaleId(await createSales({ startsOn: "2027-03-01", endsOn: "2027-03-10", items: [{ serviceId: tuina, salePriceCents: 6900 }] }));
    stack.setNow(paris("2027-03-01", "14:05"));
    await endSale(ended).expect(200);
    // The same instant as the end: [startsAt, endsAt) periods only touch.
    const created = await createSales({ startsOn: "2027-03-01", endsOn: "2027-03-05", items: [{ serviceId: tuina, salePriceCents: 7500 }] });
    expect(created.status).toBe(201);
    expect(salesOf(created)[0]).toMatchObject({
      status: "active",
      startsOn: "2027-03-01",
      endsOn: "2027-03-05",
      startsAt: paris("2027-03-01", "14:05"),
      endsAt: paris("2027-03-06", "00:00"),
      endedEarlyAt: null,
    });
    // The catalogue lists one sale, the new one, from the moment it was created.
    expect(await catalogueSalesOf(tuina)).toEqual({
      effectivePriceCents: 7500,
      sales: [{ salePriceCents: 7500, startsAt: paris("2027-03-01", "14:05"), endsAt: paris("2027-03-06", "00:00") }],
    });
    // A visit later today and one in the period: the new sale price.
    expect(await visitPriceOf(bookingIdOf(await book(users.clientA, tuina, paris("2027-03-01", "19:00"))))).toEqual({ priceCents: 7500, regularPriceCents: 8500, salePriceCents: 7500 });
    expect(await visitPriceOf(bookingIdOf(await book(users.clientA, tuina, paris("2027-03-05", "19:00"))))).toMatchObject({ priceCents: 7500 });
    expect(await visitPriceOf(bookingIdOf(await book(users.clientA, tuina, paris("2027-03-06", "09:00"))))).toMatchObject({ priceCents: 8500 });
  });

  it("a running sale (not ended) still blocks a new one from today: 409 naming it", async () => {
    const running = firstSaleId(await createSales({ startsOn: "2027-03-01", endsOn: "2027-03-10", items: [{ serviceId: tuina, salePriceCents: 6900 }] }));
    stack.setNow(paris("2027-03-01", "14:05"));
    const overlap = await createSales({ startsOn: "2027-03-01", endsOn: "2027-03-01", items: [{ serviceId: tuina, salePriceCents: 7500 }] });
    expect(overlap.status).toBe(409);
    expect(overlap.body).toMatchObject({ code: "SALE_OVERLAP", saleConflicts: [{ itemIndex: 0, serviceId: tuina, sale: { id: running, startsOn: "2027-03-01", endsOn: "2027-03-10" } }] });
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "ServiceSale"`)).toBe(1);
  });

  it("a sale scheduled from tomorrow blocks a new one from tomorrow: 409", async () => {
    const scheduled = firstSaleId(await createSales({ startsOn: "2027-03-02", endsOn: "2027-03-04", items: [{ serviceId: tuina, salePriceCents: 6900 }] }));
    const overlap = await createSales({ startsOn: "2027-03-02", endsOn: "2027-03-02", items: [{ serviceId: tuina, salePriceCents: 7500 }] });
    expect(overlap.status).toBe(409);
    expect(overlap.body).toMatchObject({ code: "SALE_OVERLAP", saleConflicts: [{ serviceId: tuina, sale: { id: scheduled, startsOn: "2027-03-02" } }] });
  });

  it("PATCH of a scheduled sale to start today, after a sale ended early today: 200, it starts now", async () => {
    const ended = firstSaleId(await createSales({ startsOn: "2027-03-01", endsOn: "2027-03-03", items: [{ serviceId: tuina, salePriceCents: 6900 }] }));
    const scheduled = firstSaleId(await createSales({ startsOn: "2027-03-05", endsOn: "2027-03-08", items: [{ serviceId: tuina, salePriceCents: 7500 }] }));
    stack.setNow(paris("2027-03-01", "14:05"));
    expect((await patchSale(scheduled, { startsOn: "2027-03-01" })).body).toMatchObject({ code: "SALE_OVERLAP", saleConflicts: [{ sale: { id: ended } }] });
    await endSale(ended).expect(200);
    stack.setNow(paris("2027-03-01", "14:10"));
    const moved = await patchSale(scheduled, { startsOn: "2027-03-01" });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ changed: true, sale: { status: "active", startsOn: "2027-03-01", endsOn: "2027-03-08", startsAt: paris("2027-03-01", "14:10") } });
  });

  it("PATCH of the end or the price only keeps startsAt", async () => {
    const scheduled = firstSaleId(await createSales({ startsOn: "2027-03-05", endsOn: "2027-03-08", items: [{ serviceId: tuina, salePriceCents: 7500 }] }));
    stack.setNow(paris("2027-03-01", "14:05"));
    const changed = await patchSale(scheduled, { endsOn: "2027-03-09", salePriceCents: 7000 });
    expect(changed.body).toMatchObject({ changed: true, sale: { startsOn: "2027-03-05", startsAt: paris("2027-03-05", "00:00"), endsOn: "2027-03-09", salePriceCents: 7000 } });
  });

  it("a new sale from today with no other: starts when created; the catalogue lists it once from that moment", async () => {
    stack.setNow(paris("2027-03-01", "10:30"));
    const created = await createSales({ startsOn: "2027-03-01", endsOn: "2027-03-02", items: [{ serviceId: tuina, salePriceCents: 6900 }] });
    expect(salesOf(created)[0]).toMatchObject({ status: "active", startsOn: "2027-03-01", startsAt: paris("2027-03-01", "10:30") });
    expect(await catalogueSalesOf(tuina)).toEqual({
      effectivePriceCents: 6900,
      sales: [{ salePriceCents: 6900, startsAt: paris("2027-03-01", "10:30"), endsAt: paris("2027-03-03", "00:00") }],
    });
  });
});

describe("public catalogue (compatible fields plus sales)", () => {
  it("no sale: regular price, nulls, empty sales", async () => {
    const response = await request(stack.app).get(`/api/services/${tuina}`);
    expect(response.body).toMatchObject({
      service: { priceCents: 8500, effectivePriceCents: 8500, salePriceCents: null, saleEndsAt: null, sales: [] },
    });
  });

  it("an active sale fills the current fields; upcoming sales within the horizon are listed, later ones not", async () => {
    await createSales({ startsOn: "2027-03-01", endsOn: "2027-03-02", items: [{ serviceId: tuina, salePriceCents: 6900 }] }).expect(201);
    await createSales({ startsOn: "2027-04-10", endsOn: "2027-04-12", items: [{ serviceId: tuina, salePriceCents: 7500 }] }).expect(201);
    // The horizon ends with 2027-04-15 (today + 45): a sale from 04-16 is not shown yet.
    await createSales({ startsOn: "2027-04-16", endsOn: "2027-04-20", items: [{ serviceId: tuina, salePriceCents: 7000 }] }).expect(201);
    const list = await request(stack.app).get("/api/services");
    const tuinaView = z.object({ services: z.array(z.looseObject({ id: z.string() })) }).parse(list.body).services.find((service) => service.id === tuina);
    expect(tuinaView).toMatchObject({
      priceCents: 8500,
      effectivePriceCents: 6900,
      salePriceCents: 6900,
      saleEndsAt: "2027-03-02T23:00:00.000Z",
      sales: [
        { salePriceCents: 6900, startsAt: "2027-03-01T06:00:00.000Z", endsAt: "2027-03-02T23:00:00.000Z" },
        { salePriceCents: 7500, startsAt: "2027-04-09T22:00:00.000Z", endsAt: "2027-04-12T22:00:00.000Z" },
      ],
    });
    // Exactly at the end of the active sale the regular price applies.
    stack.setNow("2027-03-02T23:00:00.000Z");
    expect((await request(stack.app).get(`/api/services/${tuina}`)).body).toMatchObject({
      service: { effectivePriceCents: 8500, salePriceCents: null, saleEndsAt: null, sales: [{ salePriceCents: 7500 }, { salePriceCents: 7000 }] },
    });
  });
});
