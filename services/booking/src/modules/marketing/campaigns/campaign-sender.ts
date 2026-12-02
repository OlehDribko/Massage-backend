import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { MarketingCampaignStatus, Prisma, PrismaClient } from "../../../generated/prisma/client.js";
import type { Logger } from "../../../logging/logger.js";
import type { EmailProvider, SendOutcome } from "../../../notifications/provider.js";
import type { ActionTokenService } from "../../email/tokens/action-token.service.js";
import { addDays, localDateTimeOf, localDateTimeToInstant } from "../../schedule/zoned-time.js";
import type { Brand } from "../../../shared/email/brand-layout.js";
import { firstNameOf, liveOffers, renderCampaignEmail, unsubscribeLinks, type CampaignOffer } from "./campaign-email.js";

/**
 * Sending of seasonal offers emails (docs/marketing-campaigns.md, "Черга").
 * Runs inside the notifications pass of the API process (no scheduler of its
 * own): server.ts adds tick() to the worker's pass and nextWorkAt() to the
 * dispatcher's single timer.
 *
 * - Daily limit: at most `dailyLimit` campaign emails per Paris day (all
 *   campaigns), counting accepted ones of the day plus those being sent now.
 *   Claims run under one advisory lock, so several API processes never go
 *   over the limit or take the same delivery. The rest waits for the next
 *   day: the timer is set for the next Paris midnight.
 * - Each delivery is sent at most once per lease (lease token fence); the
 *   provider idempotency key is the delivery id.
 * - Before each batch the campaign's offers are re-read: ended or deleted
 *   sales leave the email; with none left the campaign stops
 *   (stopped_no_offers) and its queue is skipped.
 * - At send time the subscription is re-read: unsubscribed → skipped.
 */

/** Advisory lock of campaign claims (different from the calendar lock). */
export const CAMPAIGN_LOCK_KEY = 7_316_442_002;

export type CampaignTuning = {
  /** Deliveries claimed per statement. */
  batchSize: number;
  /** How long a claimed delivery belongs to one process. */
  leaseMs: number;
  /** Attempts per recipient, the first one included. */
  maxAttempts: number;
  /** Pause before retry n (index 0 = before the 2nd attempt). */
  retryDelaysMs: number[];
};

export const DEFAULT_CAMPAIGN_TUNING: CampaignTuning = {
  batchSize: 10,
  leaseMs: 60_000,
  maxAttempts: 5,
  retryDelaysMs: [5 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000],
};

export type CampaignSendingConfig = {
  dailyLimit: number;
  /** Images, buttons and the studio's footer of the email. */
  brand: Brand;
  publicApiUrl: string;
  /** Outside production: only these addresses get campaign emails; others are skipped. */
  recipientAllowlist: ReadonlySet<string> | null;
  timeZone: string;
};

export type CampaignSenderDeps = {
  prisma: PrismaClient;
  provider: EmailProvider;
  tokens: ActionTokenService;
  logger: Logger;
  workerId: string;
  config: CampaignSendingConfig;
  tuning?: CampaignTuning;
  now?: () => Date;
};

/** Start and end of the Paris day of `at`. */
export const parisDay = (at: Date, timeZone: string): { start: Date; end: Date } => {
  const today = localDateTimeOf(at, timeZone).date;
  return { start: localDateTimeToInstant(today, 0, timeZone), end: localDateTimeToInstant(addDays(today, 1), 0, timeZone) };
};

const countSchema = z.array(z.object({ n: z.number().int() }));
const idsSchema = z.array(z.object({ id: z.string() }));
const nextSchema = z.array(z.object({ at: z.date().nullable(), sending: z.boolean() }));

/** Campaign emails accepted during the Paris day of `now`, plus those being sent now (leased). */
export const usedToday = async (db: PrismaClient | Prisma.TransactionClient, now: Date, timeZone: string): Promise<number> => {
  const day = parisDay(now, timeZone);
  const rows = await db.$queryRaw<unknown[]>`
    SELECT (
      (SELECT count(*) FROM "MarketingCampaignDelivery" WHERE status = 'sent' AND "sentAt" >= ${day.start} AND "sentAt" < ${day.end})
      + (SELECT count(*) FROM "MarketingCampaignDelivery" WHERE status = 'queued' AND "leaseExpiresAt" > ${now})
    )::int AS n`;
  return countSchema.parse(rows)[0]?.n ?? 0;
};

