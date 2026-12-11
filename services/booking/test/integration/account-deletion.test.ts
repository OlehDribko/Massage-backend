import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { CALENDAR_LOCK_KEY } from "../../src/modules/schedule/calendar-transaction.js";
import { deletedFirebaseUid } from "../../src/modules/profiles/deleted-identity.js";
import { purgeExpiredDeletedProfiles } from "../../src/modules/profiles/retention-purge.js";
import { parseBookingEvent } from "../../src/notifications/event-contract.js";
import { planNewEvents } from "../../src/notifications/store.js";
import { localDateTimeToInstant } from "../../src/modules/schedule/zoned-time.js";
import { createDatabase, type Database } from "../../src/shared/database/database.js";
import { identity } from "../helpers/fake-identity.js";
import { createCapturingLogger } from "../helpers/logs.js";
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

// Contact snapshots of bookings, account deletion by the client (DELETE
// /api/me) and the retention purge, over HTTP against real PostgreSQL with
// two API instances (helpers/booking-app.ts). Firebase is the fake provider:
// deleteUser makes the user's tokens invalid, like Firebase does.

let stack: BookingStack;
let users: Awaited<ReturnType<typeof createUsers>>;
let database: Database;

const BASE_NOW = "2027-03-01T06:00:00Z"; // Monday 07:00 in Paris (UTC+1)
const DAY = 24 * 3_600_000;

const paris = (date: string, hhmm: string): string => {
  const [h = "0", m = "0"] = hhmm.split(":");
  return localDateTimeToInstant(date, Number(h) * 60 + Number(m), "Europe/Paris").toISOString();
};

const WEEKLY = {
  intervals: [1, 2, 3, 4, 5, 6].flatMap((weekday) => [{ weekday, start: "09:00", end: "20:00" }]),
};

let counter = 0;
const next = () => String((counter += 1)).padStart(8, "0");

type Client = { token: string; uid: string; email: string };

/** A new booking-ready client (registered, verified, name and phone). */
const newClient = async (name = "Claire Client", phone = "+33612345678"): Promise<Client> => {
  const n = next();
  const client = { token: `token-del-${n}`, uid: `uid-del-${n}`, email: `claire-${n}@example.invalid` };
  stack.identities.issue(client.token, identity({ uid: client.uid, email: client.email }));
  expect((await request(stack.app).post("/api/me/sync").set(bearer(client.token))).status).toBe(200);
  expect((await request(stack.app).patch("/api/me").set(bearer(client.token)).send({ name, phone })).status).toBe(200);
  return client;
};

const book = (token: string, serviceId: string, startsAt: string, app = stack.app) =>
  request(app).post("/api/bookings").set(bearer(token)).set("Idempotency-Key", `key-${next()}`).send({ serviceId, startsAt });

const deleteAccount = (token: string, app = stack.app) => request(app).delete("/api/me").set(bearer(token));

const requestGiftCard = (token: string) =>
  request(stack.app)
    .post("/api/gift-card-requests")
    .set(bearer(token))
    .set("Idempotency-Key", `gift-${next()}`)
    .send({ amountCents: 15000, description: "Pour Marie Dupont, 06 12 34 56 78", preferredContactChannel: "phone" });

const setGiftCardStatus = (id: string, status: string) =>
  request(stack.app).patch(`/api/admin/gift-card-requests/${id}/status`).set(bearer(users.admin)).send({ status });

const giftCardIdOf = (response: request.Response): string => {
  const body: unknown = response.body;
  return z.object({ giftCardRequest: z.object({ id: z.uuid() }) }).parse(body).giftCardRequest.id;
};

const codeOf = (response: request.Response): string | undefined => {
  const body: unknown = response.body;
  return z.object({ code: z.string().optional() }).parse(body).code;
};

const profileRowSchema = z.object({
  id: z.string(),
  firebaseUid: z.string(),
  name: z.string().nullable(),
  email: z.string().nullable(),
  emailVerified: z.boolean(),
  phoneE164: z.string().nullable(),
  deletedAt: z.date().nullable(),
});
const profileRows = async (where: string) => {
  const result = await stack.db.query(
    "admin",
    `SELECT id, "firebaseUid", name, email, "emailVerified", "phoneE164", "deletedAt" FROM "UserProfile" WHERE ${where}`,
  );
  const rows: unknown = result.rows;
  return z.array(profileRowSchema).parse(rows);
};
const profileOf = async (uid: string) => {
  const [row] = await profileRows(`"firebaseUid" = '${uid}' OR "firebaseUid" = '${deletedFirebaseUid(uid)}'`);
  if (row === undefined) {
    throw new Error(`no profile for ${uid}`);
  }
  return row;
};

