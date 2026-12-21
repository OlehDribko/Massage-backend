import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { GiftCard, Prisma, PrismaClient, UserProfile } from "../../../generated/prisma/client.js";
import { AppError } from "../../../shared/errors/app-error.js";
import { idempotencyKeyReused } from "../../../shared/http/idempotency-key.js";
import { serviceNotFound } from "../../catalog/catalog.service.js";
import { daysBetween, localDateTimeOf, localDateToDb } from "../../schedule/zoned-time.js";
import { audiencesFor, GIFT_CARD_EMAIL_EVENT_TYPES, recordIssuedGiftCardEvents, type GiftCardAudience } from "./issued-card.events.js";
import { addMonthsClamped, DEFAULT_VALIDITY_MONTHS, type IssueGiftCardRequest, type ResendGiftCardRequest } from "./issued-card.schema.js";

/**
 * Gift cards issued by the admin (docs/gift-card-requests.md, "Видача
 * карти"). The card is sold outside the site; the admin records it and the
 * system emails it to the giver and the receiver through the outbox (events
 * written in the same transaction). No payment, no code to redeem here.
 */

/** State of one email of a card, from the Notifications component. */
export type GiftCardEmailState = {
  /** pending: queued or being retried (also while emails are off on this server); sent: accepted by the provider; failed: not sent. */
  status: "pending" | "sent" | "failed";
  /** Fixed code of the result when failed (e.g. recipient_not_allowed on staging); otherwise null. */
  reason: string | null;
  /** When the last email for this recipient was requested (issue or resend). */
  requestedAt: string;
};

export type GiftCardEmails = {
  /** null when the giver gets no email of their own (same address as the receiver). */
  sender: GiftCardEmailState | null;
  recipient: GiftCardEmailState | null;
};

export type GiftCardWithEmails = { card: GiftCard; emails: GiftCardEmails };

export const giftCardNotFound = () => new AppError(404, "Gift card not found", { code: "GIFT_CARD_NOT_FOUND" });

const serialTaken = () =>
  new AppError(409, "This gift card number is already used", { code: "GIFT_CARD_SERIAL_TAKEN" });

const invalid = (field: string, message: string) =>
  new AppError(400, "Validation failed", { code: "VALIDATION_FAILED", details: { errors: [{ field: [field], message }] } });

const stateRowSchema = z.array(
  z.object({
    giftCardId: z.string(),
    audience: z.string().nullable(),
    occurredAt: z.date(),
    status: z.string().nullable(),
    resultCode: z.string().nullable(),
  }),
);

/** Fingerprint of a request for Idempotency-Key checks: a hash, so no names or emails are kept with the key. */
const fingerprintOf = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Prisma's unique violation (P2002), recognised without its error classes. */
const isUniqueViolation = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === "P2002";

export type IssuedGiftCardService = ReturnType<typeof createIssuedGiftCardService>;

