import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { purgeExpiredGiftCards } from "../../src/modules/gift-cards/issued/issued-card.retention.js";
import { DEFAULT_TUNING } from "../../src/notifications/config.js";
import { createWorker } from "../../src/notifications/worker.js";
import { createDatabase, type Database } from "../../src/shared/database/database.js";
import { TEST_BRAND } from "../helpers/brand.js";
import { createFakeEmailProvider } from "../helpers/fake-email-provider.js";
import { createCapturingLogger } from "../helpers/logs.js";
import { bearer, countRows, createUsers, insertService, resetCalendar, startBookingStack, type BookingStack } from "./helpers/booking-app.js";

// Gift cards issued by the admin (sold outside the site) against real
// PostgreSQL: the admin API over HTTP, the emails through the outbox and the
// notifications worker with a fake provider (no network, no real email).

let stack: BookingStack;
let users: Awaited<ReturnType<typeof createUsers>>;
let database: Database;
let clock = Date.parse("2026-12-02T09:00:00Z");
const now = () => new Date(clock);
let fake = createFakeEmailProvider({ now });

const worker = (allowlist: ReadonlySet<string> | null = null) =>
  createWorker({
    prisma: database.prisma,
    provider: fake.provider,
    logger: createCapturingLogger().logger,
    workerId: "worker-gift",
    studioEmail: "studio@example.invalid",
    senderName: "Studio",
    recipientAllowlist: allowlist,
    brand: TEST_BRAND,
    tuning: DEFAULT_TUNING,
    now,
  });

const api = "/api/admin/gift-cards";
let keyCounter = 0;
const key = () => `gift-issue-${String((keyCounter += 1)).padStart(6, "0")}`;
const issue = (body: object, idempotencyKey = key()) => request(stack.app).post(api).set(bearer(users.admin)).set("Idempotency-Key", idempotencyKey).send(body);
const resend = (id: string, to: string, idempotencyKey = key()) =>
  request(stack.app).post(`${api}/${id}/resend`).set(bearer(users.admin)).set("Idempotency-Key", idempotencyKey).send({ to });

const emailState = z.object({ status: z.enum(["pending", "sent", "failed"]), reason: z.string().nullable(), requestedAt: z.string() }).nullable();
const cardSchema = z.object({
  giftCard: z.object({
    id: z.string(),
    serialNumber: z.string(),
    issuedOn: z.string(),
    validUntil: z.string(),
    emails: z.object({ sender: emailState, recipient: emailState }),
  }),
});
const cardOf = (response: request.Response) => {
  const body: unknown = response.body;
  return cardSchema.parse(body).giftCard;
};
const getCard = async (id: string) => cardOf(await request(stack.app).get(`${api}/${id}`).set(bearer(users.admin)).expect(200));

const people = {
  sender: { firstName: "Marie", lastName: "Dupont", email: "Marie@Example.invalid" },
  recipient: { firstName: "Paul", lastName: "Martin", email: "paul@example.invalid" },
};
let tuina: string;

beforeAll(async () => {
  stack = await startBookingStack(1, { notifications: { wake: () => undefined } });
  users = await createUsers(stack);
  database = createDatabase(
    { url: stack.db.url("app"), sslMode: "disable", poolMax: 4, connectTimeoutMs: 5_000, queryTimeoutMs: 10_000 },
    createCapturingLogger().logger,
  );
});

afterAll(async () => {
  await database.close();
  await stack.close();
});

beforeEach(async () => {
  await stack.db.query("admin", `TRUNCATE "GiftCardWriteRequest", "GiftCard"`);
  await resetCalendar(stack.db);
  clock = Date.parse("2026-12-02T09:00:00Z");
  stack.setNow(new Date(clock).toISOString());
  fake = createFakeEmailProvider({ now });
  tuina = await insertService(stack.db, { name: "Tuina", durationMinutes: 60, priceCents: 8500 });
});