const snapshotSchema = z.object({
  clientName: z.string().nullable(),
  clientEmail: z.string().nullable(),
  clientPhoneE164: z.string().nullable(),
  status: z.string(),
  priceCents: z.number(),
  serviceName: z.string(),
  startsAt: z.date(),
});
const bookingRow = async (id: string) => {
  const result = await stack.db.query(
    "admin",
    `SELECT "clientName", "clientEmail", "clientPhoneE164", status::text, "priceCents", "serviceName", "startsAt" FROM "Booking" WHERE id = '${id}'`,
  );
  const row: unknown = result.rows[0];
  return snapshotSchema.parse(row);
};

const giftCardRowSchema = z.object({
  clientName: z.string().nullable(),
  clientEmail: z.string().nullable(),
  clientPhone: z.string().nullable(),
  description: z.string().nullable(),
  amountCents: z.number(),
  status: z.string(),
  createdAt: z.date(),
});
const giftCardRow = async (id: string) => {
  const result = await stack.db.query(
    "admin",
    `SELECT "clientName", "clientEmail", "clientPhone", description, "amountCents", status::text, "createdAt" FROM "GiftCardRequest" WHERE id = '${id}'`,
  );
  const row: unknown = result.rows[0];
  return giftCardRowSchema.parse(row);
};

const adminClientOf = async (bookingId: string) => {
  const response = await request(stack.app).get(`/api/admin/bookings/${bookingId}`).set(bearer(users.admin));
  expect(response.status).toBe(200);
  const body: unknown = response.body;
  return z
    .object({
      booking: z.object({
        client: z.object({
          profileId: z.string(),
          name: z.string().nullable(),
          email: z.string().nullable(),
          phone: z.string().nullable(),
          deleted: z.boolean(),
        }),
      }),
    })
    .parse(body).booking.client;
};

let serviceId: string;

beforeAll(async () => {
  stack = await startBookingStack();
  users = await createUsers(stack);
  database = createDatabase(
    { url: stack.db.url("app"), sslMode: "disable", poolMax: 2, connectTimeoutMs: 5_000, queryTimeoutMs: 10_000 },
    createCapturingLogger().logger,
  );
});

afterAll(async () => {
  await database.close();
  await stack.close();
});

beforeEach(async () => {
  await resetCalendar(stack.db);
  await stack.db.query("admin", `DELETE FROM "MarketingSubscription"`);
  stack.setNow(BASE_NOW);
  stack.identities.setDeleteOutcome("deleted");
  serviceId = await insertService(stack.db, { name: "Massage 60", durationMinutes: 60, priceCents: 6500 });
  expect((await request(stack.app).put("/api/admin/schedule/weekly").set(bearer(users.admin)).send(WEEKLY)).status).toBe(200);
});

describe("contact snapshot of a booking", () => {
  it("is taken from the profile at creation and kept through profile edits, rescheduling and cancelling", async () => {
    const client = await newClient("Claire Avant", "+33611111111");
    const created = await book(client.token, serviceId, paris("2027-03-02", "10:00"));
    expect(created.status).toBe(201);
    const id = bookingIdOf(created);
    const taken = { clientName: "Claire Avant", clientEmail: client.email, clientPhoneE164: "+33611111111" };
    expect(await bookingRow(id)).toMatchObject(taken);

    // The profile changes afterwards: the booking keeps what it had.
    expect((await request(stack.app).patch("/api/me").set(bearer(client.token)).send({ name: "Claire Après", phone: "+33622222222" })).status).toBe(200);
    const moved = await request(stack.app)
      .post(`/api/bookings/${id}/reschedule`)
      .set(bearer(client.token))
      .send({ startsAt: paris("2027-03-03", "11:00") });
    expect(moved.status).toBe(200);
    expect(await bookingRow(id)).toMatchObject(taken);

    // The admin sees the snapshot, not the current profile.
    expect(await adminClientOf(id)).toEqual({
      profileId: (await profileOf(client.uid)).id,
      name: "Claire Avant",
      email: client.email,
      phone: "+33611111111",
      deleted: false,
    });

    expect((await request(stack.app).post(`/api/bookings/${id}/cancel`).set(bearer(client.token)).send({})).status).toBe(200);
    expect(await bookingRow(id)).toMatchObject({ ...taken, status: "cancelled" });

    // A new booking takes the new contacts.
    const second = await book(client.token, serviceId, paris("2027-03-04", "10:00"));
    expect(await bookingRow(bookingIdOf(second))).toMatchObject({ clientName: "Claire Après", clientPhoneE164: "+33622222222" });
  });

  it("the client's own view has no client contacts and carries the deadlines", async () => {
    const client = await newClient();
    const startsAt = paris("2027-03-02", "10:00");
    const created = await book(client.token, serviceId, startsAt);
    const body: unknown = created.body;
    const view = z.object({ booking: z.record(z.string(), z.unknown()) }).parse(body).booking;
    expect(view).not.toHaveProperty("client");
    expect(view.deadlines).toEqual({
      // Two working hours before it (09:00–20:00 daily): Tuesday 09:00–10:00 and Monday 19:00–20:00.
      rescheduleUntil: paris("2027-03-01", "19:00"),
      // The same limit for cancelling online.
      cancelUntil: paris("2027-03-01", "19:00"),
    });

    const cancelled = await request(stack.app).post(`/api/bookings/${bookingIdOf(created)}/cancel`).set(bearer(client.token)).send({});
    expect(cancelled.body).toMatchObject({ booking: { status: "cancelled", deadlines: { rescheduleUntil: null, cancelUntil: null } } });
  });
});

