import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { NotificationRecipientRole, OutboxEvent, Prisma, PrismaClient } from "../generated/prisma/client.js";
import { HANDLED_EVENT_TYPES, parseBookingEvent } from "./event-contract.js";
import { audienceEmail, ISSUED_GIFT_CARD_AGGREGATE, parseIssuedGiftCardEvent } from "./gift-card-issued-contract.js";
import { GIFT_CARD_AGGREGATE, GIFT_CARD_RECEIVED, parseGiftCardEvent, parseGiftCardReceivedEvent } from "./gift-card-contract.js";

/**
 * Persistence of notifications (bookings and gift card requests). It reads
 * OutboxEvent (the agreed integration point) and writes only
 * NotificationEvent and NotificationDelivery; it never creates or changes
 * outbox events and never touches catalogue, profile, booking or gift card
 * tables.
 */

const recipientEmailSchema = z.email();

export type PlannedEvent = { eventId: string; status: "planned" | "invalid"; reasonCode: string | null };

/** `fetched` < limit means no unplanned event was left when the batch was read. */
export type PlanResult = { planned: PlannedEvent[]; fetched: number };

/**
 * Records deliveries for outbox events not yet examined, in position order.
 * Each event is planned once (primary key on eventId): its recipients are
 * fixed then, so a later change of the studio address never adds deliveries
 * for an event already planned. Unusable events get a visible invalid state.
 *
 * Timing (agreed 2026-11-10): the client's email is due at once; the
 * studio's email about a new or moved booking is due `studioDelayMs` after
 * the business event (OutboxEvent.occurredAt, not the time of planning), so
 * a late planning after a restart never restarts the countdown. A
 * cancellation is due at once for both.
 *
 * A newer event supersedes, in the same transaction, the emails about the
 * creation or an earlier move of the booking that are not sent yet:
 * pending ones (first attempt or a scheduled retry) and in-progress ones
 * whose lease has expired (no live worker; a late result of the old worker
 * is fenced out by the cleared lease token). An attempt still running under
 * a valid lease cannot be recalled; the worker drops it instead of retrying
 * (worker.ts). Cancellation emails are never superseded.
 */
export const planNewEvents = async (
  prisma: PrismaClient,
  {
    now,
    studioEmail,
    limit,
    studioDelayMs,
    eventTypes = HANDLED_EVENT_TYPES,
  }: { now: Date; studioEmail: string; limit: number; studioDelayMs: number; eventTypes?: readonly string[] },
): Promise<PlanResult> => {
  // Only types this release handles; others stay unplanned for a release that knows them.
  const events = await prisma.outboxEvent.findMany({
    where: { notification: { is: null }, type: { in: [...eventTypes] } },
    orderBy: { position: "asc" },
    take: limit,
  });

  const planned: PlannedEvent[] = [];
  for (const row of events) {
    if (row.aggregateType === ISSUED_GIFT_CARD_AGGREGATE) {
      const result = await planIssuedGiftCardEvent(prisma, row, { now });
      if (result !== null) {
        planned.push(result);
      }
      continue;
    }
    if (row.aggregateType === GIFT_CARD_AGGREGATE && row.type === GIFT_CARD_RECEIVED) {
      const result = await planGiftCardReceivedEvent(prisma, row, { now });
      if (result !== null) {
        planned.push(result);
      }
      continue;
    }
    if (row.aggregateType === GIFT_CARD_AGGREGATE) {
      const result = await planGiftCardEvent(prisma, row, { now, studioEmail });
      if (result !== null) {
        planned.push(result);
      }
      continue;
    }
    const parsed = parseBookingEvent(row);
    const result = await prisma.$transaction(async (tx): Promise<PlannedEvent | null> => {
      const inserted = await tx.notificationEvent.createMany({
        data: [
          {
            eventId: row.id,
            position: row.position,
            status: parsed.ok ? "planned" : "invalid",
            reasonCode: parsed.ok ? null : parsed.reason,
            processedAt: now,
          },
        ],
        skipDuplicates: true,
      });
      if (inserted.count === 0) {
        return null; // planned concurrently by another worker
      }
      if (!parsed.ok) {
        return { eventId: row.id, status: "invalid", reasonCode: parsed.reason };
      }

      const bookingId = parsed.event.payload.bookingId;
      await supersedeEarlier(tx, { bookingId, position: row.position, now });

      const common = {
        eventId: row.id,
        eventPosition: row.position,
        eventType: parsed.event.type,
        bookingId,
        nextAttemptAt: now,
      };
      const studioDueAt =
        parsed.event.type === "booking.cancelled" ? now : new Date(row.occurredAt.getTime() + studioDelayMs);
      const clientEmail = parsed.event.payload.client.email;
      const clientEmailValid = clientEmail !== null && recipientEmailSchema.safeParse(clientEmail).success;
      await tx.notificationDelivery.createMany({
        data: [
          clientEmailValid
            ? { ...common, recipientRole: "client", recipientEmail: clientEmail.toLowerCase() }
            : {
                ...common,
                recipientRole: "client",
                recipientEmail: null,
                status: "failed",
                resultCode: clientEmail === null ? "recipient_missing" : "recipient_invalid",
                completedAt: now,
              },
          { ...common, recipientRole: "studio", recipientEmail: studioEmail, nextAttemptAt: studioDueAt },
        ],
        skipDuplicates: true,
      });
      return { eventId: row.id, status: "planned", reasonCode: null };
    });
    if (result !== null) {
      planned.push(result);
    }
  }
  return { planned, fetched: events.length };
};

