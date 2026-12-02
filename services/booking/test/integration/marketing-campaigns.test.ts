import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createActionTokenService } from "../../src/modules/email/tokens/action-token.service.js";
import { createCampaignSender, DEFAULT_CAMPAIGN_TUNING, type CampaignSendingConfig } from "../../src/modules/marketing/campaigns/campaign-sender.js";
import { localDateTimeToInstant } from "../../src/modules/schedule/zoned-time.js";
import { createDatabase, type Database } from "../../src/shared/database/database.js";
import { createFakeEmailProvider } from "../helpers/fake-email-provider.js";
import { createCapturingLogger } from "../helpers/logs.js";
import { bearer, countRows, createUsers, insertService, resetCalendar, startBookingStack, type BookingStack } from "./helpers/booking-app.js";

// Seasonal offers emails (owner's decisions 2026-12-01) against real
// PostgreSQL: the admin API over HTTP, the queue driven pass by pass with a
// fake provider (no network, no real email). Clock: Monday 2027-03-01 07:00 Paris.

const SECRET = "campaign-test-secret-0123456789abcdef0123";
const ENV = {
  ENABLE_MARKETING_SUBSCRIPTION: "true",
  BREVO_API_KEY: "test-key",
  EMAIL_FROM_NAME: "Studio Test",
  EMAIL_FROM_EMAIL: "studio@example.invalid",
  ACTION_TOKEN_SECRET: SECRET,
  FRONTEND_URL: "https://front.example.invalid",
  STUDIO_PHONE: "06 12 34 56 78",
  STUDIO_EMAIL: "contact@example.invalid",
  STUDIO_ADDRESS: "1 rue de l'Exemple, 75001 Paris",
  STUDIO_HOURS: "Mar – Dim, 10h – 19h",
  PUBLIC_API_URL: "https://api.example.invalid",
};

let stack: BookingStack;
let users: Awaited<ReturnType<typeof createUsers>>;
let database: Database;
let clock = Date.parse("2027-03-01T06:00:00Z");
const now = () => new Date(clock);
const setNow = (iso: string) => {
  clock = Date.parse(iso);
  stack.setNow(iso);
};
const paris = (date: string, hhmm: string): string => {
  const [h = "0", m = "0"] = hhmm.split(":");
  return localDateTimeToInstant(date, Number(h) * 60 + Number(m), "Europe/Paris").toISOString();
};

const testProvider = createFakeEmailProvider({ now });
let fake = createFakeEmailProvider({ now });

const senderConfig = (dailyLimit: number): CampaignSendingConfig => ({
  dailyLimit,
  brand: {
    frontendUrl: ENV.FRONTEND_URL,
    assetsUrl: `${ENV.FRONTEND_URL}/email`,
    studio: { phone: ENV.STUDIO_PHONE, email: ENV.STUDIO_EMAIL, address: ENV.STUDIO_ADDRESS, hours: ENV.STUDIO_HOURS },
  },
  publicApiUrl: ENV.PUBLIC_API_URL,
  recipientAllowlist: null,
  timeZone: "Europe/Paris",
});
const sender = (dailyLimit = 150, workerId = "worker-a") =>
  createCampaignSender({
    prisma: database.prisma,
    provider: fake.provider,
    tokens: createActionTokenService(SECRET),
    logger: createCapturingLogger().logger,
    workerId,
    config: senderConfig(dailyLimit),
    now,
  });

const asAdmin = () => bearer(users.admin);
const api = "/api/admin/marketing-campaigns";

const subscribe = async (count: number, prefix = "sub") => {
  for (let i = 0; i < count; i += 1) {
    await stack.db.query(
      "admin",
      `INSERT INTO "MarketingSubscription" (id, email, subscribed, "consentGivenAt", "consentSource", "consentTextVersion", "updatedAt")
       VALUES (gen_random_uuid(), '${prefix}-${String(i)}@example.invalid', true, now(), 'subscription_form', 'v1', now())`,
    );
  }
};