describe("DELETE /api/me: who may delete", () => {
  it("401 without a token", async () => {
    const response = await request(stack.app).delete("/api/me");
    expect(response.status).toBe(401);
    expect(codeOf(response)).toBe("AUTH_REQUIRED");
  });

  it("403 ACCOUNT_DELETION_FORBIDDEN for a guest and for an admin; nothing changes", async () => {
    for (const token of [users.guest, users.admin]) {
      const response = await deleteAccount(token);
      expect(response.status).toBe(403);
      expect(codeOf(response)).toBe("ACCOUNT_DELETION_FORBIDDEN");
    }
    expect(await profileOf("uid-admin")).toMatchObject({ firebaseUid: "uid-admin", email: "admin@example.invalid", deletedAt: null });
    expect(await profileOf("uid-guest")).toMatchObject({ firebaseUid: "uid-guest", deletedAt: null });
    expect(stack.identities.deleteAttempts()).not.toContain("uid-admin");
    expect(stack.identities.deleteAttempts()).not.toContain("uid-guest");
  });
});

describe("DELETE /api/me: refused while something is pending", () => {
  it("an upcoming booking blocks (409 with the booking); after cancelling it the account can be deleted", async () => {
    const client = await newClient();
    const startsAt = paris("2027-03-02", "10:00");
    const id = bookingIdOf(await book(client.token, serviceId, startsAt));

    const refused = await deleteAccount(client.token);
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({
      message: "The account has active bookings or open gift card requests",
      code: "ACCOUNT_DELETION_BLOCKED",
      activeBookings: [
        { id, startsAt, endsAt: new Date(Date.parse(startsAt) + 3_600_000).toISOString(), serviceName: "Massage 60", phase: "upcoming" },
      ],
      openGiftCardRequests: [],
    });
    // Nothing was changed or cancelled.
    expect(await profileOf(client.uid)).toMatchObject({ firebaseUid: client.uid, email: client.email, deletedAt: null });
    expect((await bookingRow(id)).status).toBe("confirmed");
    expect(stack.identities.deleteAttempts()).not.toContain(client.uid);

    expect((await request(stack.app).post(`/api/bookings/${id}/cancel`).set(bearer(client.token)).send({})).status).toBe(200);
    expect((await deleteAccount(client.token)).status).toBe(204);
  });

  it("a booking in progress blocks until it has ended", async () => {
    const client = await newClient();
    const startsAt = paris("2027-03-02", "10:00");
    const id = bookingIdOf(await book(client.token, serviceId, startsAt));

    stack.setNow(new Date(Date.parse(startsAt) + 30 * 60_000).toISOString());
    const refused = await deleteAccount(client.token);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ activeBookings: [{ id, phase: "in_progress" }], openGiftCardRequests: [] });

    // Exactly at its end the booking is finished: no longer blocking.
    stack.setNow(new Date(Date.parse(startsAt) + 60 * 60_000).toISOString());
    expect((await deleteAccount(client.token)).status).toBe(204);
  });

  it("gift card requests new and in_progress block; completed and cancelled do not", async () => {
    const client = await newClient();
    const first = giftCardIdOf(await requestGiftCard(client.token));
    const second = giftCardIdOf(await requestGiftCard(client.token));
    expect((await setGiftCardStatus(second, "in_progress")).status).toBe(200);

    const refused = await deleteAccount(client.token);
    expect(refused.status).toBe(409);
    const body: unknown = refused.body;
    const blockers = z
      .object({ activeBookings: z.array(z.unknown()), openGiftCardRequests: z.array(z.object({ id: z.string(), status: z.string(), createdAt: z.string() })) })
      .parse(body);
    expect(blockers.activeBookings).toEqual([]);
    expect(blockers.openGiftCardRequests.map(({ id, status }) => ({ id, status }))).toEqual([
      { id: first, status: "new" },
      { id: second, status: "in_progress" },
    ]);

    expect((await setGiftCardStatus(first, "completed")).status).toBe(200);
    expect((await deleteAccount(client.token)).status).toBe(409);
    expect((await setGiftCardStatus(second, "cancelled")).status).toBe(200);
    expect((await deleteAccount(client.token)).status).toBe(204);
    // The requests stay as they were.
    expect(await giftCardRow(first)).toMatchObject({ status: "completed", clientEmail: client.email });
    expect(await giftCardRow(second)).toMatchObject({ status: "cancelled", clientEmail: client.email });
  });
});

