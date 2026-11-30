import type { Express } from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createApplication } from "../../src/bootstrap.js";
import { loadConfig } from "../../src/config/config.js";
import { createFirebaseIdentityProvider } from "../../src/integrations/firebase/firebase-identity-provider.js";
import type { MarketingMailer } from "../../src/modules/email/service/email.service.js";
import { MARKETING_CONSENT_TEXT_VERSION } from "../../src/modules/marketing/consent.js";
import { localDateTimeToInstant } from "../../src/modules/schedule/zoned-time.js";
import { createDatabase, type Database } from "../../src/shared/database/database.js";
import { killRunningChildren, startTsProcess } from "../helpers/child-process.js";
import { createCapturingLogger, type CapturedLogs, type LogEntry } from "../helpers/logs.js";
import {
  EMULATOR_PROJECT_ID,
  clearEmulatorAccounts,
  client,
  createEmulatorAdmin,
  emulatorHost,
  nextSecond,
  withClaims,
} from "./helpers/firebase-emulator.js";
import { insertService } from "./helpers/booking-app.js";
import { runMigrations } from "./helpers/migrations.js";
import {
  CURRENT_INIT_DIR,
  assertDockerAvailable,
  outcome,
  startPostgres,
  type PostgresContainer,
} from "./helpers/postgres-container.js";

// Real stack except Google itself: PostgreSQL (migrations applied by the real
// runner, queries as the runtime role booking_app), Firebase Admin SDK in
// emulator mode, Firebase Auth Emulator acting as the client SDK.
// Verified here: anonymous sessions, linking, credential conflicts, disabled
// users, revoked sessions, expiry, foreign projects, concurrency, role assignment,
// and POST /api/bookings with emulator tokens (ready, incomplete, expired, revoked).
// NOT verified here (needs a real Firebase project): Google's token signatures,
// real Google sign-in, real email delivery by Firebase.

const PASSWORD = "integration-Password-1";
const TOKEN_FRAGMENT_LENGTH = 40;

let db: PostgresContainer;
let database: Database;
let app: Express;
let appConfig: Parameters<typeof createApplication>[0]["config"];
let logs: CapturedLogs;
const admin = createEmulatorAdmin();
const mails: { email: string; url: string }[] = [];
const welcomes: { email: string; url: string }[] = [];
const mailer: MarketingMailer = {
  sendConfirmationRequest: (email, url) => {
    mails.push({ email, url });
    return Promise.resolve({ kind: "accepted" });
  },
  sendSubscriptionConfirmed: (email, url) => {
    welcomes.push({ email, url });
    return Promise.resolve({ kind: "accepted" });
  },
};

const profileResponseSchema = z.object({ profile: z.object({ id: z.uuid() }) });

/** Our profile id from a /api/me response. */
const idOf = (response: request.Response): string => {
  const body: unknown = response.body;
  return profileResponseSchema.parse(body).profile.id;
};

const hasReason = (entries: LogEntry[], reason: string): boolean =>
  entries.some((entry) => entry.reason === reason);

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

const sync = (token: string) => request(app).post("/api/me/sync").set(bearer(token));

const profileCount = async (): Promise<number> => {
  const result = await db.query("admin", `SELECT count(*)::int AS n FROM "UserProfile"`);
  const row: unknown = result.rows[0];
  return typeof row === "object" && row !== null && "n" in row && typeof row.n === "number" ? row.n : -1;
};

beforeAll(async () => {
  assertDockerAvailable();
  emulatorHost();
  db = await startPostgres(CURRENT_INIT_DIR);
  await runMigrations(db);

  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: db.url("app"),
    DATABASE_SSL_MODE: "disable",
    FIREBASE_PROJECT_ID: EMULATOR_PROJECT_ID,
    FIREBASE_AUTH_EMULATOR_HOST: emulatorHost(),
    REQUIRE_FIREBASE_AUTH: "true",
    ENABLE_MARKETING_SUBSCRIPTION: "true",
    BREVO_API_KEY: "unused-in-tests",
    EMAIL_FROM_NAME: "Test",
    EMAIL_FROM_EMAIL: "sender@example.invalid",
    ACTION_TOKEN_SECRET: "integration-action-secret-0123456789abcdef",
    FRONTEND_URL: "https://front.example.invalid",
  });
  if (!config.ok) {
    throw new Error(config.errors.join("; "));
  }
  appConfig = config.config;
  logs = createCapturingLogger();
  database = createDatabase(
    { url: db.url("app"), sslMode: "disable", poolMax: 10, connectTimeoutMs: 5_000, queryTimeoutMs: 10_000 },
    logs.logger,
  );
  // The real Firebase adapter (no override); only the email provider is replaced.
  app = createApplication({
    config: config.config,
    logger: logs.logger,
    database,
    isShuttingDown: () => false,
    overrides: { marketingMailer: mailer },
  });
});