/**
 * A gift card request (gift-card-contract.ts): one email to the studio, due
 * at once; no client email, nothing to supersede. The delivery's bookingId
 * column holds the request id (the aggregate id).
 */
const planGiftCardEvent = (
  prisma: PrismaClient,
  row: OutboxEvent,
  { now, studioEmail }: { now: Date; studioEmail: string },
): Promise<PlannedEvent | null> => {
  const parsed = parseGiftCardEvent(row);
  return prisma.$transaction(async (tx): Promise<PlannedEvent | null> => {
    const inserted = await tx.notificationEvent.createMany({
      data: [
        {
          eventId: row.id,
          position: row.position,
          status: parsed.ok ? "planned" : "invalid",
          reasonCode: parsed.ok ? null : parsed.reason,
          processedAt: now,
        },
      ],
      skipDuplicates: true,
    });
    if (inserted.count === 0) {
      return null; // planned concurrently by another worker
    }
    if (!parsed.ok) {
      return { eventId: row.id, status: "invalid", reasonCode: parsed.reason };
    }
    await tx.notificationDelivery.createMany({
      data: [
        {
          eventId: row.id,
          eventPosition: row.position,
          eventType: parsed.event.type,
          bookingId: parsed.event.payload.requestId,
          recipientRole: "studio",
          recipientEmail: studioEmail,
          nextAttemptAt: now,
        },
      ],
      skipDuplicates: true,
    });
    return { eventId: row.id, status: "planned", reasonCode: null };
  });
};

/**
 * An issued gift card (gift-card-issued-contract.ts): one email to the giver
 * or the receiver, due at once, never superseded. The delivery's bookingId
 * column holds the card id; the recipient role is "client" (a person, not
 * the studio).
 */
const planIssuedGiftCardEvent = (prisma: PrismaClient, row: OutboxEvent, { now }: { now: Date }): Promise<PlannedEvent | null> => {
  const parsed = parseIssuedGiftCardEvent(row);
  return prisma.$transaction(async (tx): Promise<PlannedEvent | null> => {
    const inserted = await tx.notificationEvent.createMany({
      data: [
        {
          eventId: row.id,
          position: row.position,
          status: parsed.ok ? "planned" : "invalid",
          reasonCode: parsed.ok ? null : parsed.reason,
          processedAt: now,
        },
      ],
      skipDuplicates: true,
    });
    if (inserted.count === 0) {
      return null; // planned concurrently by another worker
    }
    if (!parsed.ok) {
      return { eventId: row.id, status: "invalid", reasonCode: parsed.reason };
    }
    const email = audienceEmail(parsed.payload);
    const valid = recipientEmailSchema.safeParse(email).success;
    await tx.notificationDelivery.createMany({
      data: [
        valid
          ? {
              eventId: row.id,
              eventPosition: row.position,
              eventType: row.type,
              bookingId: parsed.payload.giftCardId,
              recipientRole: "client",
              recipientEmail: email,
              nextAttemptAt: now,
            }
          : {
              eventId: row.id,
              eventPosition: row.position,
              eventType: row.type,
              bookingId: parsed.payload.giftCardId,
              recipientRole: "client",
              recipientEmail: null,
              nextAttemptAt: now,
              status: "failed",
              resultCode: "recipient_invalid",
              completedAt: now,
            },
      ],
      skipDuplicates: true,
    });
    return { eventId: row.id, status: "planned", reasonCode: null };
  });
};