describe("DELETE /api/me: success", () => {
  it("erases the profile, keeps bookings, requests and the marketing subscription, deletes the Firebase user", async () => {
    const client = await newClient("Claire Supprimée", "+33633333333");
    const profileId = (await profileOf(client.uid)).id;
    const past = bookingIdOf(await book(client.token, serviceId, paris("2027-03-02", "10:00")));
    const giftCard = giftCardIdOf(await requestGiftCard(client.token));
    expect((await setGiftCardStatus(giftCard, "completed")).status).toBe(200);
    await stack.db.query(
      "admin",
      `INSERT INTO "MarketingSubscription" (id, email, subscribed, "consentGivenAt", "consentSource", "consentTextVersion", "updatedAt")
       VALUES (gen_random_uuid(), '${client.email}', true, now(), 'account_request', 'v-test', now())`,
    );
    stack.setNow("2027-03-05T12:00:00Z"); // the booking is over

    const response = await deleteAccount(client.token);
    expect(response.status).toBe(204);
    expect(response.text).toBe("");

    const profile = await profileOf(client.uid);
    expect(profile).toEqual({
      id: profileId,
      firebaseUid: deletedFirebaseUid(client.uid),
      name: null,
      email: null,
      emailVerified: false,
      phoneE164: null,
      deletedAt: new Date("2027-03-05T12:00:00Z"),
    });
    expect(stack.identities.deleted()).toContain(client.uid);

    // History stays with the contacts of the time.
    expect(await bookingRow(past)).toMatchObject({
      status: "confirmed",
      clientName: "Claire Supprimée",
      clientEmail: client.email,
      clientPhoneE164: "+33633333333",
      priceCents: 6500,
    });
    expect(await giftCardRow(giftCard)).toMatchObject({ status: "completed", clientName: "Claire Supprimée", clientEmail: client.email });
    expect(await adminClientOf(past)).toEqual({
      profileId,
      name: "Claire Supprimée",
      email: client.email,
      phone: "+33633333333",
      deleted: true,
    });

    // The subscription is untouched.
    expect(
      await countRows(stack.db, `SELECT count(*)::int AS n FROM "MarketingSubscription" WHERE email = '${client.email}' AND subscribed AND "unsubscribedAt" IS NULL`),
    ).toBe(1);

    // The old token no longer works (Firebase user gone): a repeat is 401, never 500.
    for (const app of stack.apps) {
      const again = await deleteAccount(client.token, app);
      expect(again.status).toBe(401);
      expect(codeOf(again)).toBe("INVALID_TOKEN");
    }
  });

  it("a new sign-up with the same email is a new, separate profile without the old history", async () => {
    const client = await newClient();
    stack.setNow("2027-03-01T07:00:00Z");
    expect((await deleteAccount(client.token)).status).toBe(204);

    const token = `token-again-${next()}`;
    stack.identities.issue(token, identity({ uid: `uid-again-${next()}`, email: client.email }));
    const synced = await request(stack.app).post("/api/me/sync").set(bearer(token));
    expect(synced.status).toBe(200);
    const body: unknown = synced.body;
    const fresh = z.object({ profile: z.object({ id: z.string(), email: z.string(), name: z.string().nullable(), phone: z.string().nullable() }) }).parse(body).profile;
    expect(fresh.id).not.toBe((await profileOf(client.uid)).id);
    expect(fresh).toMatchObject({ email: client.email, phone: null });
    expect((await request(stack.app).get("/api/bookings").set(bearer(token))).body).toEqual({ bookings: [] });
  });

  it("an identity that never synced a profile: only the Firebase user is deleted", async () => {
    const token = `token-nosync-${next()}`;
    const uid = `uid-nosync-${next()}`;
    stack.identities.issue(token, identity({ uid, email: `nosync-${next()}@example.invalid` }));
    expect((await deleteAccount(token)).status).toBe(204);
    expect(stack.identities.deleted()).toContain(uid);
    expect(await profileRows(`"firebaseUid" IN ('${uid}', '${deletedFirebaseUid(uid)}')`)).toEqual([]);
  });
});