afterEach(async () => {
  await killRunningChildren();
});

afterAll(async () => {
  await clearEmulatorAccounts();
  await admin.close();
  await database.close();
  db.stop();
});

describe("guest → registered client (Auth Emulator + PostgreSQL)", () => {
  it("keeps one profile from anonymous session through linking, verification and completion", async () => {
    const guest = await client.signInAnonymously();
    const asGuest = await sync(guest.idToken);
    expect(asGuest.status).toBe(200);
    expect(asGuest.body).toMatchObject({
      profile: { authState: "anonymous", email: null, role: "client" },
      bookingReadiness: { ready: false, blockers: ["anonymous_session", "email_not_verified", "name_missing", "phone_missing"] },
    });
    const profileId = idOf(asGuest);

    // linkWithCredential: Firebase keeps the UID, so our profile is kept too.
    // Adding a password counts as an account change: Firebase revokes earlier
    // sessions, and the token returned by the link keeps the anonymous
    // sign-in's auth_time (observed in the Auth Emulator), so it is rejected.
    // The frontend therefore signs in again with the new credentials.
    await nextSecond();
    const linked = await client.linkEmailPassword(guest.idToken, "linked@example.invalid", PASSWORD);
    if ("error" in linked) {
      throw new Error(linked.error);
    }
    expect(linked.localId).toBe(guest.localId);
    expect((await sync(linked.idToken)).body).toMatchObject({ code: "SESSION_REVOKED" });

    const signedIn = await client.signIn("linked@example.invalid", PASSWORD);
    expect(signedIn.localId).toBe(guest.localId);
    const asRegistered = await sync(signedIn.idToken);
    expect(asRegistered.body).toMatchObject({
      profile: { id: profileId, authState: "registered", email: "linked@example.invalid", emailVerified: false },
      bookingReadiness: { blockers: ["email_not_verified", "name_missing", "phone_missing"] },
    });

    // The user verifies the email (Firebase's link); the old token still says
    // unverified and must not count, a fresh token does.
    await admin.auth.updateUser(guest.localId, { emailVerified: true });
    const stale = await sync(signedIn.idToken);
    expect(stale.body).toMatchObject({ profile: { emailVerified: false } });
    await nextSecond();
    const fresh = await client.signIn("linked@example.invalid", PASSWORD);
    const verified = await sync(fresh.idToken);
    expect(verified.body).toMatchObject({ profile: { id: profileId, emailVerified: true } });

    const completed = await request(app)
      .patch("/api/me")
      .set(bearer(fresh.idToken))
      .send({ name: "Léa Martin", phone: "+33 6 12 34 56 78" });
    expect(completed.body).toMatchObject({
      profile: { id: profileId, name: "Léa Martin", phone: "+33612345678" },
      bookingReadiness: { ready: true, blockers: [] },
    });

    // An older token arriving late does not roll verification back.
    expect((await sync(signedIn.idToken)).body).toMatchObject({ profile: { emailVerified: true } });
  });

  it("links a guest to Google without losing the profile", async () => {
    const guest = await client.signInAnonymously();
    const before = await sync(guest.idToken);

    const google = await client.signInWithGoogle(
      { sub: "google-guest-1", email: "guest.google@example.invalid", email_verified: true },
      guest.idToken,
    );
    if ("error" in google) {
      throw new Error(google.error);
    }
    expect(google.localId).toBe(guest.localId);

    const after = await sync(google.idToken);
    expect(after.body).toMatchObject({
      profile: {
        id: idOf(before),
        authState: "registered",
        signInProvider: "google.com",
        email: "guest.google@example.invalid",
        emailVerified: true,
      },
    });
  });

  it("refuses to link credentials that belong to another account and merges nothing", async () => {
    const owner = await client.signUp("taken@example.invalid", PASSWORD);
    const ownerProfile = await sync(owner.idToken);
    const guest = await client.signInAnonymously();
    const guestProfile = await sync(guest.idToken);
    const countBefore = await profileCount();

    const conflict = await client.linkEmailPassword(guest.idToken, "taken@example.invalid", "other-Password-2");
    expect(conflict).toEqual({ error: "EMAIL_EXISTS" });

    // The frontend then signs in to the existing account instead: two separate
    // profiles remain; nothing is merged by email.
    const again = await sync(guest.idToken);
    expect(again.body).toMatchObject({ profile: { id: idOf(guestProfile), authState: "anonymous", email: null } });
    const ownerAgain = await sync((await client.signIn("taken@example.invalid", PASSWORD)).idToken);
    expect(ownerAgain.body).toMatchObject({ profile: { id: idOf(ownerProfile) } });
    expect(await profileCount()).toBe(countBefore);
  });
});