/**
 * The client's acknowledgement of a gift card request ("Demande reçue"): one
 * email to the verified address of the request, due at once, never
 * superseded. bookingId holds the request id, like the studio's email.
 */
const planGiftCardReceivedEvent = (prisma: PrismaClient, row: OutboxEvent, { now }: { now: Date }): Promise<PlannedEvent | null> => {
  const parsed = parseGiftCardReceivedEvent(row);
  return prisma.$transaction(async (tx): Promise<PlannedEvent | null> => {
    const inserted = await tx.notificationEvent.createMany({
      data: [
        {
          eventId: row.id,
          position: row.position,
          status: parsed.ok ? "planned" : "invalid",
          reasonCode: parsed.ok ? null : parsed.reason,
          processedAt: now,
        },
      ],
      skipDuplicates: true,
    });
    if (inserted.count === 0) {
      return null; // planned concurrently by another worker
    }
    if (!parsed.ok) {
      return { eventId: row.id, status: "invalid", reasonCode: parsed.reason };
    }
    const email = parsed.event.payload.client.email.toLowerCase();
    const recipientRole: NotificationRecipientRole = "client";
    const common = { eventId: row.id, eventPosition: row.position, eventType: row.type, bookingId: parsed.event.payload.requestId, recipientRole, nextAttemptAt: now };
    await tx.notificationDelivery.createMany({
      data: [
        recipientEmailSchema.safeParse(email).success
          ? { ...common, recipientEmail: email }
          : { ...common, recipientEmail: null, status: "failed", resultCode: "recipient_invalid", completedAt: now },
      ],
      skipDuplicates: true,
    });
    return { eventId: row.id, status: "planned", reasonCode: null };
  });
};

/** Emails about these events go stale once a newer event of the booking exists. */
export const SUPERSEDABLE_EVENT_TYPES = ["booking.created", "booking.rescheduled"];

const supersedeEarlier = async (
  tx: Prisma.TransactionClient,
  { bookingId, position, now }: { bookingId: string; position: bigint; now: Date },
): Promise<void> => {
  await tx.notificationDelivery.updateMany({
    where: {
      bookingId,
      eventPosition: { lt: position },
      eventType: { in: SUPERSEDABLE_EVENT_TYPES },
      OR: [{ status: "pending" }, { status: "in_progress", leaseExpiresAt: { lte: now } }],
    },
    data: {
      status: "skipped",
      resultCode: "superseded",
      completedAt: now,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: now,
    },
  });
};

const claimedRowSchema = z.object({
  id: z.uuid(),
  eventId: z.uuid(),
  eventPosition: z.bigint(),
  eventType: z.string(),
  recipientRole: z.enum(["client", "studio"]),
  recipientEmail: z.string().nullable(),
  attempts: z.number().int(),
  leaseToken: z.uuid(),
  type: z.string(),
  schemaVersion: z.number().int(),
  aggregateType: z.string(),
  aggregateId: z.uuid(),
  payload: z.unknown(),
});

export type ClaimedDelivery = z.output<typeof claimedRowSchema>;

/**
 * Leases up to `limit` deliveries that are due, in one short transaction.
 * - due: pending with nextAttemptAt reached, or in_progress with an expired
 *   lease (its worker died or hung);
 * - order: only the earliest unfinished delivery of each (booking,
 *   recipient) chain is eligible, so one recipient's emails for one booking
 *   go out in event order, retries included; the client's and the studio's
 *   chains are independent;
 * - FOR UPDATE SKIP LOCKED: concurrent workers never take the same row;
 * - a fresh leaseToken per claim fences out a worker whose lease expired.
 */
