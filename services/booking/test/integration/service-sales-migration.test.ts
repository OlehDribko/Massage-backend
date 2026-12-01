import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runMigrations } from "./helpers/migrations.js";
import { CURRENT_INIT_DIR, assertDockerAvailable, startPostgres, type PostgresContainer } from "./helpers/postgres-container.js";

// Migration 20261201120000_service_sales: the old single sale of a service
// (Service.salePriceCents / saleEndsAt) is copied into ServiceSale when it
// still runs; the old columns stay untouched for older API versions.

let db: PostgresContainer | undefined;

afterEach(() => {
  db?.stop();
  db = undefined;
});

const ids = {
  running: "00000000-0000-4000-8000-0000000000c1",
  expired: "00000000-0000-4000-8000-0000000000c2",
  free: "00000000-0000-4000-8000-0000000000c3",
  none: "00000000-0000-4000-8000-0000000000c4",
};

describe("service sales migration (20261201120000_service_sales)", () => {
  it("copies only the running old sales with a positive price, from the moment of the migration; keeps the old columns", async () => {
    assertDockerAvailable();
    const database = await startPostgres(CURRENT_INIT_DIR);
    db = database;
    await runMigrations(database, "booking_app", "20261130120000_account_deletion_contact_snapshots");
    const service = (id: string, name: string, sale: string) =>
      `INSERT INTO "Service" (id, name, "durationMinutes", "priceCents", "salePriceCents", "saleEndsAt", "updatedAt")
       VALUES ('${id}', '${name}', 60, 8500, ${sale}, now())`;
    await database.query("migrator", service(ids.running, "Running sale", `6900, now() + interval '10 days'`));
    await database.query("migrator", service(ids.expired, "Expired sale", `6900, now() - interval '1 day'`));
    await database.query("migrator", service(ids.free, "Free sale", `0, now() + interval '10 days'`));
    await database.query("migrator", service(ids.none, "No sale", `NULL, NULL`));
    const before = new Date();

    await runMigrations(database);

    const after = new Date();
    const result = await database.query(
      "admin",
      `SELECT ss."serviceId"::text AS "serviceId", ss."salePriceCents", ss."startsAt", ss."endsAt", ss."endedEarlyAt",
              ss."createdByProfileId", ss."updatedByProfileId", s."saleEndsAt" AS "oldEnd"
       FROM "ServiceSale" ss JOIN "Service" s ON s.id = ss."serviceId"`,
    );
    const rows = z
      .array(
        z.object({
          serviceId: z.string(),
          salePriceCents: z.number(),
          startsAt: z.date(),
          endsAt: z.date(),
          endedEarlyAt: z.null(),
          createdByProfileId: z.null(),
          updatedByProfileId: z.null(),
          oldEnd: z.date(),
        }),
      )
      .parse(result.rows);
    expect(rows.map((row) => row.serviceId)).toEqual([ids.running]);
    const [copied] = rows;
    expect(copied?.salePriceCents).toBe(6900);
    expect(copied?.endsAt).toEqual(copied?.oldEnd);
    // startsAt = the moment the migration ran.
    expect(copied?.startsAt.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1_000);
    expect(copied?.startsAt.getTime()).toBeLessThanOrEqual(after.getTime() + 1_000);

    // The old columns are left as they were (older API versions read them).
    const old = await database.query("admin", `SELECT count(*)::int AS n FROM "Service" WHERE "salePriceCents" IS NOT NULL`);
    expect(old.rows).toEqual([{ n: 3 }]);
    // Database checks of the new table.
    for (const values of [
      `'${ids.none}', 0, now(), now() + interval '1 day'`,
      `'${ids.none}', 100, now(), now()`,
    ]) {
      await expect(
        database.query(
          "migrator",
          `INSERT INTO "ServiceSale" (id, "serviceId", "salePriceCents", "startsAt", "endsAt", "createdAt", "updatedAt")
           VALUES (gen_random_uuid(), ${values}, now(), now())`,
        ),
      ).rejects.toThrow(/check constraint/);
    }
  });
});