describe("sign-up with the marketing checkbox (emulator + PostgreSQL)", () => {
  const optIn = { marketingOptIn: true, marketingConsentTextVersion: MARKETING_CONSENT_TEXT_VERSION };

  it("email + password: one confirmation email, status false until confirmed; Google (verified by the real token): active at once, one welcome email", async () => {
    const password = await client.signUp("checkbox@example.invalid", PASSWORD);
    const google = await client.signInWithGoogle({ sub: "google-checkbox", email: "checkbox.google@example.invalid", email_verified: true });
    if ("error" in google) {
      throw new Error(google.error);
    }

    const passwordSyncs = await Promise.all(
      Array.from({ length: 8 }, () => request(app).post("/api/me/sync").set(bearer(password.idToken)).send(optIn)),
    );
    const googleSync = await request(app).post("/api/me/sync").set(bearer(google.idToken)).send(optIn);
    await request(app).post("/api/me/sync").set(bearer(google.idToken)).send(optIn);

    expect(passwordSyncs.every((response) => response.status === 200)).toBe(true);
    expect(mails.filter((mail) => mail.email === "checkbox@example.invalid")).toHaveLength(1);
    expect(mails.filter((mail) => mail.email === "checkbox.google@example.invalid")).toHaveLength(0);
    expect(welcomes.filter((mail) => mail.email === "checkbox.google@example.invalid")).toHaveLength(1);
    expect(passwordSyncs[0]?.body).toMatchObject({ profile: { emailVerified: false }, marketing: null });
    expect(googleSync.body).toMatchObject({
      marketing: { subscribed: true, pendingConfirmation: false, consentSource: "signup_checkbox" },
      marketingOptIn: { outcome: "subscribed", welcomeEmail: "sent" },
    });

    // Firebase email verification does not subscribe on its own.
    await admin.auth.updateUser(password.localId, { emailVerified: true });
    await nextSecond();
    const verified = await client.signIn("checkbox@example.invalid", PASSWORD);
    expect((await sync(verified.idToken)).body).toMatchObject({ marketing: { subscribed: false, pendingConfirmation: true } });

    // Verified now (real token): the explicit request activates at once and supersedes the pending link.
    const direct = await request(app)
      .post("/api/me/marketing/subscription")
      .set(bearer(verified.idToken))
      .send({ consentTextVersion: MARKETING_CONSENT_TEXT_VERSION });
    expect(direct.status).toBe(200);
    expect(direct.body).toMatchObject({ outcome: "subscribed", marketing: { subscribed: true, pendingConfirmation: false } });

    // An unverified real token never activates directly.
    const other = await client.signUp("checkbox.unverified@example.invalid", PASSWORD);
    await sync(other.idToken);
    const unverified = await request(app)
      .post("/api/me/marketing/subscription")
      .set(bearer(other.idToken))
      .send({ consentTextVersion: MARKETING_CONSENT_TEXT_VERSION });
    expect(unverified.status).toBe(202);
    expect(unverified.body).toEqual({ outcome: "confirmation_sent" });
  });
});