describe("DELETE /api/me: Firebase failure and repeats", () => {
  it("502 when Firebase fails after the database step; sync cannot restore the profile; a repeat finishes", async () => {
    const client = await newClient();
    const profileId = (await profileOf(client.uid)).id;
    stack.identities.setDeleteOutcome("unavailable");

    const failed = await deleteAccount(client.token);
    expect(failed.status).toBe(502);
    expect(failed.body).toEqual({ message: "The account could not be deleted; retry", code: "ACCOUNT_DELETION_FAILED" });
    expect(await profileOf(client.uid)).toMatchObject({ id: profileId, email: null, firebaseUid: deletedFirebaseUid(client.uid) });

    // The token is still valid in Firebase, but no route brings the profile back.
    for (const app of stack.apps) {
      const sync = await request(app).post("/api/me/sync").set(bearer(client.token));
      expect(sync.status).toBe(403);
      expect(codeOf(sync)).toBe("ACCOUNT_DELETED");
      expect(codeOf(await request(app).get("/api/me").set(bearer(client.token)))).toBe("ACCOUNT_DELETED");
      expect(codeOf(await request(app).patch("/api/me").set(bearer(client.token)).send({ name: "Back" }))).toBe("ACCOUNT_DELETED");
      expect(codeOf(await book(client.token, serviceId, paris("2027-03-02", "10:00"), app))).toBe("ACCOUNT_DELETED");
      expect(codeOf(await requestGiftCard(client.token))).toBe("ACCOUNT_DELETED");
      expect(codeOf(await request(app).get("/api/bookings").set(bearer(client.token)))).toBe("ACCOUNT_DELETED");
    }
    expect(await profileRows(`"firebaseUid" = '${client.uid}'`)).toEqual([]);
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "Booking"`)).toBe(0);

    // Still failing: the same answer, nothing breaks.
    expect((await deleteAccount(client.token, stack.apps[1])).status).toBe(502);

    stack.identities.setDeleteOutcome("deleted");
    expect((await deleteAccount(client.token)).status).toBe(204);
    expect(stack.identities.deleted()).toContain(client.uid);
    expect(await profileOf(client.uid)).toMatchObject({ id: profileId, deletedAt: new Date(BASE_NOW) });
  });

  it("two parallel deletions of the same account both succeed", async () => {
    const client = await newClient();
    const [a, b] = await Promise.all(stack.apps.map((app) => deleteAccount(client.token, app)));
    // The second may already find the Firebase user gone (401), or finish it (204).
    expect([a?.status, b?.status].sort()).toSatisfy(
      (statuses: (number | undefined)[]) => statuses.every((status) => status === 204 || status === 401) && statuses.includes(204),
    );
    expect((await profileOf(client.uid)).firebaseUid).toBe(deletedFirebaseUid(client.uid));
  });
});

describe("DELETE /api/me: concurrency with a booking from another tab", () => {
  it("a booking waiting while the account is deleted is refused, never created for the deleted profile", async () => {
    const client = await newClient();
    // Hold the calendar lock: the booking passes authentication and the
    // guard, then waits inside its transaction.
    const holder = await stack.db.connect("admin");
    try {
      await holder.query("BEGIN");
      await holder.query(`SELECT pg_advisory_xact_lock(${String(CALENDAR_LOCK_KEY)}::bigint)`);
      const pending = book(client.token, serviceId, paris("2027-03-02", "10:00"), stack.apps[1]).then((response) => response);
      await new Promise((resolve) => setTimeout(resolve, 500));

      // Nothing blocks the deletion yet: no booking exists.
      expect((await deleteAccount(client.token)).status).toBe(204);
      await holder.query("COMMIT");

      const booked = await pending;
      expect(booked.status).toBe(403);
      expect(codeOf(booked)).toBe("ACCOUNT_DELETED");
    } finally {
      await holder.end();
    }
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "Booking"`)).toBe(0);
  });

  it("a deletion waiting for a booking being written sees it and is refused", async () => {
    const client = await newClient();
    const profileId = (await profileOf(client.uid)).id;
    const startsAt = paris("2027-03-02", "10:00");
    // What the booking transaction holds: the profile row FOR KEY SHARE,
    // then the inserted booking, committed after the deletion has started.
    const writer = await stack.db.connect("admin");
    try {
      await writer.query("BEGIN");
      await writer.query(`SELECT 1 FROM "UserProfile" WHERE id = '${profileId}' FOR KEY SHARE`);
      const pending = deleteAccount(client.token).then((response) => response);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await writer.query(
        `INSERT INTO "Booking" (id, "clientProfileId", "serviceId", "serviceName", "durationMinutes", "priceCents", currency,
           "startsAt", "endsAt", "blockedUntil", "idempotencyKey", "requestFingerprint", "updatedAt")
         VALUES (gen_random_uuid(), '${profileId}', '${serviceId}', 'Massage 60', 60, 6500, 'EUR',
           '${startsAt}', '${startsAt}'::timestamptz + interval '60 minutes', '${startsAt}'::timestamptz + interval '75 minutes',
           'key-concurrent-1', 'x', now())`,
      );
      await writer.query("COMMIT");

      const deleted = await pending;
      expect(deleted.status).toBe(409);
      expect(deleted.body).toMatchObject({ code: "ACCOUNT_DELETION_BLOCKED", activeBookings: [{ startsAt, phase: "upcoming" }] });
    } finally {
      await writer.end();
    }
    expect(await profileOf(client.uid)).toMatchObject({ firebaseUid: client.uid, deletedAt: null });
  });
});