export const claimDeliveries = async (
  prisma: PrismaClient,
  {
    now,
    owner,
    leaseMs,
    limit,
    maxAttempts,
    eventTypes = HANDLED_EVENT_TYPES,
  }: { now: Date; owner: string; leaseMs: number; limit: number; maxAttempts: number; eventTypes?: readonly string[] },
): Promise<ClaimedDelivery[]> => {
  const leaseExpiresAt = new Date(now.getTime() + leaseMs);
  const rows = await prisma.$queryRaw<unknown[]>`
    WITH due AS (
      SELECT d.id
      FROM "NotificationDelivery" d
      WHERE ((d.status = 'pending' AND d."nextAttemptAt" <= ${now})
          OR (d.status = 'in_progress' AND d."leaseExpiresAt" <= ${now}))
        AND d.attempts < ${maxAttempts}
        AND d."eventType" = ANY(${[...eventTypes]}::text[])
        AND NOT EXISTS (
          SELECT 1 FROM "NotificationDelivery" e
          WHERE e."bookingId" = d."bookingId"
            AND e."recipientRole" = d."recipientRole"
            AND e."eventPosition" < d."eventPosition"
            AND e.status IN ('pending', 'in_progress')
        )
      ORDER BY d."eventPosition", d."recipientRole"
      LIMIT ${limit}
      FOR UPDATE OF d SKIP LOCKED
    )
    UPDATE "NotificationDelivery" d
    SET status = 'in_progress',
        "leaseOwner" = ${owner},
        "leaseToken" = gen_random_uuid(),
        "leaseExpiresAt" = ${leaseExpiresAt},
        attempts = d.attempts + 1,
        "updatedAt" = ${now}
    FROM due, "OutboxEvent" o
    WHERE d.id = due.id AND o.id = d."eventId"
    RETURNING d.id, d."eventId", d."eventPosition", d."eventType", d."recipientRole"::text AS "recipientRole", d."recipientEmail",
              d.attempts, d."leaseToken", o.type, o."schemaVersion", o."aggregateType", o."aggregateId", o.payload`;
  return z.array(claimedRowSchema).parse(rows);
};

/**
 * Deliveries whose attempts are used up while no process holds them:
 * terminal failed, visible. `interrupted` = the last attempt was claimed by a
 * process that stopped before recording a result (its lease expired), so it
 * is unknown whether the provider got it; `attempts_exhausted` otherwise.
 */
export const failExhausted = async (
  prisma: PrismaClient,
  { now, maxAttempts, eventTypes = HANDLED_EVENT_TYPES }: { now: Date; maxAttempts: number; eventTypes?: readonly string[] },
): Promise<number> => {
  const result = await prisma.$executeRaw`
    UPDATE "NotificationDelivery"
    SET "resultCode" = CASE WHEN status = 'in_progress' THEN 'interrupted' ELSE 'attempts_exhausted' END,
        status = 'failed', "completedAt" = ${now},
        "leaseOwner" = NULL, "leaseToken" = NULL, "leaseExpiresAt" = NULL, "updatedAt" = ${now}
    WHERE attempts >= ${maxAttempts}
      AND "eventType" = ANY(${[...eventTypes]}::text[])
      AND ((status = 'pending' AND "nextAttemptAt" <= ${now})
        OR (status = 'in_progress' AND "leaseExpiresAt" <= ${now}))`;
  return result;
};

export type Completion =
  | { status: "accepted"; resultCode: "accepted" | "accepted_duplicate"; providerMessageId: string | null }
  | { status: "failed"; resultCode: string; lastErrorCode: string | null }
  | { status: "skipped"; resultCode: string }
  | { status: "pending"; nextAttemptAt: Date; lastErrorCode: string | null; refundAttempt: boolean };

/**
 * Records the result of an attempt, only if this worker still holds the
 * lease (same leaseToken, still in_progress). false = the lease was lost
 * (expired and re-claimed): the result is discarded, the newer worker's
 * outcome stands.
 */