describe("POST /api/bookings with emulator tokens (the real Firebase adapter)", () => {
  // Controlled data, as in booking-lifecycle.test.ts: the booking app runs on
  // a fixed clock (Monday 2027-03-01 07:00 Paris) with its own service and a
  // Tuesday 09:00–21:00 schedule, so the slot never depends on today's date or
  // on the default schedule. Token checks are still the Admin SDK's against
  // the emulator, on real time (the injected clock is the booking calendar's).
  // Tuesday is the only working day, so the start is at 12:00: the lead rule
  // needs at least 2 working hours before it, counted from 09:00 (3 h here).
  const CLOCK = new Date("2027-03-01T06:00:00Z");
  const STARTS_AT = localDateTimeToInstant("2027-03-02", 12 * 60, "Europe/Paris").toISOString();
  let bookingApp: Express;
  let serviceId: string;

  beforeAll(async () => {
    await db.query("admin", `TRUNCATE "WeeklyScheduleInterval", "ScheduleExceptionInterval", "ScheduleException", "ScheduleClosure"`);
    await db.query(
      "admin",
      `INSERT INTO "WeeklyScheduleInterval" (id, weekday, "startMinute", "endMinute") VALUES (gen_random_uuid(), 2, 540, 1260)`,
    );
    serviceId = await insertService(db, { name: "Emulator booking 60", durationMinutes: 60, priceCents: 6500 });
    bookingApp = createApplication({
      config: appConfig,
      logger: logs.logger,
      database,
      isShuttingDown: () => false,
      overrides: { marketingMailer: mailer, now: () => CLOCK },
    });
  });

  const countOf = async (sql: string): Promise<number> => {
    const result = await db.query("admin", sql);
    const row: unknown = result.rows[0];
    return z.object({ n: z.number() }).parse(row).n;
  };
  const counts = async () => ({
    bookings: await countOf(`SELECT count(*)::int AS n FROM "Booking"`),
    events: await countOf(`SELECT count(*)::int AS n FROM "OutboxEvent"`),
  });

  let keyCounter = 0;
  const book = (token: string) =>
    request(bookingApp)
      .post("/api/bookings")
      .set(bearer(token))
      .set("Idempotency-Key", `emulator-booking-${String((keyCounter += 1))}`)
      .send({ serviceId, startsAt: STARTS_AT });

  /** Signed up, email verified by the Admin SDK, signed in again for a token that says so. */
  const verifiedUser = async (email: string) => {
    const user = await client.signUp(email, PASSWORD);
    await admin.auth.updateUser(user.localId, { emailVerified: true });
    await nextSecond();
    const fresh = await client.signIn(email, PASSWORD);
    expect((await sync(fresh.idToken)).status).toBe(200);
    return fresh;
  };

  it("a booking-ready client: 201, one booking row of that profile, one booking.created event", async () => {
    const user = await verifiedUser("booker@example.invalid");
    const completed = await request(app)
      .patch("/api/me")
      .set(bearer(user.idToken))
      .send({ name: "Inès Booker", phone: "+33 6 55 44 33 22" });
    expect(completed.status).toBe(200);
    const before = await counts();

    const created = await book(user.idToken);

    expect(created.status).toBe(201);
    const body: unknown = created.body;
    const bookingId = z.object({ booking: z.object({ id: z.uuid() }) }).parse(body).booking.id;
    const rows = await db.query(
      "admin",
      `SELECT p."firebaseUid" FROM "Booking" b JOIN "UserProfile" p ON p.id = b."clientProfileId" WHERE b.id = '${bookingId}'`,
    );
    expect(rows.rows).toEqual([{ firebaseUid: user.localId }]);
    const events = await db.query("admin", `SELECT type FROM "OutboxEvent" WHERE "aggregateId" = '${bookingId}'`);
    expect(events.rows).toEqual([{ type: "booking.created" }]);
    expect(await counts()).toEqual({ bookings: before.bookings + 1, events: before.events + 1 });
  });

  it("a valid token but an incomplete profile: 403 BOOKING_NOT_READY with the blockers; no booking, no event", async () => {
    const user = await verifiedUser("incomplete.booker@example.invalid");
    const before = await counts();

    const refused = await book(user.idToken);

    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "BOOKING_NOT_READY", blockers: ["name_missing", "phone_missing"] });
    expect(await counts()).toEqual(before);
  });

  /** A booking-ready emulator user (verified email, name and phone). */
  const readyUser = async (email: string, name: string, phone: string) => {
    const user = await verifiedUser(email);
    await request(app).patch("/api/me").set(bearer(user.idToken)).send({ name, phone }).expect(200);
    return user;
  };

  const answer = (response: request.Response): { status: number; body: unknown } => {
    const body: unknown = response.body;
    return { status: response.status, body };
  };

  it("an expired token of a ready client: 401 TOKEN_EXPIRED; no booking, no event", async () => {
    const user = await readyUser("expired.booker@example.invalid", "Eva Expired", "+33 6 77 66 55 44");
    const past = Math.floor(Date.now() / 1000) - 7200;
    const expired = withClaims(user.idToken, { iat: past, auth_time: past, exp: past + 3600 });
    const before = await counts();

    const refused = await book(expired);

    expect(answer(refused)).toMatchObject({ status: 401, body: { code: "TOKEN_EXPIRED" } });
    expect(await counts()).toEqual(before);
  });

  it("a ready client after sign-out everywhere: 401 SESSION_REVOKED; no booking, no event", async () => {
    const user = await readyUser("revoked.booker@example.invalid", "Rémi Revoked", "+33 6 88 77 66 55");
    await nextSecond();
    expect((await request(app).post("/api/me/sessions/revoke").set(bearer(user.idToken))).status).toBe(204);
    const before = await counts();

    const refused = await book(user.idToken);

    expect(answer(refused)).toMatchObject({ status: 401, body: { code: "SESSION_REVOKED" } });
    expect(await counts()).toEqual(before);
  });
});