const STUDIO_EMAIL = "studio@example.invalid";

/** Plans the notification emails of all outbox events and marks them sent (accepted), like the worker would. */
const planAndSendAll = async () => {
  await planNewEvents(database.prisma, { now: new Date(), studioEmail: STUDIO_EMAIL, limit: 100, studioDelayMs: 0 });
  await stack.db.query(
    "admin",
    `UPDATE "NotificationDelivery" SET status = 'accepted', "acceptedAt" = now(), "completedAt" = now(), "resultCode" = 'accepted'
     WHERE status IN ('pending', 'in_progress')`,
  );
};

const eventRowSchema = z.object({
  id: z.string(),
  type: z.string(),
  schemaVersion: z.number(),
  aggregateType: z.string(),
  aggregateId: z.string(),
  occurredAt: z.date(),
  payload: z.record(z.string(), z.unknown()),
});
const eventsOf = async (aggregateId: string) => {
  const result = await stack.db.query(
    "admin",
    `SELECT id, type, "schemaVersion", "aggregateType", "aggregateId"::text, "occurredAt", payload FROM "OutboxEvent" WHERE "aggregateId" = '${aggregateId}' ORDER BY position`,
  );
  const rows: unknown = result.rows;
  return z.array(eventRowSchema).parse(rows);
};

const deliveryRowSchema = z.object({ recipientRole: z.string(), recipientEmail: z.string().nullable(), status: z.string() });
const deliveriesOf = async (aggregateId: string) => {
  const result = await stack.db.query(
    "admin",
    `SELECT d."recipientRole"::text AS "recipientRole", d."recipientEmail", d.status::text AS status
     FROM "NotificationDelivery" d JOIN "OutboxEvent" o ON o.id = d."eventId"
     WHERE o."aggregateId" = '${aggregateId}' ORDER BY d."eventPosition", d."recipientRole"`,
  );
  const rows: unknown = result.rows;
  return z.array(deliveryRowSchema).parse(rows);
};

const cancelByAdmin = (bookingId: string, reason: string) =>
  request(stack.app).post(`/api/admin/bookings/${bookingId}/cancel`).set(bearer(users.admin)).send({ reason });

