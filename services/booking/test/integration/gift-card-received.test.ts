import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_TUNING } from "../../src/notifications/config.js";
import { createWorker } from "../../src/notifications/worker.js";
import { createDatabase, type Database } from "../../src/shared/database/database.js";
import { TEST_BRAND } from "../helpers/brand.js";
import { createFakeEmailProvider } from "../helpers/fake-email-provider.js";
import { createCapturingLogger } from "../helpers/logs.js";
import { bearer, countRows, createUsers, resetCalendar, startBookingStack, type BookingStack } from "./helpers/booking-app.js";

// The client's "Demande reçue" email after a gift card request (Figma
// 810:7293): its own outbox event in the request's transaction, one email to
// the verified address, sent by the notifications worker (fake provider, no
// network). The studio's email stays as it is.

let stack: BookingStack;
let users: Awaited<ReturnType<typeof createUsers>>;
let database: Database;
const now = () => new Date("2027-03-01T06:00:00Z");
let fake = createFakeEmailProvider({ now });

const worker = (allowlist: ReadonlySet<string> | null = null) =>
  createWorker({
    prisma: database.prisma,
    provider: fake.provider,
    logger: createCapturingLogger().logger,
    workerId: "worker-received",
    studioEmail: "studio@example.invalid",
    senderName: "Studio",
    recipientAllowlist: allowlist,
    brand: TEST_BRAND,
    tuning: DEFAULT_TUNING,
    now,
  });

const submit = (key: string) =>
  request(stack.app)
    .post("/api/gift-card-requests")
    .set(bearer(users.clientA))
    .set("Idempotency-Key", key)
    .send({ amountCents: 12000, preferredContactChannel: "email" });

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
  await resetCalendar(stack.db);
  fake = createFakeEmailProvider({ now });
});

describe("Demande reçue", () => {
  it("one email to the client's verified address and the studio's email, once per request (a repeat adds nothing)", async () => {
    expect((await submit("gift-received-0001")).status).toBe(201);
    expect((await submit("gift-received-0001")).status).toBe(200);
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "OutboxEvent" WHERE type = 'gift_card_request.received'`)).toBe(1);
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "OutboxEvent" WHERE type = 'gift_card_request.created'`)).toBe(1);

    await worker().tick();
    const byAddress = new Map(fake.sent.map((email) => [email.to, email]));
    expect(byAddress.get("anna@example.invalid")).toMatchObject({ subject: "Votre demande de carte cadeau est bien reçue" });
    expect(byAddress.get("anna@example.invalid")?.text).toContain("Merci ! ✨");
    expect(byAddress.get("anna@example.invalid")?.html).toContain("header.jpg");
    // The studio's email is unchanged.
    expect(byAddress.get("studio@example.invalid")?.html).not.toContain("header.jpg");
    expect(fake.sent).toHaveLength(2);

    await worker().tick();
    expect(fake.sent).toHaveLength(2);
  });

  it("on staging the allowlist applies: the client is skipped when not listed", async () => {
    expect((await submit("gift-received-0002")).status).toBe(201);
    await worker(new Set(["studio@example.invalid"])).tick();
    expect(fake.sent.map((email) => email.to)).toEqual(["studio@example.invalid"]);
    const skipped = await stack.db.query(
      "admin",
      `SELECT d.status::text AS status, d."resultCode" FROM "NotificationDelivery" d WHERE d."eventType" = 'gift_card_request.received'`,
    );
    expect(skipped.rows).toEqual([{ status: "skipped", resultCode: "recipient_not_allowed" }]);
  });
});