describe("token rejection with the real Admin SDK (emulator)", () => {
  it("disabled user → 403 ACCOUNT_DISABLED", async () => {
    const user = await client.signUp("disabled@example.invalid", PASSWORD);
    expect((await sync(user.idToken)).status).toBe(200);

    await admin.auth.updateUser(user.localId, { disabled: true });

    const response = await sync(user.idToken);
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ message: "Account disabled", code: "ACCOUNT_DISABLED" });
  });

  it("sign-out everywhere revokes current tokens → 401 SESSION_REVOKED", async () => {
    const user = await client.signUp("revoke@example.invalid", PASSWORD);
    await sync(user.idToken);
    await nextSecond();

    const revoke = await request(app).post("/api/me/sessions/revoke").set(bearer(user.idToken));
    expect(revoke.status).toBe(204);

    const response = await sync(user.idToken);
    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ code: "SESSION_REVOKED" });

    await nextSecond();
    const again = await client.signIn("revoke@example.invalid", PASSWORD);
    expect((await sync(again.idToken)).status).toBe(200);
  });

  it("expired token → 401 TOKEN_EXPIRED; deleted user and malformed token → 401 INVALID_TOKEN", async () => {
    const user = await client.signUp("expired@example.invalid", PASSWORD);
    const past = Math.floor(Date.now() / 1000) - 7200;
    const expired = withClaims(user.idToken, { iat: past, auth_time: past, exp: past + 3600 });
    expect((await sync(expired)).body).toMatchObject({ code: "TOKEN_EXPIRED" });

    await admin.auth.deleteUser(user.localId);
    expect((await sync(user.idToken)).body).toMatchObject({ code: "INVALID_TOKEN" });
    expect((await sync("not.a.token")).body).toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("a token of another Firebase project is invalid", async () => {
    const otherLogs = createCapturingLogger();
    const provider = createFirebaseIdentityProvider(
      { projectId: "demo-other-project", credentials: { kind: "emulator", host: emulatorHost() } },
      otherLogs.logger,
    );
    const user = await client.signUp("project@example.invalid", PASSWORD);

    expect(await provider.verifyIdToken(user.idToken)).toEqual({ ok: false, reason: "invalid" });
    await provider.close();
  });

  it("DELETE /api/me removes the Firebase user: the token stops working, a new sign-up is a new profile", async () => {
    const user = await client.signUp("leaving@example.invalid", PASSWORD);
    const first = await sync(user.idToken);
    expect(first.status).toBe(200);

    const deleted = await request(app).delete("/api/me").set("Authorization", `Bearer ${user.idToken}`);
    expect(deleted.status).toBe(204);
    // The Admin SDK checks that the user exists (checkRevoked): the old token is now invalid.
    expect((await sync(user.idToken)).body).toMatchObject({ code: "INVALID_TOKEN" });
    expect((await request(app).delete("/api/me").set("Authorization", `Bearer ${user.idToken}`)).status).toBe(401);

    // Password and email are free again: a new Firebase user and a separate profile.
    const again = await client.signUp("leaving@example.invalid", PASSWORD);
    expect(again.localId).not.toBe(user.localId);
    const second = await sync(again.idToken);
    expect(second.status).toBe(200);
    expect(idOf(second)).not.toBe(idOf(first));
  });

  it("deleteUser of a user that no longer exists counts as deleted", async () => {
    const provider = createFirebaseIdentityProvider(
      { projectId: EMULATOR_PROJECT_ID, credentials: { kind: "emulator", host: emulatorHost() } },
      createCapturingLogger().logger,
    );
    const user = await client.signUp("twice@example.invalid", PASSWORD);
    expect(await provider.deleteUser(user.localId)).toBe("deleted");
    expect(await provider.deleteUser(user.localId)).toBe("deleted");
    await provider.close();
  });

  it("never writes tokens to logs", () => {
    // Any JWT-like value: two long base64url segments joined by a dot.
    const jwtLike = new RegExp(`[A-Za-z0-9_-]{${TOKEN_FRAGMENT_LENGTH},}\\.[A-Za-z0-9_-]{${TOKEN_FRAGMENT_LENGTH},}`);
    expect(logs.raw()).not.toMatch(jwtLike);
  });
});