export const completeDelivery = async (
  prisma: PrismaClient,
  { id, leaseToken, now, completion }: { id: string; leaseToken: string; now: Date; completion: Completion },
): Promise<boolean> => {
  const releaseLease = { leaseOwner: null, leaseToken: null, leaseExpiresAt: null, updatedAt: now };
  let data: Prisma.NotificationDeliveryUpdateManyMutationInput;
  switch (completion.status) {
    case "accepted":
      data = {
        ...releaseLease,
        status: "accepted",
        resultCode: completion.resultCode,
        providerMessageId: completion.providerMessageId,
        acceptedAt: now,
        completedAt: now,
      };
      break;
    case "failed":
      data = {
        ...releaseLease,
        status: "failed",
        resultCode: completion.resultCode,
        lastErrorCode: completion.lastErrorCode,
        completedAt: now,
      };
      break;
    case "skipped":
      data = { ...releaseLease, status: "skipped", resultCode: completion.resultCode, completedAt: now };
      break;
    case "pending":
      data = {
        ...releaseLease,
        status: "pending",
        nextAttemptAt: completion.nextAttemptAt,
        lastErrorCode: completion.lastErrorCode,
        ...(completion.refundAttempt ? { attempts: { decrement: 1 } } : {}),
      };
      break;
  }
  const result = await prisma.notificationDelivery.updateMany({
    where: { id, leaseToken, status: "in_progress" },
    data,
  });
  return result.count === 1;
};

export const newWorkerId = (): string => `worker-${randomUUID()}`;

const nextWorkSchema = z.object({ at: z.date().nullable(), unplanned: z.boolean() });

/**
 * When there will next be something to do, read from the database only
 * (only work of `eventTypes`: other types never set a timer here):
 * - `unplanned`: an outbox event without notifications (plan now);
 * - `at`: the earliest moment a chain head becomes claimable: a pending
 *   delivery's nextAttemptAt or an in-progress one's lease expiry (also
 *   leases of other processes). Deliveries waiting behind an earlier one of
 *   the same chain do not count: they follow their head.
 * null and false: no unfinished work, so nothing needs a timer.
 */
export const nextWorkAt = async (
  prisma: PrismaClient,
  eventTypes: readonly string[] = HANDLED_EVENT_TYPES,
): Promise<z.output<typeof nextWorkSchema>> => {
  const rows = await prisma.$queryRaw<unknown[]>`
    SELECT
      (SELECT min(CASE WHEN d.status = 'pending' THEN d."nextAttemptAt" ELSE d."leaseExpiresAt" END)
         FROM "NotificationDelivery" d
        WHERE d.status IN ('pending', 'in_progress')
          AND d."eventType" = ANY(${[...eventTypes]}::text[])
          AND NOT EXISTS (
            SELECT 1 FROM "NotificationDelivery" e
            WHERE e."bookingId" = d."bookingId"
              AND e."recipientRole" = d."recipientRole"
              AND e."eventPosition" < d."eventPosition"
              AND e.status IN ('pending', 'in_progress'))) AS at,
      EXISTS (
        SELECT 1 FROM "OutboxEvent" o
        WHERE o.type = ANY(${[...eventTypes]}::text[])
          AND NOT EXISTS (SELECT 1 FROM "NotificationEvent" n WHERE n."eventId" = o.id)) AS unplanned`;
  return nextWorkSchema.parse(rows[0]);
};

/** Whether the outbox already holds a later event of the same booking. */
export const hasNewerEvent = async (
  prisma: PrismaClient,
  { bookingId, position }: { bookingId: string; position: bigint },
): Promise<boolean> => (await prisma.outboxEvent.count({ where: { aggregateId: bookingId, position: { gt: position } } })) > 0;

const acceptedTimeSchema = z.array(z.object({ payload: z.unknown() }));

/**
 * The booking time the studio was last told about: the payload of the latest
 * event before `position` whose studio email the provider accepted. null:
 * the studio has received no email about this booking yet.
 */
export const lastAcceptedStudioPayload = async (
  prisma: PrismaClient,
  { bookingId, position }: { bookingId: string; position: bigint },
): Promise<unknown> => {
  const rows = await prisma.$queryRaw<unknown[]>`
    SELECT o.payload
      FROM "NotificationDelivery" d
      JOIN "OutboxEvent" o ON o.id = d."eventId"
     WHERE d."bookingId" = ${bookingId}::uuid
       AND d."recipientRole" = 'studio'
       AND d.status = 'accepted'
       AND d."eventPosition" < ${position}
     ORDER BY d."eventPosition" DESC
     LIMIT 1`;
  return acceptedTimeSchema.parse(rows)[0]?.payload ?? null;
};