let saleKey = 0;
const createSale = async (serviceId: string, startsOn: string, endsOn: string, salePriceCents = 6900): Promise<string> => {
  const response = await request(stack.app)
    .post("/api/admin/service-sales")
    .set(asAdmin())
    .set("Idempotency-Key", `campaign-sale-${String((saleKey += 1)).padStart(6, "0")}`)
    .send({ startsOn, endsOn, items: [{ serviceId, salePriceCents }] });
  expect(response.status).toBe(201);
  const body: unknown = response.body;
  return z.object({ sales: z.array(z.object({ id: z.string() })) }).parse(body).sales[0]?.id ?? "";
};

const campaignSchema = z.object({
  campaign: z.object({
    id: z.string(),
    status: z.string(),
    recipientsTotal: z.number(),
    stats: z.object({ queued: z.number(), sent: z.number(), failed: z.number(), skipped: z.number() }),
    offers: z.array(z.object({ saleId: z.string() })),
  }),
});
const campaignOf = (response: request.Response) => {
  const body: unknown = response.body;
  return campaignSchema.parse(body).campaign;
};
const createCampaign = async (saleIds: string[], subject = "Les offres de mars") =>
  campaignOf(
    await request(stack.app)
      .post(api)
      .set(asAdmin())
      .send({ subject, intro: "Profitez de nos offres de saison.\n\nÀ très bientôt au studio.", saleIds })
      .expect(201),
  );
const getCampaign = async (id: string) => campaignOf(await request(stack.app).get(`${api}/${id}`).set(asAdmin()).expect(200));
const launch = (id: string) => request(stack.app).post(`${api}/${id}/launch`).set(asAdmin()).send();

let tuina: string;
let shiatsu: string;

beforeAll(async () => {
  stack = await startBookingStack(1, {
    notifications: { wake: () => undefined },
    env: ENV,
    overrides: { campaignProvider: testProvider.provider },
  });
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
  await stack.db.query("admin", `DELETE FROM "MarketingSubscription"`);
  setNow("2027-03-01T06:00:00Z");
  fake = createFakeEmailProvider({ now });
  tuina = await insertService(stack.db, { name: "Tuina", durationMinutes: 60, priceCents: 8500 });
  shiatsu = await insertService(stack.db, { name: "Shiatsu", durationMinutes: 90, priceCents: 9000 });
});