type Claimed = { id: string; leaseToken: string; attempts: number };

export type CampaignSenderRuntime = {
  /** One pass: stop campaigns without offers, send what the limit allows, finish complete campaigns. */
  tick: () => Promise<{ handled: number }>;
  /** When campaign work is next due (null: none); see store.nextWorkAt of notifications. */
  nextWorkAt: () => Promise<Date | null>;
  stop: () => void;
};

export const createCampaignSender = (deps: CampaignSenderDeps): CampaignSenderRuntime => {
  const now = deps.now ?? (() => new Date());
  const tuning = deps.tuning ?? DEFAULT_CAMPAIGN_TUNING;
  const { prisma, logger, config } = deps;
  let stopping = false;

  /** Ends a campaign (stopped or cancelled): its queued deliveries not being sent right now are skipped. */
  const finishQueue = async (campaignId: string, status: MarketingCampaignStatus, resultCode: string, at: Date): Promise<void> => {
    await prisma.$transaction([
      prisma.marketingCampaign.updateMany({
        where: { id: campaignId, status: "sending" },
        data: { status, finishedAt: at, updatedAt: at },
      }),
      prisma.$executeRaw`
        UPDATE "MarketingCampaignDelivery"
           SET status = 'skipped', "resultCode" = ${resultCode}, "leaseOwner" = NULL, "leaseToken" = NULL, "leaseExpiresAt" = NULL, "updatedAt" = ${at}
         WHERE "campaignId" = ${campaignId}::uuid AND status = 'queued' AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= ${at})`,
    ]);
  };

  /** Campaigns being sent whose offers have all ended stop: the rest of their queue is not sent. */
  const stopCampaignsWithoutOffers = async (): Promise<Map<string, CampaignOffer[]>> => {
    const current = now();
    const offersByCampaign = new Map<string, CampaignOffer[]>();
    for (const campaign of await prisma.marketingCampaign.findMany({ where: { status: "sending" }, select: { id: true } })) {
      const offers = await liveOffers(prisma, campaign.id, current, config.timeZone);
      if (offers.length === 0) {
        await finishQueue(campaign.id, "stopped_no_offers", "offers_ended", current);
        logger.info({ campaignId: campaign.id }, "campaign stopped: no offer left");
      } else {
        offersByCampaign.set(campaign.id, offers);
      }
    }
    return offersByCampaign;
  };

  /**
   * Claims up to one batch within today's remaining limit, under the
   * campaign advisory lock (one claimer at a time across processes).
   * Deliveries whose attempts are used up (a process stopped mid-attempt)
   * fail here first.
   */
  const claim = (): Promise<Claimed[]> =>
    prisma.$transaction(async (tx) => {
      const current = now();
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CAMPAIGN_LOCK_KEY})`;
      await tx.$executeRaw`
        UPDATE "MarketingCampaignDelivery"
           SET status = 'failed', "resultCode" = 'attempts_exhausted', "leaseOwner" = NULL, "leaseToken" = NULL, "leaseExpiresAt" = NULL, "updatedAt" = ${current}
         WHERE status = 'queued' AND attempts >= ${tuning.maxAttempts}
           AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= ${current})`;
      const available = config.dailyLimit - (await usedToday(tx, current, config.timeZone));
      if (available <= 0) {
        return [];
      }
      const due = idsSchema.parse(
        await tx.$queryRaw<unknown[]>`
          SELECT d.id::text AS id
            FROM "MarketingCampaignDelivery" d
            JOIN "MarketingCampaign" c ON c.id = d."campaignId"
           WHERE c.status = 'sending' AND d.status = 'queued' AND d."nextAttemptAt" <= ${current}
             AND (d."leaseExpiresAt" IS NULL OR d."leaseExpiresAt" <= ${current})
           ORDER BY c."launchedAt", d."createdAt", d.id
           LIMIT ${Math.min(tuning.batchSize, available)}
           FOR UPDATE OF d SKIP LOCKED`,
      );
      const claimed: Claimed[] = [];
      for (const { id } of due) {
        const leaseToken = randomUUID();
        const row = await tx.marketingCampaignDelivery.update({
          where: { id },
          data: {
            leaseOwner: deps.workerId,
            leaseToken,
            leaseExpiresAt: new Date(current.getTime() + tuning.leaseMs),
            attempts: { increment: 1 },
            updatedAt: current,
          },
          select: { attempts: true },
        });
        claimed.push({ id, leaseToken, attempts: row.attempts });
      }
      return claimed;
    });

  type Completion =
    | { status: "sent"; resultCode: string; providerMessageId: string | null }
    | { status: "failed" | "skipped"; resultCode: string; lastErrorCode?: string | null }
    | { status: "queued"; nextAttemptAt: Date; lastErrorCode: string | null; refundAttempt?: boolean };

  /** Records the outcome only while this process still holds the lease. */
  const record = async (delivery: Claimed, completion: Completion): Promise<void> => {
    const at = now();
    const released = { leaseOwner: null, leaseToken: null, leaseExpiresAt: null, updatedAt: at };
    const data =
      completion.status === "sent"
        ? { ...released, status: completion.status, resultCode: completion.resultCode, providerMessageId: completion.providerMessageId, sentAt: at }
        : completion.status === "queued"
          ? {
              ...released,
              nextAttemptAt: completion.nextAttemptAt,
              lastErrorCode: completion.lastErrorCode,
              ...(completion.refundAttempt === true ? { attempts: { decrement: 1 } } : {}),
            }
          : { ...released, status: completion.status, resultCode: completion.resultCode, lastErrorCode: completion.lastErrorCode ?? null };
    const kept = await prisma.marketingCampaignDelivery.updateMany({ where: { id: delivery.id, leaseToken: delivery.leaseToken }, data });
    const fields = { deliveryId: delivery.id, attempt: delivery.attempts, status: completion.status };
    if (kept.count === 0) {
      logger.warn(fields, "campaign delivery lease lost; result discarded");
    } else if (completion.status === "failed") {
      logger.error({ ...fields, code: completion.resultCode }, "campaign email failed");
    } else {
      logger.info(fields, "campaign email attempt recorded");
    }
  };

  const retryAt = (attempts: number, retryAfterMs: number | null): Date => {
    const scheduled = tuning.retryDelaysMs[Math.min(Math.max(attempts, 1), tuning.retryDelaysMs.length) - 1] ?? 0;
    return new Date(now().getTime() + Math.max(scheduled, retryAfterMs ?? 0));
  };

  /** Records a provider outcome; true when the pass should stop (configuration problem). */
  const recordOutcome = async (delivery: Claimed, outcome: SendOutcome): Promise<boolean> => {
    switch (outcome.kind) {
      case "accepted":
        await record(delivery, { status: "sent", resultCode: "accepted", providerMessageId: outcome.providerMessageId });
        return false;
      case "duplicate":
        await record(delivery, { status: "sent", resultCode: "accepted_duplicate", providerMessageId: null });
        return false;
      case "rejected":
        await record(delivery, { status: "failed", resultCode: outcome.code, lastErrorCode: outcome.code });
        return false;
      case "retryable":
      case "configuration": {
        // 429 / 5xx / timeout: later, never before the provider's Retry-After.
        // A key or account problem stops this pass; the delivery waits like a
        // temporary failure (bounded by maxAttempts).
        if (delivery.attempts >= tuning.maxAttempts) {
          await record(delivery, { status: "failed", resultCode: "attempts_exhausted", lastErrorCode: outcome.code });
        } else {
          await record(delivery, {
            status: "queued",
            nextAttemptAt: retryAt(delivery.attempts, outcome.kind === "retryable" ? outcome.retryAfterMs : null),
            lastErrorCode: outcome.code,
          });
        }
        return outcome.kind === "configuration";
      }
    }
  };

  /** Sends one claimed delivery; true when the pass should stop. */
  const process = async (delivery: Claimed, offersByCampaign: Map<string, CampaignOffer[]>): Promise<boolean> => {
    const row = await prisma.marketingCampaignDelivery.findUnique({
      where: { id: delivery.id },
      include: { campaign: true, subscription: true },
    });
    if (row === null) {
      return false;
    }
    if (row.campaign.status !== "sending") {
      await record(delivery, {
        status: "skipped",
        resultCode: row.campaign.status === "cancelled" ? "campaign_cancelled" : "offers_ended",
      });
      return false;
    }
    // Unsubscribed after the launch: not sent.
    if (!row.subscription.subscribed) {
      await record(delivery, { status: "skipped", resultCode: "unsubscribed" });
      return false;
    }
    const email = row.subscription.email.toLowerCase();
    if (config.recipientAllowlist !== null && !config.recipientAllowlist.has(email)) {
      await record(delivery, { status: "skipped", resultCode: "recipient_not_allowed" });
      return false;
    }
    const offers = offersByCampaign.get(row.campaignId) ?? [];
    if (offers.length === 0) {
      // Stopped by this pass already; give the delivery back without using an attempt.
      await record(delivery, { status: "queued", nextAttemptAt: now(), lastErrorCode: null, refundAttempt: true });
      return false;
    }
    const links = unsubscribeLinks({
      token: deps.tokens.createToken("marketing_unsubscribe", row.subscriptionId),
      frontendUrl: config.brand.frontendUrl,
      publicApiUrl: config.publicApiUrl,
    });
    // "Bonjour {name}" when a profile with this verified address has a name.
    const profile = await prisma.userProfile.findFirst({
      where: { email, emailVerified: true, deletedAt: null, name: { not: null } },
      select: { name: true },
      orderBy: { createdAt: "asc" },
    });
    const rendered = renderCampaignEmail({
      subject: row.campaign.subject,
      intro: row.campaign.intro,
      offerTitle: row.campaign.offerTitle,
      offers,
      firstName: firstNameOf(profile?.name ?? null),
      unsubscribeUrl: links.pageUrl,
      brand: config.brand,
    });
    const outcome = await deps.provider.send({
      to: email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      idempotencyKey: row.id,
      tags: ["marketing.campaign"],
      headers: links.headers,
    });
    return recordOutcome(delivery, outcome);
  };

  /** Campaigns being sent with nothing left in their queue are sent. */
  const finishCompleted = async (): Promise<void> => {
    const at = now();
    await prisma.$executeRaw`
      UPDATE "MarketingCampaign" c
         SET status = 'sent', "finishedAt" = ${at}, "updatedAt" = ${at}
       WHERE c.status = 'sending'
         AND NOT EXISTS (SELECT 1 FROM "MarketingCampaignDelivery" d WHERE d."campaignId" = c.id AND d.status = 'queued')`;
  };

  const tick = async (): Promise<{ handled: number }> => {
    let handled = 0;
    let halt = false;
    while (!stopping && !halt) {
      // Offers are re-read before every batch.
      const offersByCampaign = await stopCampaignsWithoutOffers();
      const batch = await claim();
      if (batch.length === 0) {
        break;
      }
      for (const delivery of batch) {
        if (stopping || halt) {
          // Claimed but not started: give it back without using an attempt.
          await record(delivery, { status: "queued", nextAttemptAt: now(), lastErrorCode: null, refundAttempt: true });
          continue;
        }
        halt = await process(delivery, offersByCampaign);
        handled += 1;
      }
    }
    await finishCompleted();
    return { handled };
  };

  /**
   * Next due campaign work: a queued delivery's retry time or lease expiry
   * while today's limit allows; the next Paris midnight once it is used up;
   * now for a campaign being sent whose queue is empty (to finish it).
   * null when no campaign is being sent: no timer.
   */
  const nextWorkAt = async (): Promise<Date | null> => {
    const current = now();
    const rows = nextSchema.parse(
      await prisma.$queryRaw<unknown[]>`
        SELECT
          (SELECT min(GREATEST(d."nextAttemptAt", COALESCE(d."leaseExpiresAt", d."nextAttemptAt")))
             FROM "MarketingCampaignDelivery" d JOIN "MarketingCampaign" c ON c.id = d."campaignId"
            WHERE c.status = 'sending' AND d.status = 'queued') AS at,
          EXISTS (SELECT 1 FROM "MarketingCampaign" WHERE status = 'sending') AS sending`,
    );
    const next = rows[0];
    if (next === undefined || !next.sending) {
      return null;
    }
    if (next.at === null) {
      return current;
    }
    if ((await usedToday(prisma, current, config.timeZone)) >= config.dailyLimit) {
      const midnight = parisDay(current, config.timeZone).end;
      return next.at.getTime() > midnight.getTime() ? next.at : midnight;
    }
    return next.at;
  };

  return {
    tick,
    nextWorkAt,
    stop: () => {
      stopping = true;
    },
  };
};