describe("profiles in PostgreSQL", () => {
  it("creates exactly one profile under concurrent first requests", async () => {
    const user = await client.signUp("concurrent@example.invalid", PASSWORD);

    const responses = await Promise.all(Array.from({ length: 25 }, () => sync(user.idToken)));

    expect(responses.map((response) => response.status)).toEqual(Array(25).fill(200));
    const ids = new Set(responses.map(idOf));
    expect(ids.size).toBe(1);
    const rows = await db.query("admin", `SELECT count(*)::int AS n FROM "UserProfile" WHERE email = 'concurrent@example.invalid'`);
    expect(rows.rows).toEqual([{ n: 1 }]);
  });

  it("the database refuses an anonymous admin and malformed phone numbers", async () => {
    const guest = await client.signInAnonymously();
    await sync(guest.idToken);

    expect(await outcome(db, "app", `UPDATE "UserProfile" SET role = 'admin' WHERE "firebaseUid" = '${guest.localId}'`)).toBe("23514");
    expect(await outcome(db, "app", `UPDATE "UserProfile" SET "phoneE164" = '0612345678' WHERE "firebaseUid" = '${guest.localId}'`)).toBe("23514");
  });
});

describe("assign-role command (owner-only, no HTTP route)", () => {
  const runAssign = async (args: string[]) => {
    const child = startTsProcess(
      "src/admin/assign-role.ts",
      { DATABASE_URL: db.url("app"), DATABASE_SSL_MODE: "disable" },
      args,
    );
    const exit = await child.exited;
    return { code: exit.code, entries: child.entries(), output: child.output() };
  };

  it("grants admin only to a verified, registered profile whose email matches", async () => {
    const user = await client.signUp("owner@example.invalid", PASSWORD);
    const synced = await sync(user.idToken);
    const profileId = idOf(synced);

    const unverified = await runAssign(["--profile-id", profileId, "--email", "owner@example.invalid", "--role", "admin", "--apply"]);
    expect(unverified.code).toBe(2);
    expect(hasReason(unverified.entries, "email_not_verified")).toBe(true);

    await admin.auth.updateUser(user.localId, { emailVerified: true });
    await nextSecond();
    const fresh = await client.signIn("owner@example.invalid", PASSWORD);
    await sync(fresh.idToken);

    const mismatch = await runAssign(["--profile-id", profileId, "--email", "someone@example.invalid", "--role", "admin", "--apply"]);
    expect(mismatch.code).toBe(2);
    expect(hasReason(mismatch.entries, "email_mismatch")).toBe(true);

    const dryRun = await runAssign(["--profile-id", profileId, "--email", "OWNER@example.invalid", "--role", "admin"]);
    expect(dryRun.code).toBe(0);
    expect((await request(app).get("/api/me").set(bearer(fresh.idToken))).body).toMatchObject({ profile: { role: "client" } });

    const applied = await runAssign(["--profile-id", profileId, "--email", "owner@example.invalid", "--role", "admin", "--apply"]);
    expect(applied.code).toBe(0);
    expect(applied.output).not.toContain("postgresql://");

    const asAdmin = await request(app).get("/api/me").set(bearer(fresh.idToken));
    expect(asAdmin.body).toMatchObject({
      profile: { role: "admin" },
      bookingReadiness: { ready: false, blockers: ["not_a_client", "name_missing", "phone_missing"] },
    });

    // The user cannot change it back (or anything privileged) through the API.
    const patch = await request(app).patch("/api/me").set(bearer(fresh.idToken)).send({ role: "client" });
    expect(patch.status).toBe(400);
  });

  it("refuses an anonymous profile and an unknown id", async () => {
    const guest = await client.signInAnonymously();
    const synced = await sync(guest.idToken);

    const anonymous = await runAssign(["--profile-id", idOf(synced), "--email", "x@example.invalid", "--role", "admin", "--apply"]);
    expect(anonymous.code).toBe(2);

    const unknown = await runAssign(["--profile-id", "00000000-0000-4000-8000-000000000000", "--email", "x@example.invalid", "--role", "admin"]);
    expect(unknown.code).toBe(2);
    expect(hasReason(unknown.entries, "profile_not_found")).toBe(true);
  });
});