describe("drafts, preview and the test email", () => {
  it("creates and changes a draft; checks the sales; previews the email with prices, period, booking button and unsubscribe link", async () => {
    const sale = await createSale(tuina, "2027-03-03", "2027-03-15");
    const other = await createSale(shiatsu, "2027-03-10", "2027-03-12", 7500);
    const draft = await createCampaign([sale]);
    expect(draft).toMatchObject({ status: "draft", recipientsTotal: 0, offers: [{ saleId: sale }] });

    const unknown = await request(stack.app).post(api).set(asAdmin()).send({ subject: "x", intro: "y", saleIds: ["00000000-0000-4000-8000-00000000dead"] });
    expect(unknown.body).toMatchObject({ code: "VALIDATION_FAILED", errors: [{ field: ["saleIds", 0], message: "no such sale" }] });
    const twoLines = await request(stack.app).post(api).set(asAdmin()).send({ subject: "a\nb", intro: "y", saleIds: [sale] });
    expect(twoLines.status).toBe(400);

    const changed = await request(stack.app).patch(`${api}/${draft.id}`).set(asAdmin()).send({ saleIds: [sale, other], offerTitle: "Massages de saison" });
    expect(campaignOf(changed).offers.map((offer) => offer.saleId)).toEqual([sale, other]);
    expect(changed.body).toMatchObject({ campaign: { offerTitle: "Massages de saison" } });
    expect((await request(stack.app).patch(`${api}/${draft.id}`).set(asAdmin()).send({ offerTitle: "x".repeat(81) })).status).toBe(400);

    const preview = await request(stack.app).get(`${api}/${draft.id}/preview`).set(asAdmin()).expect(200);
    const body = z.object({ subject: z.string(), html: z.string(), text: z.string(), headers: z.record(z.string(), z.string()) }).parse(preview.body);
    expect(body.subject).toBe("Les offres de mars");
    expect(body.html).toContain("Offre de saison");
    expect(body.text).toContain("Massages de saison");
    expect(body.html).toContain("1 h : 69 € au lieu de 85 €");
    // Two massages: the list by massage; the span of both periods.
    expect(body.text).toContain("Tuina\n  1 h : 69 € au lieu de 85 €\nShiatsu\n  1 h 30 : 75 € au lieu de 90 €");
    expect(body.text).toContain("OFFRE DE SAISON • DU 3 AU 15 MARS 2027 • OFFRE DE SAISON");
    expect(body.text).toContain("Bonjour, une offre rien que pour vous.");
    expect(body.text).toContain("Profiter de l’offre : https://front.example.invalid/reserver#sec-promotions");
    expect(body.text).toContain("Se désinscrire : https://front.example.invalid/unsubscribe?token=");
    expect(body.text).toContain("1 rue de l'Exemple, 75001 Paris · Mar – Dim, 10h – 19h");
    expect(body.headers).toMatchObject({ "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    expect(body.headers["List-Unsubscribe"]).toMatch(/^<https:\/\/api\.example\.invalid\/api\/marketing\/subscriptions\/unsubscribe\/one-click\?token=.+>$/);
  });

  it("sends a test email to the admin's own address only, outside the queue", async () => {
    const draft = await createCampaign([await createSale(tuina, "2027-03-03", "2027-03-15")]);
    const before = testProvider.sent.length;
    const response = await request(stack.app).post(`${api}/${draft.id}/test`).set(asAdmin()).send();
    expect(response.body).toEqual({ sentTo: "admin@example.invalid" });
    const sent = testProvider.sent.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "admin@example.invalid", subject: "[Test] Les offres de mars", headers: { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } });
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "MarketingCampaignDelivery"`)).toBe(0);
    expect((await getCampaign(draft.id)).status).toBe("draft");
  });
});

describe("launch", () => {
  it("queues one delivery per confirmed subscriber, once: a double click or a repeat queues nothing more", async () => {
    await subscribe(5);
    await stack.db.query(
      "admin",
      `INSERT INTO "MarketingSubscription" (id, email, subscribed, "unsubscribedAt", "consentGivenAt", "consentSource", "consentTextVersion", "updatedAt")
       VALUES (gen_random_uuid(), 'gone@example.invalid', false, now(), now(), 'subscription_form', 'v1', now())`,
    );
    const draft = await createCampaign([await createSale(tuina, "2027-03-01", "2027-03-15")]);
    const [a, b] = await Promise.all([launch(draft.id), launch(draft.id)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((a.status === 409 ? a : b).body).toMatchObject({ code: "CAMPAIGN_NOT_DRAFT", campaignStatus: "sending" });
    expect((await launch(draft.id)).status).toBe(409);
    expect(await getCampaign(draft.id)).toMatchObject({ status: "sending", recipientsTotal: 5, stats: { queued: 5 } });
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "MarketingCampaignDelivery"`)).toBe(5);
    // A draft can no longer be changed.
    expect((await request(stack.app).patch(`${api}/${draft.id}`).set(asAdmin()).send({ subject: "x" })).body).toMatchObject({ code: "CAMPAIGN_NOT_DRAFT" });
  });

  it("refuses a campaign without running or upcoming offers", async () => {
    const sale = await createSale(tuina, "2027-03-03", "2027-03-05");
    const draft = await createCampaign([sale]);
    await request(stack.app).delete(`/api/admin/service-sales/${sale}`).set(asAdmin()).expect(200);
    expect((await launch(draft.id)).body).toMatchObject({ code: "CAMPAIGN_NO_OFFERS" });
  });
});

