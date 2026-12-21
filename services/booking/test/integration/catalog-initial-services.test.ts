import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { localDateTimeToInstant } from "../../src/modules/schedule/zoned-time.js";
import { bearer, createUsers, startBookingStack, type BookingStack } from "./helpers/booking-app.js";

// The initial catalogue (migration 20261101120000_catalog_initial_services),
// applied by the real migration runner like every other migration, checked
// against the owner's list (test/fixtures, prices in euros as agreed).

const MIGRATION = readFileSync(
  fileURLToPath(new URL("../../prisma/migrations/20261101120000_catalog_initial_services/migration.sql", import.meta.url)),
  "utf8",
);

// Applied after it: its changes are restored when the initial one is re-run.
const PLANITY_PRICES = readFileSync(
  fileURLToPath(new URL("../../prisma/migrations/20261221130000_catalog_planity_prices/migration.sql", import.meta.url)),
  "utf8",
);

const fixtureSchema = z.array(
  z.object({ n: z.int(), id: z.uuid(), name: z.string(), durationMinutes: z.int(), priceEuros: z.int() }),
);
const EXPECTED = fixtureSchema.parse(
  JSON.parse(readFileSync(fileURLToPath(new URL("../fixtures/catalog-initial-services.json", import.meta.url)), "utf8")),
);

const rowSchema = z.object({
  id: z.string(),
  name: z.string(),
  durationMinutes: z.number(),
  priceCents: z.number(),
  currency: z.string(),
  bookable: z.boolean(),
});

let stack: BookingStack;

const services = async () => {
  const result = await stack.db.query(
    "app",
    `SELECT id, name, "durationMinutes", "priceCents", currency, "archivedAt" IS NULL AS bookable FROM "Service" ORDER BY id`,
  );
  return z.array(rowSchema).parse(result.rows);
};

// Later catalogue migrations (20261221130000_catalog_planity_prices, after
// the studio's Planity page): premium-femmes archived, the 85-minute
// myofascial and deep tissue massages at 125 €.
const LATER: Record<string, { priceEuros?: number; bookable?: boolean }> = {
  "0a879540-15e2-4e5a-8b8a-ab3ce30cc25e": { bookable: false },
  "f85a106b-7f20-4ef1-88f7-670cacee7747": { priceEuros: 125 },
  "018a645a-7ff7-48fd-a730-894ef3b62aa5": { priceEuros: 125 },
};

const expectedRows = () =>
  EXPECTED.map((service) => ({
    id: service.id,
    name: service.name,
    durationMinutes: service.durationMinutes,
    priceCents: (LATER[service.id]?.priceEuros ?? service.priceEuros) * 100,
    currency: "EUR",
    bookable: LATER[service.id]?.bookable ?? true,
  })).sort((a, b) => a.id.localeCompare(b.id));

beforeAll(async () => {
  stack = await startBookingStack(1);
});

afterAll(async () => {
  await stack.close();
});