describe("issuing a card", () => {
  it("massage card: the service snapshot, validity 6 months by default, two emails queued and then sent", async () => {
    const created = await issue({ kind: "service", serviceId: tuina, serialNumber: " CC-2026-0004 ", ...people });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      giftCard: {
        serialNumber: "CC-2026-0004",
        kind: "service",
        service: { id: tuina, name: "Tuina", durationMinutes: 60 },
        amountCents: null,
        sender: { firstName: "Marie", lastName: "Dupont", email: "marie@example.invalid" },
        recipient: { email: "paul@example.invalid" },
        issuedOn: "2026-12-02",
        validUntil: "2027-06-02",
        giftCardRequestId: null,
        emails: { sender: { status: "pending" }, recipient: { status: "pending" } },
      },
    });
    const card = cardOf(created);
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "OutboxEvent" WHERE type = 'gift_card.sent'`)).toBe(2);

    await worker().tick();
    expect(fake.sent.map((email) => [email.to, email.subject]).sort()).toEqual([
      ["marie@example.invalid", "Votre carte cadeau pour Paul Martin est prête"],
      ["paul@example.invalid", "Marie Dupont vous offre une carte cadeau"],
    ]);
    expect(fake.sent.every((email) => !email.text.includes("désinscri"))).toBe(true);
    expect((await getCard(card.id)).emails).toMatchObject({ sender: { status: "sent" }, recipient: { status: "sent" } });
  });

  it("amount card, explicit dates; 31 August + 6 months = end of February", async () => {
    const created = await issue({ kind: "amount", amountCents: 12000, serialNumber: "CC-2026-0005", issuedOn: "2026-08-31", ...people });
    expect(created.body).toMatchObject({ giftCard: { kind: "amount", service: null, amountCents: 12000, issuedOn: "2026-08-31", validUntil: "2027-02-28" } });
    const explicit = await issue({ kind: "amount", amountCents: 5000, serialNumber: "CC-2026-0006", issuedOn: "2026-12-02", validUntil: "2027-01-31", ...people });
    expect(explicit.body).toMatchObject({ giftCard: { validUntil: "2027-01-31" } });
    const reversed = await issue({ kind: "amount", amountCents: 5000, serialNumber: "CC-2026-0007", issuedOn: "2026-12-02", validUntil: "2026-12-01", ...people });
    expect(reversed.body).toMatchObject({ code: "VALIDATION_FAILED", errors: [{ field: ["validUntil"] }] });
  });

  it("abonnement card: the package as given, no service or amount; its own event type; emails name it with sessions × duration", async () => {
    const abonnement = { name: "Abonnement Massage Tuina", sessions: 5, durationMinutes: 60 };
    const created = await issue({ kind: "abonnement", abonnement, serialNumber: "CC-2026-0010", ...people });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ giftCard: { kind: "abonnement", service: null, amountCents: null, abonnement } });
    const card = cardOf(created);
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "OutboxEvent" WHERE type = 'gift_card.abonnement_sent'`)).toBe(2);
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "OutboxEvent" WHERE type = 'gift_card.sent'`)).toBe(0);

    // An older process does not know the type: it leaves the events for this one.
    const older = createWorker({
      prisma: database.prisma,
      provider: fake.provider,
      logger: createCapturingLogger().logger,
      workerId: "worker-older",
      studioEmail: "studio@example.invalid",
      senderName: "Studio",
      recipientAllowlist: null,
      brand: TEST_BRAND,
      tuning: DEFAULT_TUNING,
      handledEventTypes: ["booking.created", "booking.rescheduled", "booking.cancelled", "gift_card_request.created", "gift_card_request.received", "gift_card.issued", "gift_card.sent"],
      now,
    });
    expect(await older.tick()).toEqual({ planned: 0, handled: 0 });

    await worker().tick();
    expect(fake.sent).toHaveLength(2);
    for (const email of fake.sent) {
      expect(email.text).toMatch(/Abonnement : Abonnement Massage Tuina\nSéances : 5 × 1\sh/);
      expect(email.text).not.toMatch(/€/);
    }
    expect((await getCard(card.id)).emails).toMatchObject({ sender: { status: "sent" }, recipient: { status: "sent" } });
    // Listed and resent like the other kinds.
    const list = await request(stack.app).get(api).set(bearer(users.admin)).expect(200);
    expect(list.body).toMatchObject({ giftCards: [{ id: card.id, kind: "abonnement", abonnement }] });
    await resend(card.id, "recipient").expect(200);
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "OutboxEvent" WHERE type = 'gift_card.abonnement_sent'`)).toBe(3);
  });

  it("abonnement card: the database refuses a package without its sessions or with a service", async () => {
    await issue({ kind: "abonnement", abonnement: { name: "Abonnement", sessions: 5, durationMinutes: 60 }, serialNumber: "CC-X", ...people }).expect(201);
    for (const change of [`"sessions" = NULL`, `"abonnementName" = NULL`, `"durationMinutes" = NULL`, `"amountCents" = 100`, `"sessions" = 1`]) {
      await expect(stack.db.query("admin", `UPDATE "GiftCard" SET ${change}`), change).rejects.toThrow(/GiftCard_kind/);
    }
  });

  it("the same address for both: one email, the receiver's", async () => {
    const same = { ...people, sender: { ...people.sender, email: "paul@example.invalid" } };
    const card = cardOf(await issue({ kind: "amount", amountCents: 12000, serialNumber: "CC-1", ...same }));
    expect(card.emails.sender).toBeNull();
    await worker().tick();
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.subject).toBe("Marie Dupont vous offre une carte cadeau");
  });

  it("the number is unique regardless of case: 409 GIFT_CARD_SERIAL_TAKEN", async () => {
    await issue({ kind: "amount", amountCents: 12000, serialNumber: "CC-2026-0004", ...people }).expect(201);
    const taken = await issue({ kind: "amount", amountCents: 12000, serialNumber: "cc-2026-0004", ...people });
    expect(taken.status).toBe(409);
    expect(taken.body).toMatchObject({ code: "GIFT_CARD_SERIAL_TAKEN" });
    const [a, b] = await Promise.all([
      issue({ kind: "amount", amountCents: 100, serialNumber: "X-1", ...people }),
      issue({ kind: "amount", amountCents: 200, serialNumber: "x-1", ...people }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
  });

  it("Idempotency-Key: a repeat returns the same card and queues nothing more; another body with the key is 422", async () => {
    const body = { kind: "amount", amountCents: 12000, serialNumber: "CC-9", ...people };
    const first = await issue(body, "gift-same-key-0001");
    const repeat = await issue(body, "gift-same-key-0001");
    expect(repeat.status).toBe(200);
    expect(repeat.headers["idempotent-replayed"]).toBe("true");
    expect(cardOf(repeat).id).toBe(cardOf(first).id);
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "OutboxEvent"`)).toBe(2);
    expect((await issue({ ...body, amountCents: 13000 }, "gift-same-key-0001")).body).toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
    expect((await request(stack.app).post(api).set(bearer(users.admin)).send(body)).body).toMatchObject({ code: "IDEMPOTENCY_KEY_REQUIRED" });
  });

  it("refuses an unknown or archived service, and an unknown gift card request", async () => {
    expect((await issue({ kind: "service", serviceId: "00000000-0000-4000-8000-00000000dead", serialNumber: "S-1", ...people })).body).toMatchObject({ code: "SERVICE_NOT_FOUND" });
    await stack.db.query("migrator", `UPDATE "Service" SET "archivedAt" = now() WHERE id = '${tuina}'`);
    expect((await issue({ kind: "service", serviceId: tuina, serialNumber: "S-2", ...people })).status).toBe(404);
    const unknownRequest = await issue({ kind: "amount", amountCents: 100, serialNumber: "S-3", giftCardRequestId: "00000000-0000-4000-8000-00000000beef", ...people });
    expect(unknownRequest.body).toMatchObject({ code: "VALIDATION_FAILED", errors: [{ field: ["giftCardRequestId"] }] });
    expect((await issue({ kind: "amount", amountCents: 100, serialNumber: "bad_serial", ...people })).body).toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("only a verified admin", async () => {
    expect((await request(stack.app).get(api).set(bearer(users.clientA))).status).toBe(403);
    expect((await request(stack.app).post(api).set(bearer(users.clientA)).set("Idempotency-Key", key()).send({})).status).toBe(403);
  });
});

describe("emails, resend and the list", () => {
  it("resend to one recipient queues one email; a repeat of the request queues none", async () => {
    const card = cardOf(await issue({ kind: "amount", amountCents: 12000, serialNumber: "R-1", ...people }));
    await worker().tick();
    expect(fake.sent).toHaveLength(2);

    clock += 60_000;
    const again = await resend(card.id, "sender", "gift-resend-0001");
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ changed: true, giftCard: { emails: { sender: { status: "pending" }, recipient: { status: "sent" } } } });
    expect((await resend(card.id, "sender", "gift-resend-0001")).body).toMatchObject({ changed: false });
    expect((await resend(card.id, "both", "gift-resend-0001")).body).toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
    await worker().tick();
    expect(fake.sent).toHaveLength(3);
    expect(fake.sent[2]).toMatchObject({ to: "marie@example.invalid", subject: "Votre carte cadeau pour Paul Martin est prête" });

    await resend(card.id, "both").expect(200);
    await worker().tick();
    expect(fake.sent).toHaveLength(5);
    expect((await getCard(card.id)).emails).toMatchObject({ sender: { status: "sent" }, recipient: { status: "sent" } });
    expect((await resend("00000000-0000-4000-8000-00000000dead", "both")).status).toBe(404);
  });

  it("on staging the allowlist applies: an address outside it is not emailed (failed, recipient_not_allowed)", async () => {
    const card = cardOf(await issue({ kind: "amount", amountCents: 12000, serialNumber: "A-1", ...people }));
    await worker(new Set(["paul@example.invalid"])).tick();
    expect(fake.sent.map((email) => email.to)).toEqual(["paul@example.invalid"]);
    expect((await getCard(card.id)).emails).toMatchObject({ sender: { status: "failed", reason: "recipient_not_allowed" }, recipient: { status: "sent" } });
  });

  it("lists newest first with pagination", async () => {
    for (const serial of ["L-1", "L-2", "L-3"]) {
      clock += 60_000;
      stack.setNow(new Date(clock).toISOString());
      await issue({ kind: "amount", amountCents: 1000, serialNumber: serial, ...people }).expect(201);
    }
    const page = await request(stack.app).get(`${api}?page=1&pageSize=2`).set(bearer(users.admin)).expect(200);
    expect(page.body).toMatchObject({ page: 1, pageSize: 2, total: 3, giftCards: [{ serialNumber: "L-3" }, { serialNumber: "L-2" }] });
    expect((await request(stack.app).get(`${api}?pageSize=101`).set(bearer(users.admin))).status).toBe(400);
    expect((await request(stack.app).get(`${api}/00000000-0000-4000-8000-00000000dead`).set(bearer(users.admin))).body).toMatchObject({ code: "GIFT_CARD_NOT_FOUND" });
  });
});

describe("the giver is optional (owner's decision 2026-12-02)", () => {
  const recipientOnly = { recipient: people.recipient };

  it("no giver: sender null, one email to the receiver that does not mention a giver; {} and blanks mean the same", async () => {
    const created = await issue({ kind: "amount", amountCents: 12000, serialNumber: "A-1", ...recipientOnly });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ giftCard: { sender: null, recipient: { firstName: "Paul" }, personalDataErasedAt: null, emails: { sender: null, recipient: { status: "pending" } } } });
    const blanks: [string, object | null][] = [["A-2", null], ["A-3", {}], ["A-4", { firstName: "", lastName: " ", email: "" }]];
    for (const [serial, sender] of blanks) {
      expect((await issue({ kind: "amount", amountCents: 12000, serialNumber: serial, sender, ...recipientOnly })).body, serial).toMatchObject({ giftCard: { sender: null, emails: { sender: null } } });
    }
    // The database keeps an anonymous giver apart from erased data.
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "GiftCard" WHERE "senderFirstName" IS NULL AND "senderEmail" IS NULL AND "personalDataErasedAt" IS NULL`)).toBe(4);

    await worker().tick();
    expect(fake.sent).toHaveLength(4);
    for (const email of fake.sent) {
      expect(email.to).toBe("paul@example.invalid");
      expect(email.subject).toBe("Une carte cadeau pour vous");
      expect(email.text).toContain("Bonjour Paul, un moment de détente vous est offert.");
      expect(`${email.html}${email.text}`).not.toMatch(/offert par|vous offre/);
    }
  });

  it("a giver's address without a name: two emails, the giver greeted without a name; a partial name as given", async () => {
    const card = cardOf(await issue({ kind: "amount", amountCents: 12000, serialNumber: "A-5", sender: { email: "Marie@Example.invalid" }, ...recipientOnly }));
    expect((await request(stack.app).get(`${api}/${card.id}`).set(bearer(users.admin))).body).toMatchObject({
      giftCard: { sender: { firstName: null, lastName: null, email: "marie@example.invalid" } },
    });
    await issue({ kind: "amount", amountCents: 12000, serialNumber: "A-6", sender: { firstName: "Marie" }, ...recipientOnly }).expect(201);
    await worker().tick();
    const byKey = new Map(fake.sent.map((email) => [`${email.to} ${email.subject}`, email]));
    expect([...byKey.keys()].sort()).toEqual([
      "marie@example.invalid Votre carte cadeau pour Paul Martin est prête",
      "paul@example.invalid Marie vous offre une carte cadeau",
      "paul@example.invalid Une carte cadeau pour vous",
    ]);
    expect(byKey.get("marie@example.invalid Votre carte cadeau pour Paul Martin est prête")?.text).toContain("Bonjour, merci pour votre confiance !");
  });

  it("resend without a giver's address: sender is 409 GIFT_CARD_SENDER_EMAIL_MISSING (nothing queued, key not used up); both emails the receiver only", async () => {
    const card = cardOf(await issue({ kind: "amount", amountCents: 12000, serialNumber: "A-7", sender: { firstName: "Marie", lastName: "Dupont" }, ...recipientOnly }));
    const events = () => countRows(stack.db, `SELECT count(*)::int AS n FROM "OutboxEvent" WHERE "aggregateId" = '${card.id}'`);
    expect(await events()).toBe(1);
    const refused = await resend(card.id, "sender", "gift-anon-0001");
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "GIFT_CARD_SENDER_EMAIL_MISSING" });
    expect(await events()).toBe(1);
    // The key was not used up: the same key works for another request.
    expect((await resend(card.id, "both", "gift-anon-0001")).body).toMatchObject({ changed: true, giftCard: { emails: { sender: null } } });
    expect(await events()).toBe(2);
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "OutboxEvent" WHERE "aggregateId" = '${card.id}' AND payload ->> 'audience' = 'sender'`)).toBe(0);
  });

  it("no receiver's address (2026-12-21): one email, to the buyer, of its own type; resend recipient is 409; neither address is 400", async () => {
    const buyer = { firstName: "Marie", lastName: "Dupont", email: "marie@example.invalid" };
    const created = await issue({ kind: "amount", amountCents: 12000, serialNumber: "B-1", sender: buyer, recipient: { firstName: "Paul", lastName: "Martin", email: "" } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ giftCard: { recipient: { firstName: "Paul", lastName: "Martin", email: null }, emails: { sender: { status: "pending" }, recipient: null } } });
    const card = cardOf(created);
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "OutboxEvent" WHERE type = 'gift_card.sent_to_giver' AND "aggregateId" = '${card.id}'`)).toBe(1);

    // An older process requires the receiver's address: it leaves the event for this one.
    const older = createWorker({
      prisma: database.prisma,
      provider: fake.provider,
      logger: createCapturingLogger().logger,
      workerId: "worker-older",
      studioEmail: "studio@example.invalid",
      senderName: "Studio",
      recipientAllowlist: null,
      brand: TEST_BRAND,
      tuning: DEFAULT_TUNING,
      handledEventTypes: ["booking.created", "booking.rescheduled", "booking.cancelled", "gift_card_request.created", "gift_card_request.received", "gift_card.issued", "gift_card.sent", "gift_card.abonnement_sent"],
      now,
    });
    expect(await older.tick()).toEqual({ planned: 0, handled: 0 });
    await worker().tick();
    expect(fake.sent.map((email) => [email.to, email.subject])).toEqual([["marie@example.invalid", "Votre carte cadeau pour Paul Martin est prête"]]);

    const refused = await resend(card.id, "recipient");
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "GIFT_CARD_RECIPIENT_EMAIL_MISSING" });
    await resend(card.id, "both").expect(200);
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "OutboxEvent" WHERE "aggregateId" = '${card.id}' AND payload ->> 'audience' = 'sender'`)).toBe(2);

    const neither = await issue({ kind: "amount", amountCents: 12000, serialNumber: "B-2", sender: { firstName: "Marie" }, recipient: { firstName: "Paul", lastName: "Martin" } });
    expect(neither.status).toBe(400);
    expect(neither.body).toMatchObject({ code: "VALIDATION_FAILED", errors: [{ field: ["sender", "email"] }] });
    // The database keeps at least one address too.
    await expect(stack.db.query("admin", `UPDATE "GiftCard" SET "senderEmail" = NULL WHERE id = '${card.id}'`)).rejects.toThrow(/GiftCard_people/);
  });

  it("versions: an event of the earlier type (gift_card.issued) is still sent and counted; an older process skips gift_card.sent", async () => {
    const card = cardOf(await issue({ kind: "amount", amountCents: 12000, serialNumber: "A-8", ...people }));
    // An older process handles only the types it knew: it plans nothing of this release's events.
    const older = createWorker({
      prisma: database.prisma,
      provider: fake.provider,
      logger: createCapturingLogger().logger,
      workerId: "worker-older",
      studioEmail: "studio@example.invalid",
      senderName: "Studio",
      recipientAllowlist: null,
      brand: TEST_BRAND,
      tuning: DEFAULT_TUNING,
      handledEventTypes: ["booking.created", "booking.rescheduled", "booking.cancelled", "gift_card_request.created", "gift_card_request.received", "gift_card.issued"],
      now,
    });
    expect(await older.tick()).toEqual({ planned: 0, handled: 0 });
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "NotificationEvent"`)).toBe(0);

    // Events written by the earlier release (type gift_card.issued, complete giver).
    await stack.db.query("admin", `UPDATE "OutboxEvent" SET type = 'gift_card.issued' WHERE "aggregateId" = '${card.id}'`);
    await worker().tick();
    expect(fake.sent).toHaveLength(2);
    expect((await getCard(card.id)).emails).toMatchObject({ sender: { status: "sent" }, recipient: { status: "sent" } });
  });

  it("retention erases an anonymous card's receiver too; erased data stays apart from an anonymous giver", async () => {
    const card = cardOf(await issue({ kind: "amount", amountCents: 1000, serialNumber: "A-9", issuedOn: "2026-12-02", validUntil: "2027-06-02", ...recipientOnly }));
    await worker().tick();
    expect((await getCard(card.id)).serialNumber).toBe("A-9");
    expect(await purgeExpiredGiftCards(database.prisma, new Date("2028-06-03T11:00:00Z"), { timeZone: "Europe/Paris" })).toMatchObject({ giftCards: 1, outboxEvents: 1, notificationDeliveries: 1 });
    expect((await request(stack.app).get(`${api}/${card.id}`).set(bearer(users.admin))).body).toMatchObject({
      giftCard: { sender: null, recipient: null, personalDataErasedAt: "2028-06-03T11:00:00.000Z" },
    });
  });
});