describe("retention purge", () => {
  /** A client with a finished booking and a completed gift card request, then deleted at `deletedAt`. */
  const deletedClientWithHistory = async (deletedAt: string, startsAt = paris("2027-03-02", "10:00")) => {
    const client = await newClient("Claire Ancienne", "+33644444444");
    const booking = bookingIdOf(await book(client.token, serviceId, startsAt));
    const giftCard = giftCardIdOf(await requestGiftCard(client.token));
    expect((await setGiftCardStatus(giftCard, "completed")).status).toBe(200);
    // Cancelled by the studio with a reason that names the client.
    const cancelled = bookingIdOf(await book(client.token, serviceId, new Date(Date.parse(startsAt) + 3 * 3_600_000).toISOString()));
    expect((await cancelByAdmin(cancelled, "Claire Ancienne est malade")).status).toBe(200);
    await planAndSendAll();
    stack.setNow(deletedAt);
    expect((await deleteAccount(client.token)).status).toBe(204);
    stack.setNow(BASE_NOW);
    return { client, booking, giftCard, cancelled };
  };

  it("erases the contacts 731 days after the deletion, not earlier; keeps dates, prices and statuses; a repeat changes nothing", async () => {
    const deletedAt = "2027-03-05T12:00:00Z";
    const old = await deletedClientWithHistory(deletedAt);
    // A client who is still there, and one deleted later.
    const kept = await newClient("Claire Active", "+33655555555");
    const keptBooking = bookingIdOf(await book(kept.token, serviceId, paris("2027-03-03", "10:00")));
    const recent = await deletedClientWithHistory("2027-06-01T12:00:00Z", paris("2027-03-04", "10:00"));

    const deletedMs = Date.parse(deletedAt);
    const before = new Date(deletedMs + 731 * DAY - 1);
    // Profiles deleted by earlier tests (shared database) count as expired
    // profiles too, but their bookings and requests were reset: only the
    // rows of this test can change.
    await planAndSendAll();
    expect(await purgeExpiredDeletedProfiles(database.prisma, before)).toMatchObject({
      bookings: 0,
      giftCardRequests: 0,
      outboxEvents: 0,
      notificationDeliveries: 0,
    });
    expect(await bookingRow(old.booking)).toMatchObject({ clientName: "Claire Ancienne" });

    const at = new Date(deletedMs + 731 * DAY);
    // Dry run: counts, changes nothing.
    const dryRun = await purgeExpiredDeletedProfiles(database.prisma, at, { dryRun: true });
    // 2 bookings (one cancelled with a reason), 1 request; events: 2 created + 1 cancelled + the gift card
    // request's two (studio, "Demande reçue"); emails to the client: one per booking event and the
    // acknowledgement (the studio's are not the client's address).
    expect(dryRun).toMatchObject({ cutoff: new Date(deletedAt), bookings: 2, giftCardRequests: 1, outboxEvents: 5, notificationDeliveries: 4 });
    const eventsBefore = await eventsOf(old.booking);
    expect(eventsBefore[0]?.payload).toMatchObject({ client: { name: "Claire Ancienne", email: old.client.email } });
    const expiredProfiles = await countRows(
      stack.db,
      `SELECT count(*)::int AS n FROM "UserProfile" WHERE "deletedAt" <= '${deletedAt}'`,
    );
    expect(dryRun.expiredProfiles).toBe(expiredProfiles);
    expect(await bookingRow(old.booking)).toMatchObject({ clientName: "Claire Ancienne" });

    expect(await purgeExpiredDeletedProfiles(database.prisma, at)).toEqual({
      cutoff: new Date(deletedAt),
      expiredProfiles,
      bookings: 2,
      giftCardRequests: 1,
      outboxEvents: 5,
      notificationDeliveries: 4,
    });
    expect(await bookingRow(old.booking)).toEqual({
      clientName: null,
      clientEmail: null,
      clientPhoneE164: null,
      status: "confirmed",
      priceCents: 6500,
      serviceName: "Massage 60",
      startsAt: new Date(paris("2027-03-02", "10:00")),
    });
    expect(await giftCardRow(old.giftCard)).toMatchObject({
      clientName: null,
      clientEmail: null,
      clientPhone: null,
      description: null,
      amountCents: 15000,
      status: "completed",
    });
    expect(await adminClientOf(old.booking)).toMatchObject({ name: null, email: null, phone: null, deleted: true });
    const adminGiftCard = await request(stack.app).get(`/api/admin/gift-card-requests/${old.giftCard}`).set(bearer(users.admin));
    expect(adminGiftCard.status).toBe(200);
    expect(adminGiftCard.body).toMatchObject({ giftCardRequest: { client: { name: null, email: null, phone: null }, description: null } });

    expect(await bookingRow(old.cancelled)).toMatchObject({ clientName: null, status: "cancelled" });
    const cancelledReason = await countRows(
      stack.db,
      `SELECT count(*)::int AS n FROM "Booking" WHERE id = '${old.cancelled}' AND "cancellationReason" IS NULL AND "cancelledAt" IS NOT NULL`,
    );
    expect(cancelledReason).toBe(1);

    // Outbox: contacts and free texts gone; type, ids, dates, service and price stay.
    const [created] = await eventsOf(old.booking);
    expect(created).toMatchObject({
      id: eventsBefore[0]?.id,
      type: "booking.created",
      schemaVersion: 1,
      aggregateType: "booking",
      aggregateId: old.booking,
      occurredAt: eventsBefore[0]?.occurredAt,
    });
    expect(created?.payload).toEqual({
      ...eventsBefore[0]?.payload,
      client: { profileId: (await profileOf(old.client.uid)).id, name: null, email: null, phone: null },
    });
    // The scrubbed booking event still satisfies the consumer contract.
    expect(created === undefined ? false : parseBookingEvent(created).ok).toBe(true);
    const cancelledEvents = await eventsOf(old.cancelled);
    expect(cancelledEvents.map((event) => event.type)).toEqual(["booking.created", "booking.cancelled"]);
    expect(cancelledEvents[1]?.payload).toMatchObject({
      bookingId: old.cancelled,
      status: "cancelled",
      client: { name: null, email: null, phone: null },
      cancellation: { by: "admin", reason: null },
      service: { name: "Massage 60", priceCents: 6500 },
    });
    const [giftEvent] = await eventsOf(old.giftCard);
    expect(giftEvent?.type).toBe("gift_card_request.created");
    expect(giftEvent?.payload).toMatchObject({
      requestId: old.giftCard,
      amountCents: 15000,
      description: null,
      client: { name: null, email: null, phone: null },
    });
    // Emails: the client's address is gone, the studio's stays, statuses stay.
    for (const aggregate of [old.booking, old.cancelled]) {
      for (const delivery of await deliveriesOf(aggregate)) {
        expect(delivery.recipientEmail).toBe(delivery.recipientRole === "client" ? null : STUDIO_EMAIL);
        expect(delivery.status).not.toBe("pending");
      }
    }
    // The studio's email keeps its address; the client's "Demande reçue" lost it.
    expect(await deliveriesOf(old.giftCard)).toEqual([
      { recipientRole: "studio", recipientEmail: STUDIO_EMAIL, status: "accepted" },
      { recipientRole: "client", recipientEmail: null, status: "accepted" },
    ]);

    // Others are untouched.
    for (const other of [keptBooking, recent.booking, recent.cancelled, recent.giftCard]) {
      for (const event of await eventsOf(other)) {
        expect(JSON.stringify(event.payload)).toMatch(/"email":"[^"]+@example\.invalid"/);
      }
    }
    expect((await deliveriesOf(recent.booking)).find((delivery) => delivery.recipientRole === "client")?.recipientEmail).toBe(recent.client.email);
    expect((await deliveriesOf(keptBooking)).find((delivery) => delivery.recipientRole === "client")?.recipientEmail).toBe(kept.email);
    expect(await bookingRow(recent.cancelled)).toMatchObject({ clientName: "Claire Ancienne" });
    expect(await bookingRow(keptBooking)).toMatchObject({ clientName: "Claire Active", clientEmail: kept.email });
    expect(await bookingRow(recent.booking)).toMatchObject({ clientName: "Claire Ancienne", clientEmail: recent.client.email });
    expect(await giftCardRow(recent.giftCard)).toMatchObject({ clientEmail: recent.client.email });

    // Idempotent.
    const nothing = { bookings: 0, giftCardRequests: 0, outboxEvents: 0, notificationDeliveries: 0 };
    expect(await purgeExpiredDeletedProfiles(database.prisma, at, { dryRun: true })).toMatchObject({ expiredProfiles, ...nothing });
    expect(await purgeExpiredDeletedProfiles(database.prisma, at)).toMatchObject({ expiredProfiles, ...nothing });
    expect(await purgeExpiredDeletedProfiles(database.prisma, new Date(at.getTime() + DAY))).toMatchObject(nothing);
    expect(await bookingRow(recent.booking)).toMatchObject({ clientName: "Claire Ancienne" });
  });

  it("leaves an event whose email is still being sent for a later run", async () => {
    const deletedAt = "2027-03-05T12:00:00Z";
    const old = await deletedClientWithHistory(deletedAt);
    // A new studio email for the booking is waiting (e.g. a retry).
    const [event] = await eventsOf(old.booking);
    await stack.db.query(
      "admin",
      `UPDATE "NotificationDelivery" SET status = 'pending', "acceptedAt" = NULL, "completedAt" = NULL, "resultCode" = NULL
       WHERE "eventId" = '${event?.id ?? ""}' AND "recipientRole" = 'studio'`,
    );
    const at = new Date(Date.parse(deletedAt) + 731 * DAY);
    expect(await purgeExpiredDeletedProfiles(database.prisma, at)).toMatchObject({ bookings: 2, outboxEvents: 4, notificationDeliveries: 4 });
    expect((await eventsOf(old.booking))[0]?.payload).toMatchObject({ client: { name: "Claire Ancienne", email: old.client.email } });

    await planAndSendAll();
    expect(await purgeExpiredDeletedProfiles(database.prisma, at)).toMatchObject({ bookings: 0, outboxEvents: 1, notificationDeliveries: 0 });
    expect((await eventsOf(old.booking))[0]?.payload).toMatchObject({ client: { name: null, email: null, phone: null } });
  });

  it("the retention period is a parameter", async () => {
    const deletedAt = "2027-03-05T12:00:00Z";
    const old = await deletedClientWithHistory(deletedAt);
    const now = new Date(Date.parse(deletedAt) + 30 * DAY);
    expect(await purgeExpiredDeletedProfiles(database.prisma, now, { retentionDays: 31 })).toMatchObject({ bookings: 0 });
    expect(await purgeExpiredDeletedProfiles(database.prisma, now, { retentionDays: 30 })).toMatchObject({
      bookings: 2,
      giftCardRequests: 1,
      outboxEvents: 5,
      notificationDeliveries: 4,
    });
    expect(await bookingRow(old.booking)).toMatchObject({ clientName: null });
    await expect(purgeExpiredDeletedProfiles(database.prisma, now, { retentionDays: 0 })).rejects.toThrow(RangeError);
  });
});
