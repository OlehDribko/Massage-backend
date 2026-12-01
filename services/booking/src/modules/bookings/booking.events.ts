import type { Booking, UserProfile } from "../../generated/prisma/client.js";
import type { Tx } from "../schedule/calendar-transaction.js";

/**
 * Transactional outbox for the Notifications component (emails to the
 * client and the studio, src/notifications). Events are written in the same
 * transaction as the booking change, so an event exists if and only if the
 * change committed. Only this module writes them, always inside the calendar
 * transaction, so `position` follows commit order. Delivery progress lives in
 * the Notifications tables, not here.
 *
 * Contract (schemaVersion 1):
 * - `id`: stable event id (UUID), for deduplication by consumers;
 * - `dedupeKey`: one event per business fact (unique in the database), so a
 *   retried request can never add a second event;
 * - payload: everything an email needs, as of the moment of the change.
 *   Admin recipients are resolved by the consumer (profiles with role admin).
 */
export const BOOKING_EVENT_SCHEMA_VERSION = 1;

export type BookingEventType = "booking.created" | "booking.rescheduled" | "booking.cancelled";

type TimeRange = { startsAt: string; endsAt: string };

export type BookingEventPayloadV1 = {
  bookingId: string;
  status: "confirmed" | "cancelled";
  timeZone: string;
  startsAt: string;
  endsAt: string;
  service: { id: string; name: string; durationMinutes: number; priceCents: number; currency: string };
  client: { profileId: string; name: string | null; email: string | null; phone: string | null };
  /** Who made the change. */
  actor: { profileId: string; role: "client" | "admin" };
  /** booking.rescheduled only: the time before the change. */
  previous: TimeRange | null;
  /** booking.cancelled only. */
  cancellation: { by: "client" | "admin"; at: string; reason: string | null } | null;
};

const payloadOf = (
  booking: Booking,
  priceCents: number,
  client: UserProfile,
  actor: UserProfile,
  timeZone: string,
  previous: TimeRange | null,
): BookingEventPayloadV1 => ({
  bookingId: booking.id,
  status: booking.status,
  timeZone,
  startsAt: booking.startsAt.toISOString(),
  endsAt: booking.endsAt.toISOString(),
  service: {
    id: booking.serviceId,
    name: booking.serviceName,
    durationMinutes: booking.durationMinutes,
    priceCents,
    currency: booking.currency,
  },
  client: { profileId: client.id, name: client.name, email: client.email, phone: client.phoneE164 },
  actor: { profileId: actor.id, role: actor.role },
  previous,
  cancellation:
    booking.status === "cancelled" && booking.cancelledAt !== null && booking.cancelledBy !== null
      ? { by: booking.cancelledBy, at: booking.cancelledAt.toISOString(), reason: booking.cancellationReason }
      : null,
});

export const recordBookingEvent = async (
  tx: Tx,
  event: {
    type: BookingEventType;
    /** Business fact this event stands for; one event per key. */
    dedupeKey: string;
    booking: Booking;
    /**
     * Price of the visit at the moment of the event (catalog/pricing.ts
     * visitPrice: the sale price when a sale covers the start). The email
     * shows it; later changes of sales send no new email.
     */
    priceCents: number;
    client: UserProfile;
    actor: UserProfile;
    timeZone: string;
    occurredAt: Date;
    previous?: TimeRange;
  },
): Promise<void> => {
  await tx.outboxEvent.create({
    data: {
      type: event.type,
      schemaVersion: BOOKING_EVENT_SCHEMA_VERSION,
      aggregateType: "booking",
      aggregateId: event.booking.id,
      dedupeKey: event.dedupeKey,
      payload: payloadOf(event.booking, event.priceCents, event.client, event.actor, event.timeZone, event.previous ?? null),
      occurredAt: event.occurredAt,
    },
  });
};
