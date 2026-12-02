// Retention purge: personal data of issued gift cards 12 months after their
// validUntil (docs/gift-card-requests.md), and of deleted accounts: erases the contacts kept in the
// bookings, gift card requests, outbox events and client email deliveries of
// accounts deleted more than the retention period ago
// (docs/auth-and-profiles.md, "Строк зберігання").
// Usage (dry run unless --apply):
//   node dist/admin/purge-deleted-profiles.js [--apply]
// Run by hand as a one-off task (weekly or monthly), like assign-role; no
// automatic schedule yet, and no timer in the API.
// Reads DATABASE_URL / DATABASE_SSL_MODE like the API (runtime role is enough)
// and DELETED_ACCOUNT_RETENTION_DAYS (default 731, i.e. at least 2 years).
import { parseArgs } from "node:util";
import { z } from "zod";
import { createLogger, describeError } from "../logging/logger.js";
import {
  DEFAULT_DELETED_ACCOUNT_RETENTION_DAYS,
  MAX_DELETED_ACCOUNT_RETENTION_DAYS,
  purgeExpiredDeletedProfiles,
} from "../modules/profiles/retention-purge.js";
import { createDatabase } from "../shared/database/database.js";
import { purgeExpiredGiftCards } from "../modules/gift-cards/issued/issued-card.retention.js";
import { DEFAULT_BOOKING_RULES } from "../modules/schedule/booking-rules.js";
import { parseDatabaseUrl } from "../shared/database/database-url.js";
import { describeDatabaseFailure } from "./database-failure.js";

const logger = createLogger({ level: "info" });

const retentionMessage = `must be an integer from 1 to ${String(MAX_DELETED_ACCOUNT_RETENTION_DAYS)} (days)`;

const envSchema = z.object({
  DATABASE_URL: z.string().trim().min(1, "is required"),
  DATABASE_SSL_MODE: z
    .enum(["verify-full", "disable"], { error: "must be verify-full or disable" })
    .default("verify-full"),
  DELETED_ACCOUNT_RETENTION_DAYS: z
    .preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z
        .string()
        .trim()
        .regex(/^\d{1,4}$/, retentionMessage)
        .transform(Number)
        .pipe(z.number().int().min(1, retentionMessage).max(MAX_DELETED_ACCOUNT_RETENTION_DAYS, retentionMessage))
        .optional(),
    )
    .transform((value) => value ?? DEFAULT_DELETED_ACCOUNT_RETENTION_DAYS),
});

// A one-off task may meet a sleeping database (Neon wakes up on the first
// connection): connecting gets its own, generous limit.
const CONNECT_TIMEOUT_MS = 15_000;

// Exit codes: 0 done (or dry run), 1 configuration/database error.
const main = async (): Promise<number> => {
  let apply: boolean;
  try {
    apply =
      parseArgs({
        args: process.argv.slice(2),
        options: { apply: { type: "boolean" } },
        strict: true,
        allowPositionals: false,
      }).values.apply === true;
  } catch {
    logger.fatal({ errors: ["arguments: only --apply is accepted"] }, "invalid arguments");
    return 1;
  }

  const env = envSchema.safeParse(process.env);
  if (!env.success) {
    const errors = env.error.issues.map((issue) => `${issue.path.map(String).join(".")}: ${issue.message}`);
    logger.fatal({ errors }, "invalid configuration");
    return 1;
  }
  const url = parseDatabaseUrl(env.data.DATABASE_URL, env.data.DATABASE_SSL_MODE);
  if (!url.ok) {
    logger.fatal({ errors: [`DATABASE_URL: ${url.error}`] }, "invalid configuration");
    return 1;
  }

  const database = createDatabase(
    {
      url: env.data.DATABASE_URL,
      sslMode: env.data.DATABASE_SSL_MODE,
      poolMax: 1,
      connectTimeoutMs: CONNECT_TIMEOUT_MS,
      queryTimeoutMs: 30_000,
    },
    logger,
  );

  const dryRun = !apply;
  const retentionDays = env.data.DELETED_ACCOUNT_RETENTION_DAYS;
  logger.info({ retentionDays, dryRun }, "retention purge started");

  let stage: "connect" | "purge" = "connect";
  const startedAt = Date.now();
  try {
    await database.ping(CONNECT_TIMEOUT_MS);
    logger.info({ connectMs: Date.now() - startedAt }, "database connected");

    stage = "purge";
    const startedPurge = new Date();
    const result = await purgeExpiredDeletedProfiles(database.prisma, startedPurge, { retentionDays, dryRun });
    // Issued gift cards: names and emails 12 months after validUntil.
    const cards = await purgeExpiredGiftCards(database.prisma, startedPurge, { timeZone: DEFAULT_BOOKING_RULES.timeZone, dryRun });
    // Counts only: no ids, names or addresses in the log.
    logger.info(
      {
        cutoff: result.cutoff.toISOString(),
        expiredProfiles: result.expiredProfiles,
        bookings: result.bookings,
        giftCardRequests: result.giftCardRequests,
        outboxEvents: result.outboxEvents,
        notificationDeliveries: result.notificationDeliveries,
        giftCards: cards.giftCards,
        giftCardOutboxEvents: cards.outboxEvents,
        giftCardDeliveries: cards.notificationDeliveries,
        dryRun,
      },
      apply ? "retention purge done" : "dry run: nothing changed (add --apply)",
    );
    return 0;
  } catch (error) {
    logger.fatal(
      { stage, elapsedMs: Date.now() - startedAt, dryRun, ...describeDatabaseFailure(error), error: describeError(error) },
      "retention purge failed",
    );
    return 1;
  } finally {
    await database.close();
  }
};

process.exitCode = await main();