describe("initial catalogue", () => {
  it("the owner's list: 35 services, 35 distinct fixed ids", () => {
    expect(EXPECTED).toHaveLength(35);
    expect(EXPECTED.map((service) => service.n)).toEqual(Array.from({ length: 35 }, (_, index) => index + 1));
    expect(new Set(EXPECTED.map((service) => service.id)).size).toBe(35);
    // Spot checks against the agreed table (euros → integer cents happens in the test).
    expect(EXPECTED.find((service) => service.n === 7)).toMatchObject({ name: "Massage premium pour femmes", durationMinutes: 60, priceEuros: 75 });
    expect(EXPECTED.find((service) => service.n === 16)).toMatchObject({ name: "Massage sportif", durationMinutes: 55, priceEuros: 100 });
    expect(EXPECTED.find((service) => service.n === 33)).toMatchObject({ name: "Massage myofascial", durationMinutes: 85, priceEuros: 135 });
    expect(EXPECTED.find((service) => service.n === 23)).toMatchObject({ name: "Endosphères — demi-corps, une séance", durationMinutes: 45, priceEuros: 110 });
  });

  it("after the migrations the database holds exactly these services (with the later changes): exact cents, durations, ids, bookable (texts: catalog-service-texts.test.ts)", async () => {
    expect(await services()).toEqual(expectedRows());
  });

  it("the migration writes only these ids in one explicit transaction under the calendar lock; nothing else", () => {
    expect(MIGRATION).toMatch(/^BEGIN;$/m);
    expect(MIGRATION).toMatch(/^SELECT pg_advisory_xact_lock\(7316442001\);$/m);
    expect(MIGRATION).toMatch(/^COMMIT;$/m);
    expect(MIGRATION).toMatch(/ON CONFLICT \("id"\) DO UPDATE/);
    const statements = MIGRATION.replace(/^--.*$/gm, "");
    expect(statements).not.toMatch(/\b(DELETE|TRUNCATE|DROP|ALTER)\b/i);
    expect(statements).not.toMatch(/"Booking"|"archivedAt"|gen_random_uuid/);
    for (const service of EXPECTED) {
      expect(statements).toContain(`'${service.id}'`);
    }
  });

  it("running it again changes nothing and adds no duplicates; other services are left alone", async () => {
    await stack.db.query(
      "migrator",
      `INSERT INTO "Service" (id, name, "durationMinutes", "priceCents", "archivedAt", "updatedAt") VALUES
         ('00000000-0000-4000-8000-0000000000a1', 'Other bookable', 30, 1000, NULL, now()),
         ('00000000-0000-4000-8000-0000000000a2', 'Other archived', 30, 1000, now(), now())`,
    );
    // A seeded row changed by hand in between: the re-run restores the agreed terms.
    await stack.db.query("migrator", `UPDATE "Service" SET "priceCents" = 1 WHERE id = '${EXPECTED[0]?.id ?? ""}'`);

    await stack.db.query("migrator", MIGRATION);
    await stack.db.query("migrator", MIGRATION);
    // The re-run brings back the initial prices; the later catalogue
    // migration (also re-runnable) sets the current ones again.
    await stack.db.query("migrator", PLANITY_PRICES);

    const all = await services();
    expect(all).toHaveLength(37);
    expect(all.filter((service) => service.id.startsWith("00000000-0000-4000-8000-0000000000a"))).toEqual([
      { id: "00000000-0000-4000-8000-0000000000a1", name: "Other bookable", durationMinutes: 30, priceCents: 1000, currency: "EUR", bookable: true },
      { id: "00000000-0000-4000-8000-0000000000a2", name: "Other archived", durationMinutes: 30, priceCents: 1000, currency: "EUR", bookable: false },
    ]);
    expect(all.filter((service) => !service.id.startsWith("00000000-"))).toEqual(expectedRows());
    await stack.db.query(
      "migrator",
      `DELETE FROM "Service" WHERE id IN ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a2')`,
    );
  });

  it("the public catalogue lists the 34 bookable ones; a 55-minute service is booked with the server's duration and price", async () => {
    const list = await request(stack.app).get("/api/services").expect(200);
    const listed = z.object({ services: z.array(z.object({ id: z.string() })) }).parse(list.body).services;
    expect(listed.map((service) => service.id).sort()).toEqual(
      expectedRows()
        .filter((service) => service.bookable)
        .map((service) => service.id),
    );

    const users = await createUsers(stack);
    await request(stack.app)
      .put("/api/admin/schedule/weekly")
      .set(bearer(users.admin))
      .send({ intervals: [{ weekday: 2, start: "09:00", end: "21:00" }] })
      .expect(200);
    const sportif55 = EXPECTED.find((service) => service.n === 16);
    // Only Tuesday works: 11:00 is the first start with 2 working hours before it.
    const startsAt = localDateTimeToInstant("2027-03-02", 11 * 60, "Europe/Paris");
    const booked = await request(stack.app)
      .post("/api/bookings")
      .set(bearer(users.clientA))
      .set("Idempotency-Key", "catalog-initial-0001")
      .send({ serviceId: sportif55?.id, startsAt: startsAt.toISOString() })
      .expect(201);
    expect(booked.body).toMatchObject({
      booking: {
        service: { id: sportif55?.id, name: "Massage sportif", durationMinutes: 55, priceCents: 10000, currency: "EUR" },
        endsAt: new Date(startsAt.getTime() + 55 * 60_000).toISOString(),
      },
    });
  });
});

describe("catalogue after Planity (2026-12-21)", () => {
  it("archives premium-femmes and sets the 85-minute myofascial and deep tissue prices; nothing else, under the calendar lock", () => {
    expect(PLANITY_PRICES).toMatch(/^BEGIN;$/m);
    expect(PLANITY_PRICES).toMatch(/^SELECT pg_advisory_xact_lock\(7316442001\);$/m);
    expect(PLANITY_PRICES).toMatch(/^COMMIT;$/m);
    const statements = PLANITY_PRICES.replace(/^--.*$/gm, "");
    expect(statements).not.toMatch(/\b(DELETE|TRUNCATE|DROP|ALTER|INSERT)\b/i);
    expect(statements).not.toMatch(/"Booking"/);
  });
});