describe("the queue", () => {
  it("sends at most the daily limit per Paris day; the rest goes the next day", async () => {
    await subscribe(5);
    const draft = await createCampaign([await createSale(tuina, "2027-03-01", "2027-03-31")]);
    await launch(draft.id).expect(200);
    const worker = sender(2);

    expect(await worker.tick()).toEqual({ handled: 2 });
    expect(await worker.tick()).toEqual({ handled: 0 });
    expect(fake.sent).toHaveLength(2);
    // The limit is used up: next work at the next Paris midnight.
    expect((await worker.nextWorkAt())?.toISOString()).toBe(paris("2027-03-02", "00:00"));

    setNow(paris("2027-03-01", "23:59"));
    expect(await worker.tick()).toEqual({ handled: 0 });
    setNow(paris("2027-03-02", "00:00"));
    expect(await worker.tick()).toEqual({ handled: 2 });
    setNow(paris("2027-03-03", "08:00"));
    expect(await worker.tick()).toEqual({ handled: 1 });
    expect(await getCampaign(draft.id)).toMatchObject({ status: "sent", stats: { sent: 5, queued: 0 } });
    expect(await worker.nextWorkAt()).toBeNull();
    // One email per address.
    expect(new Set(fake.sent.map((email) => email.to)).size).toBe(5);
  });

  it("the email: subject, offers, personal unsubscribe link and List-Unsubscribe headers (RFC 8058)", async () => {
    await subscribe(1);
    const draft = await createCampaign([await createSale(tuina, "2027-03-01", "2027-03-15")]);
    await launch(draft.id).expect(200);
    await sender().tick();
    const [email] = fake.sent;
    expect(email).toMatchObject({ to: "sub-0@example.invalid", subject: "Les offres de mars", tags: ["marketing.campaign"] });
    const header = email?.headers?.["List-Unsubscribe"] ?? "";
    const token = /token=([^>]+)>$/.exec(header)?.[1] ?? "";
    expect(email?.text).toContain(`Se désinscrire : https://front.example.invalid/unsubscribe?token=${token}`);
    expect(email?.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");

    // The one-click URL unsubscribes without any page (form body as mail clients send it).
    const oneClick = await request(stack.app)
      .post(`/api/marketing/subscriptions/unsubscribe/one-click?token=${token}`)
      .type("form")
      .send("List-Unsubscribe=One-Click");
    expect(oneClick.status).toBe(200);
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "MarketingSubscription" WHERE subscribed`)).toBe(0);
    expect((await request(stack.app).post("/api/marketing/subscriptions/unsubscribe/one-click?token=nope").send()).status).toBe(400);
  });

  it("greets by the first name of a profile with this verified address and a name", async () => {
    await stack.db.query(
      "admin",
      `INSERT INTO "MarketingSubscription" (id, email, subscribed, "consentGivenAt", "consentSource", "consentTextVersion", "updatedAt")
       VALUES (gen_random_uuid(), 'anna@example.invalid', true, now(), 'subscription_form', 'v1', now())`,
    );
    await subscribe(1);
    const draft = await createCampaign([await createSale(tuina, "2027-03-01", "2027-03-15")]);
    await launch(draft.id).expect(200);
    await sender().tick();
    const byAddress = new Map(fake.sent.map((email) => [email.to, email.text]));
    expect(byAddress.get("anna@example.invalid")).toContain("Bonjour Anna, une offre rien que pour vous.");
    expect(byAddress.get("sub-0@example.invalid")).toContain("Bonjour, une offre rien que pour vous.");
  });

  it("skips those who unsubscribed after the launch", async () => {
    await subscribe(3);
    const draft = await createCampaign([await createSale(tuina, "2027-03-01", "2027-03-15")]);
    await launch(draft.id).expect(200);
    await stack.db.query("admin", `UPDATE "MarketingSubscription" SET subscribed = false, "unsubscribedAt" = now() WHERE email = 'sub-1@example.invalid'`);
    await sender().tick();
    expect(fake.sent.map((email) => email.to).sort()).toEqual(["sub-0@example.invalid", "sub-2@example.invalid"]);
    expect(await getCampaign(draft.id)).toMatchObject({ status: "sent", stats: { sent: 2, skipped: 1 } });
    const skipped = await stack.db.query("admin", `SELECT "resultCode" FROM "MarketingCampaignDelivery" WHERE status = 'skipped'`);
    expect(skipped.rows).toEqual([{ resultCode: "unsubscribed" }]);
  });

  it("two processes at once never send an address twice nor go over the limit", async () => {
    await subscribe(8);
    const draft = await createCampaign([await createSale(tuina, "2027-03-01", "2027-03-15")]);
    await launch(draft.id).expect(200);
    const release = fake.hold();
    const passes = Promise.all([sender(6, "worker-a").tick(), sender(6, "worker-b").tick()]);
    setTimeout(release, 200);
    await passes;
    expect(fake.sent).toHaveLength(6);
    expect(new Set(fake.sent.map((email) => email.to)).size).toBe(6);
    expect(await countRows(stack.db, `SELECT count(*)::int AS n FROM "MarketingCampaignDelivery" WHERE status = 'sent'`)).toBe(6);
  });

  it("a sale ended between two days of sending leaves the email; with no sale left the campaign stops", async () => {
    await subscribe(4);
    const first = await createSale(tuina, "2027-03-01", "2027-03-31");
    const second = await createSale(shiatsu, "2027-03-01", "2027-03-31", 7500);
    const draft = await createCampaign([first, second]);
    await launch(draft.id).expect(200);
    const worker = sender(1);
    await worker.tick();
    expect(fake.sent[0]?.text).toContain("Shiatsu");

    // Day 2: the Shiatsu sale is cancelled (ended early).
    setNow(paris("2027-03-02", "08:00"));
    await request(stack.app).post(`/api/admin/service-sales/${second}/end`).set(asAdmin()).send().expect(200);
    await worker.tick();
    // Only the Tuina sale is left: one massage, its price row.
    expect(fake.sent[1]?.text).toContain("1 h : 69 € au lieu de 85 €");
    expect(fake.sent[1]?.text).not.toContain("Shiatsu");

    // Day 3: the Tuina sale is cancelled too: nothing left to offer.
    setNow(paris("2027-03-03", "08:00"));
    await request(stack.app).post(`/api/admin/service-sales/${first}/end`).set(asAdmin()).send().expect(200);
    expect(await worker.tick()).toEqual({ handled: 0 });
    expect(fake.sent).toHaveLength(2);
    expect(await getCampaign(draft.id)).toMatchObject({ status: "stopped_no_offers", stats: { sent: 2, skipped: 2, queued: 0 } });
    expect(await worker.nextWorkAt()).toBeNull();
  });

  it("cancelling skips the rest of the queue", async () => {
    await subscribe(4);
    const draft = await createCampaign([await createSale(tuina, "2027-03-01", "2027-03-15")]);
    await launch(draft.id).expect(200);
    await sender(1).tick();
    const cancelled = await request(stack.app).post(`${api}/${draft.id}/cancel`).set(asAdmin()).send();
    expect(campaignOf(cancelled)).toMatchObject({ status: "cancelled", stats: { sent: 1, skipped: 3, queued: 0 } });
    setNow(paris("2027-03-02", "08:00"));
    expect(await sender(10).tick()).toEqual({ handled: 0 });
    expect(fake.sent).toHaveLength(1);
    expect((await request(stack.app).post(`${api}/${draft.id}/cancel`).set(asAdmin()).send()).body).toMatchObject({ code: "CAMPAIGN_ALREADY_FINISHED" });
  });

  it("a provider limit (429) or outage is retried later within the daily limit; a rejected address fails", async () => {
    await subscribe(2);
    const draft = await createCampaign([await createSale(tuina, "2027-03-01", "2027-03-15")]);
    await launch(draft.id).expect(200);
    fake.setBehavior((email) =>
      email.to === "sub-0@example.invalid" ? { kind: "retryable", code: "rate_limited", retryAfterMs: 60 * 60_000 } : { kind: "rejected", code: "provider_rejected" },
    );
    const worker = sender(2);
    await worker.tick();
    expect(fake.sent).toHaveLength(0);
    expect(await getCampaign(draft.id)).toMatchObject({ status: "sending", stats: { queued: 1, failed: 1 } });
    // Not before the provider's Retry-After (1 h) nor the schedule (5 min).
    expect((await worker.nextWorkAt())?.toISOString()).toBe(new Date(clock + 60 * 60_000).toISOString());
    fake.setBehavior(() => "accept");
    setNow(new Date(clock + 60 * 60_000).toISOString());
    await worker.tick();
    expect(await getCampaign(draft.id)).toMatchObject({ status: "sent", stats: { sent: 1, failed: 1 } });
    expect(DEFAULT_CAMPAIGN_TUNING.maxAttempts).toBeGreaterThan(1);
  });
});