describe("retention: names and emails erased 12 months after validUntil", () => {
  const parisNoon = (date: string) => new Date(`${date}T11:00:00Z`);

  it("keeps them through validUntil + 12 months, erases them the day after, with the outbox and delivery copies; idempotent", async () => {
    const card = cardOf(await issue({ kind: "amount", amountCents: 12000, serialNumber: "P-1", issuedOn: "2026-12-02", validUntil: "2027-06-02", ...people }));
    const other = cardOf(await issue({ kind: "amount", amountCents: 5000, serialNumber: "P-2", issuedOn: "2026-12-02", validUntil: "2027-12-02", ...people }));
    await worker().tick();
    // The key record keeps a hash of the request, never the names or emails.
    const fingerprints = await stack.db.query("admin", `SELECT "requestFingerprint" AS f FROM "GiftCardWriteRequest"`);
    for (const row of z.array(z.object({ f: z.string() })).parse(fingerprints.rows)) {
      expect(row.f).toMatch(/^[0-9a-f]{64}$/);
    }

    const timeZone = "Europe/Paris";
    expect(await purgeExpiredGiftCards(database.prisma, parisNoon("2028-06-02"), { timeZone })).toMatchObject({ giftCards: 0, outboxEvents: 0, notificationDeliveries: 0 });
    expect(await purgeExpiredGiftCards(database.prisma, parisNoon("2028-06-03"), { timeZone, dryRun: true })).toEqual({
      today: "2028-06-03",
      giftCards: 1,
      outboxEvents: 2,
      notificationDeliveries: 2,
    });
    expect((await getCard(card.id)).serialNumber).toBe("P-1");
    expect(await purgeExpiredGiftCards(database.prisma, parisNoon("2028-06-03"), { timeZone })).toMatchObject({ giftCards: 1, outboxEvents: 2, notificationDeliveries: 2 });

    const erased = await request(stack.app).get(`${api}/${card.id}`).set(bearer(users.admin)).expect(200);
    expect(erased.body).toMatchObject({
      giftCard: { serialNumber: "P-1", kind: "amount", amountCents: 12000, issuedOn: "2026-12-02", validUntil: "2027-06-02", sender: null, recipient: null, personalDataErasedAt: "2028-06-03T11:00:00.000Z" },
    });
    const payloads = await stack.db.query("admin", `SELECT payload::text AS p FROM "OutboxEvent" WHERE "aggregateId" = '${card.id}'`);
    for (const row of z.array(z.object({ p: z.string() })).parse(payloads.rows)) {
      expect(row.p).not.toMatch(/example\.invalid|Marie|Paul|Dupont|Martin/);
      expect(row.p).toContain('"serialNumber": "P-1"');
    }
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "NotificationDelivery" WHERE "bookingId" = '${card.id}' AND "recipientEmail" IS NOT NULL`)).toBe(0);
    // The other card (valid longer) keeps its people.
    expect((await request(stack.app).get(`${api}/${other.id}`).set(bearer(users.admin))).body).toMatchObject({ giftCard: { sender: { firstName: "Marie" }, personalDataErasedAt: null } });
    // Nothing more to do; an erased card cannot be emailed again.
    expect(await purgeExpiredGiftCards(database.prisma, parisNoon("2028-06-04"), { timeZone })).toMatchObject({ giftCards: 0, outboxEvents: 0, notificationDeliveries: 0 });
    expect((await resend(card.id, "both")).body).toMatchObject({ code: "GIFT_CARD_DATA_ERASED" });
  });

  it("end-of-month validity: 28 February + 12 months", async () => {
    await issue({ kind: "amount", amountCents: 1000, serialNumber: "P-3", issuedOn: "2026-08-31", ...people }).expect(201);
    const timeZone = "Europe/Paris";
    expect(await purgeExpiredGiftCards(database.prisma, parisNoon("2028-02-28"), { timeZone, dryRun: true })).toMatchObject({ giftCards: 0 });
    expect(await purgeExpiredGiftCards(database.prisma, parisNoon("2028-02-29"), { timeZone, dryRun: true })).toMatchObject({ giftCards: 1 });
  });
});