export const createIssuedGiftCardService = ({
  prisma,
  timeZone,
  now = () => new Date(),
  afterWrite = () => undefined,
}: {
  prisma: PrismaClient;
  timeZone: string;
  now?: () => Date;
  /** Wakes the email sender after a committed write. */
  afterWrite?: () => void;
}) => {
  /** The latest email per card and recipient, from the outbox and its deliveries. */
  const emailsOf = async (cards: GiftCard[]): Promise<Map<string, GiftCardEmails>> => {
    const ids = cards.map((card) => card.id);
    const result = new Map<string, GiftCardEmails>(ids.map((id) => [id, { sender: null, recipient: null }]));
    if (ids.length === 0) {
      return result;
    }
    const rows = stateRowSchema.parse(
      await prisma.$queryRaw<unknown[]>`
        SELECT o."aggregateId"::text AS "giftCardId", o.payload ->> 'audience' AS audience, o."occurredAt",
               d.status::text AS status, d."resultCode"
          FROM "OutboxEvent" o
          LEFT JOIN "NotificationDelivery" d ON d."eventId" = o.id
         WHERE o.type = ANY(${GIFT_CARD_EMAIL_EVENT_TYPES}::text[]) AND o."aggregateId" = ANY(${ids}::uuid[])
         ORDER BY o.position`,
    );
    for (const row of rows) {
      const entry = result.get(row.giftCardId);
      if (entry === undefined || (row.audience !== "sender" && row.audience !== "recipient")) {
        continue;
      }
      const state: GiftCardEmailState =
        row.status === "accepted"
          ? { status: "sent", reason: null, requestedAt: row.occurredAt.toISOString() }
          : row.status === "failed" || row.status === "skipped"
            ? { status: "failed", reason: row.resultCode, requestedAt: row.occurredAt.toISOString() }
            : { status: "pending", reason: null, requestedAt: row.occurredAt.toISOString() };
      // Rows are in commit order: the last one per recipient wins.
      entry[row.audience] = state;
    }
    return result;
  };

  const withEmails = async (cards: GiftCard[]): Promise<GiftCardWithEmails[]> => {
    const emails = await emailsOf(cards);
    return cards.map((card) => ({ card, emails: emails.get(card.id) ?? { sender: null, recipient: null } }));
  };

  const one = async (id: string): Promise<GiftCardWithEmails> => {
    const card = await prisma.giftCard.findUnique({ where: { id } });
    if (card === null) {
      throw giftCardNotFound();
    }
    const [result] = await withEmails([card]);
    if (result === undefined) {
      throw giftCardNotFound();
    }
    return result;
  };

  /** Looks up an earlier write with the same Idempotency-Key: the card id, or null for a new write. */
  const replayOf = async (
    tx: Prisma.TransactionClient | PrismaClient,
    admin: UserProfile,
    key: string,
    operation: "issue" | "resend",
    fingerprint: string,
  ): Promise<string | null> => {
    const previous = await tx.giftCardWriteRequest.findUnique({
      where: { adminProfileId_idempotencyKey: { adminProfileId: admin.id, idempotencyKey: key } },
    });
    if (previous === null) {
      return null;
    }
    if (previous.operation !== operation || previous.requestFingerprint !== fingerprint) {
      throw idempotencyKeyReused();
    }
    return previous.giftCardId;
  };

  /**
   * Issues a card and queues its emails (giver and receiver; one email when
   * both addresses are the same) in one transaction. Idempotent per (admin,
   * Idempotency-Key): a repeat returns the card (changed: false), the same
   * key with another body is 422.
   */
  const issue = async (admin: UserProfile, request: IssueGiftCardRequest, key: string): Promise<{ result: GiftCardWithEmails; changed: boolean }> => {
    const fingerprint = fingerprintOf(request);
    const outcome = await prisma
      .$transaction(async (tx): Promise<{ id: string; changed: boolean }> => {
        const replayed = await replayOf(tx, admin, key, "issue", fingerprint);
        if (replayed !== null) {
          return { id: replayed, changed: false };
        }
        const current = now();
        const today = localDateTimeOf(current, timeZone).date;
        const issuedOn = request.issuedOn ?? today;
        const validUntil = request.validUntil ?? addMonthsClamped(issuedOn, DEFAULT_VALIDITY_MONTHS);
        if (daysBetween(issuedOn, validUntil) < 0) {
          throw invalid("validUntil", "must not be before issuedOn");
        }
        let service: { id: string; name: string; durationMinutes: number } | null = null;
        if (request.kind === "service") {
          const found = await tx.service.findUnique({ where: { id: request.serviceId } });
          if (found === null || found.archivedAt !== null) {
            throw serviceNotFound();
          }
          service = found;
        }
        if (request.giftCardRequestId !== undefined && (await tx.giftCardRequest.count({ where: { id: request.giftCardRequestId } })) === 0) {
          throw invalid("giftCardRequestId", "no such gift card request");
        }
        if ((await tx.giftCard.count({ where: { serialKey: request.serialNumber.toLowerCase() } })) > 0) {
          throw serialTaken();
        }
        const card = await tx.giftCard.create({
          data: {
            serialNumber: request.serialNumber,
            serialKey: request.serialNumber.toLowerCase(),
            kind: request.kind,
            serviceId: service?.id ?? null,
            serviceName: service?.name ?? null,
            durationMinutes: service?.durationMinutes ?? (request.kind === "abonnement" ? request.abonnement.durationMinutes : null),
            amountCents: request.kind === "amount" ? request.amountCents : null,
            abonnementName: request.kind === "abonnement" ? request.abonnement.name : null,
            sessions: request.kind === "abonnement" ? request.abonnement.sessions : null,
            senderFirstName: request.sender?.firstName ?? null,
            senderLastName: request.sender?.lastName ?? null,
            senderEmail: request.sender?.email ?? null,
            recipientFirstName: request.recipient.firstName,
            recipientLastName: request.recipient.lastName,
            recipientEmail: request.recipient.email,
            issuedOn: localDateToDb(issuedOn),
            validUntil: localDateToDb(validUntil),
            giftCardRequestId: request.giftCardRequestId ?? null,
            createdByProfileId: admin.id,
            createdAt: current,
          },
        });
        await recordIssuedGiftCardEvents(tx, card, { audiences: audiencesFor(card, "both"), reason: "issued", key: "issue", at: current });
        await tx.giftCardWriteRequest.create({
          data: { adminProfileId: admin.id, idempotencyKey: key, operation: "issue", requestFingerprint: fingerprint, giftCardId: card.id, createdAt: current },
        });
        return { id: card.id, changed: true };
      })
      .catch(async (error: unknown): Promise<{ id: string; changed: boolean }> => {
        if (!isUniqueViolation(error)) {
          throw error;
        }
        // The same request twice at once: the other one committed it.
        const replayed = await replayOf(prisma, admin, key, "issue", fingerprint);
        if (replayed !== null) {
          return { id: replayed, changed: false };
        }
        // Another card took the number meanwhile: the unique key decides.
        throw serialTaken();
      });
    if (outcome.changed) {
      afterWrite();
    }
    return { result: await one(outcome.id), changed: outcome.changed };
  };

  /** Queues the card's email(s) again; idempotent per Idempotency-Key like issue. */
  const resend = async (admin: UserProfile, id: string, request: ResendGiftCardRequest, key: string): Promise<{ result: GiftCardWithEmails; changed: boolean }> => {
    const fingerprint = fingerprintOf([id, request.to]);
    const changed = await prisma.$transaction(async (tx): Promise<boolean> => {
      const replayed = await replayOf(tx, admin, key, "resend", fingerprint);
      if (replayed !== null) {
        return false;
      }
      const card = await tx.giftCard.findUnique({ where: { id } });
      if (card === null) {
        throw giftCardNotFound();
      }
      if (card.personalDataErasedAt !== null) {
        throw new AppError(409, "The names and emails of this card were erased (retention period): it cannot be emailed", {
          code: "GIFT_CARD_DATA_ERASED",
        });
      }
      if (request.to === "sender" && card.senderEmail === null) {
        throw new AppError(409, "No email address was given for the giver of this card", { code: "GIFT_CARD_SENDER_EMAIL_MISSING" });
      }
      if (request.to === "recipient" && card.recipientEmail === null) {
        throw new AppError(409, "No email address was given for the receiver of this card", { code: "GIFT_CARD_RECIPIENT_EMAIL_MISSING" });
      }
      const current = now();
      // "both" with one address only: that person only.
      const audiences: GiftCardAudience[] = audiencesFor(card, request.to);
      await recordIssuedGiftCardEvents(tx, card, { audiences, reason: "resent", key: `resend:${randomUUID()}`, at: current });
      await tx.giftCardWriteRequest.create({
        data: { adminProfileId: admin.id, idempotencyKey: key, operation: "resend", requestFingerprint: fingerprint, giftCardId: card.id, createdAt: current },
      });
      return true;
    });
    if (changed) {
      afterWrite();
    }
    return { result: await one(id), changed };
  };

  /** Newest first, paginated like gift card requests. */
  const list = async ({ page, pageSize }: { page: number; pageSize: number }): Promise<{ total: number; items: GiftCardWithEmails[] }> => {
    const [total, cards] = await prisma.$transaction([
      prisma.giftCard.count(),
      prisma.giftCard.findMany({ orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize }),
    ]);
    return { total, items: await withEmails(cards) };
  };

  return { issue, resend, list, get: one };
};
