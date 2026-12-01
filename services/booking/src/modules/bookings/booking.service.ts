import type { Booking, BookingTimeChange, Prisma, PrismaClient, UserProfile } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import { idempotencyKeyReused } from "../../shared/http/idempotency-key.js";
import { bookingReadiness, canCancelAppointment, canRescheduleAppointment } from "../access/policies.js";
import { serviceNotFound } from "../catalog/catalog.service.js";
import { accountDeleted } from "../profiles/deleted-identity.js";
import { visitPrice, type SalePeriod } from "../catalog/pricing.js";
import { loadSales } from "../catalog/service-sale.service.js";
import { checkStart, loadWorkingTime, type UnavailableReason } from "../schedule/availability.js";
import type { WorkingTime } from "../schedule/working-time.js";
import type { BookingRules } from "../schedule/booking-rules.js";
import { postgresErrorCode, type CalendarTransaction, type Tx } from "../schedule/calendar-transaction.js";
import { addDays, localDateTimeToInstant, minutesToMs, type LocalDate } from "../schedule/zoned-time.js";
import { recordBookingEvent } from "./booking.events.js";
import { cancellationAllowed, rescheduleAllowed, rescheduleRange } from "./booking.rules.js";
import type { CreateBookingRequest } from "./booking.schema.js";

export type BookingWithHistory = Booking & { timeChanges: BookingTimeChange[] };
export type BookingWithClient = BookingWithHistory & { client: UserProfile };

const bookingNotFound = () => new AppError(404, "Booking not found", { code: "BOOKING_NOT_FOUND" });

const slotUnavailable = (reason: UnavailableReason) =>
  new AppError(409, "The requested time is not available", { code: "SLOT_UNAVAILABLE", details: { reason } });

const notActive = () =>
  new AppError(409, "The booking is cancelled", { code: "BOOKING_NOT_ACTIVE" });

/** Outcome of a write; `changed: false` = repeated request, nothing done, no new event. */
export type WriteResult = { booking: BookingWithClient; changed: boolean };

export type BookingService = ReturnType<typeof createBookingService>;

/**
 * Bookings. Every write runs in the calendar transaction (one PostgreSQL
 * advisory lock for all processes): availability is checked and the change
 * written atomically, and the outbox event is written in the same
 * transaction. Price, duration and end are always computed here from the
 * service, never taken from the request.
 */
export const createBookingService = ({
  prisma,
  calendar,
  rules,
  now,
}: {
  prisma: PrismaClient;
  calendar: CalendarTransaction;
  rules: BookingRules;
  now: () => Date;
}) => {
  const withHistory = {
    timeChanges: { orderBy: { changedAt: "asc" } },
    client: true,
  } satisfies Prisma.BookingInclude;

  const load = (db: Tx, id: string): Promise<BookingWithClient | null> =>
    db.booking.findUnique({ where: { id }, include: withHistory });

  /** The caller's own booking; someone else's is reported as not found. */
  const loadOwn = async (db: Tx, actor: UserProfile, id: string): Promise<BookingWithClient> => {
    const booking = await load(db, id);
    if (booking === null || booking.clientProfileId !== actor.id) {
      throw bookingNotFound();
    }
    return booking;
  };

  const occupiedUntil = (endsAt: Date): Date => new Date(endsAt.getTime() + minutesToMs(rules.breakMinutes));

  /** Price of the booking's visit now (the sale covering its start, if any). */
  const visitPriceIn = async (db: Tx, booking: Booking): Promise<number> =>
    visitPrice(booking, await loadSales(db, { serviceIds: [booking.serviceId], from: booking.startsAt, to: new Date(booking.startsAt.getTime() + 1) })).priceCents;

  /** The overlap constraint fired: only possible if a writer bypassed the lock. */
  const mapOverlap = (error: unknown): never => {
    if (postgresErrorCode(error) === "23P01") {
      throw slotUnavailable("taken");
    }
    throw error;
  };

  /**
   * Creates a confirmed booking. Idempotent per (client, Idempotency-Key):
   * a repeat with the same key and the same request returns the booking it
   * created (changed: false) without a second booking or event; the same key
   * with a different request is refused.
   */
  const create = (
    client: UserProfile,
    request: CreateBookingRequest,
    idempotencyKey: string,
  ): Promise<WriteResult> => {
    const fingerprint = `${request.serviceId}|${request.startsAt.toISOString()}`;
    return calendar(async (tx) => {
      const previous = await tx.booking.findUnique({
        where: { clientProfileId_idempotencyKey: { clientProfileId: client.id, idempotencyKey } },
        include: withHistory,
      });
      if (previous !== null) {
        if (previous.requestFingerprint !== fingerprint) {
          throw idempotencyKeyReused();
        }
        return { booking: previous, changed: false };
      }

      // The client's profile as of now, locked against a concurrent account
      // deletion (DELETE /api/me locks it FOR UPDATE): either the deletion
      // waits and then sees this booking, or this waits and sees the deleted
      // profile. FOR KEY SHARE does not block profile edits (name, phone).
      await tx.$queryRaw<unknown[]>`SELECT 1 AS locked FROM "UserProfile" WHERE id = ${client.id}::uuid FOR KEY SHARE`;
      const profile = await tx.userProfile.findUnique({ where: { id: client.id } });
      if (profile === null || profile.deletedAt !== null) {
        throw accountDeleted();
      }
      const readiness = bookingReadiness(profile);
      if (!readiness.ready) {
        throw new AppError(403, "Profile is not ready for booking", {
          code: "BOOKING_NOT_READY",
          details: { blockers: readiness.blockers },
        });
      }

      const service = await tx.service.findUnique({ where: { id: request.serviceId } });
      if (service === null) {
        throw serviceNotFound();
      }
      if (service.archivedAt !== null) {
        throw new AppError(409, "This service is no longer available for booking", { code: "SERVICE_NOT_BOOKABLE" });
      }

      const current = now();
      const check = await checkStart(tx, {
        startsAt: request.startsAt,
        durationMinutes: service.durationMinutes,
        now: current,
        rules,
      });
      if (!check.ok) {
        throw slotUnavailable(check.reason);
      }

      const endsAt = new Date(request.startsAt.getTime() + minutesToMs(service.durationMinutes));
      const created = await tx.booking
        .create({
          data: {
            clientProfileId: client.id,
            serviceId: service.id,
            serviceName: service.name,
            durationMinutes: service.durationMinutes,
            // The regular price as of now (snapshot, like name and duration),
            // never from the request. What the visit costs also depends on
            // the seasonal sale covering its start (catalog/pricing.ts), read
            // when shown: rescheduling or a change of the sale changes it.
            priceCents: service.priceCents,
            currency: service.currency,
            startsAt: request.startsAt,
            endsAt,
            blockedUntil: occupiedUntil(endsAt),
            idempotencyKey,
            requestFingerprint: fingerprint,
            // Contacts as of the booking, like the service snapshot: never
            // changed afterwards (rescheduling, cancelling, profile edits,
            // account deletion); only the retention purge clears them.
            clientName: profile.name,
            clientEmail: profile.email,
            clientPhoneE164: profile.phoneE164,
            createdAt: current,
          },
          include: withHistory,
        })
        .catch(mapOverlap);

      await recordBookingEvent(tx, {
        type: "booking.created",
        dedupeKey: `booking.created:${created.id}`,
        booking: created,
        priceCents: await visitPriceIn(tx, created),
        client: profile,
        actor: profile,
        timeZone: rules.timeZone,
        occurredAt: current,
      });
      return { booking: created, changed: true };
    });
  };

  /**
   * Moves the caller's own active booking to a new start, keeping its
   * service, agreed price and duration. Atomic: if the new time is not
   * available the booking stays as it was. Repeating a successful request
   * (the booking already starts at the requested time) changes nothing.
   */
  const reschedule = (client: UserProfile, id: string, startsAt: Date): Promise<WriteResult> =>
    calendar(async (tx) => {
      const booking = await loadOwn(tx, client, id);
      if (!canRescheduleAppointment(client, booking)) {
        throw bookingNotFound();
      }
      if (booking.status !== "confirmed") {
        throw notActive();
      }
      if (booking.startsAt.getTime() === startsAt.getTime()) {
        return { booking, changed: false };
      }
      const current = now();
      const working = await loadWorkingTime(tx, { ...rescheduleRange(current, [booking.startsAt], rules), timeZone: rules.timeZone });
      if (!rescheduleAllowed(booking.startsAt, current, rules, working)) {
        throw new AppError(409, "A booking can be moved only while at least 2 working hours remain before it", {
          code: "RESCHEDULE_WINDOW_CLOSED",
        });
      }
      const check = await checkStart(tx, {
        startsAt,
        durationMinutes: booking.durationMinutes,
        excludeBookingId: booking.id,
        now: current,
        rules,
      });
      if (!check.ok) {
        throw slotUnavailable(check.reason);
      }

      const endsAt = new Date(startsAt.getTime() + minutesToMs(booking.durationMinutes));
      const change = await tx.bookingTimeChange.create({
        data: {
          bookingId: booking.id,
          previousStartsAt: booking.startsAt,
          previousEndsAt: booking.endsAt,
          newStartsAt: startsAt,
          newEndsAt: endsAt,
          changedByProfileId: client.id,
          changedAt: current,
        },
      });
      const updated = await tx.booking
        .update({
          where: { id: booking.id },
          data: { startsAt, endsAt, blockedUntil: occupiedUntil(endsAt) },
          include: withHistory,
        })
        .catch(mapOverlap);

      await recordBookingEvent(tx, {
        type: "booking.rescheduled",
        dedupeKey: `booking.rescheduled:${change.id}`,
        booking: updated,
        priceCents: await visitPriceIn(tx, updated),
        client: updated.client,
        actor: client,
        timeZone: rules.timeZone,
        occurredAt: current,
        previous: { startsAt: booking.startsAt.toISOString(), endsAt: booking.endsAt.toISOString() },
      });
      return { booking: updated, changed: true };
    });

  const cancel = async (
    actor: UserProfile,
    booking: BookingWithClient,
    tx: Tx,
    by: "client" | "admin",
    reason: string | null,
  ): Promise<WriteResult> => {
    // Already cancelled (by anyone): a repeat changes nothing and adds no event.
    if (booking.status === "cancelled") {
      return { booking, changed: false };
    }
    const current = now();
    if (!cancellationAllowed(booking.startsAt, current)) {
      throw new AppError(409, "A booking can be cancelled only before it starts", {
        code: "CANCELLATION_WINDOW_CLOSED",
      });
    }
    const updated = await tx.booking.update({
      where: { id: booking.id },
      data: {
        status: "cancelled",
        cancelledAt: current,
        cancelledBy: by,
        cancelledByProfileId: actor.id,
        cancellationReason: reason,
      },
      include: withHistory,
    });
    await recordBookingEvent(tx, {
      type: "booking.cancelled",
      dedupeKey: `booking.cancelled:${booking.id}`,
      booking: updated,
      priceCents: await visitPriceIn(tx, updated),
      client: updated.client,
      actor,
      timeZone: rules.timeZone,
      occurredAt: current,
    });
    return { booking: updated, changed: true };
  };

  /** The client cancels their own booking, any time before it starts. */
  const cancelOwn = (client: UserProfile, id: string): Promise<WriteResult> =>
    calendar(async (tx) => {
      const booking = await loadOwn(tx, client, id);
      if (!canCancelAppointment(client, booking)) {
        throw bookingNotFound();
      }
      return cancel(client, booking, tx, "client", null);
    });

  /** An admin cancels a future booking; the reason is optional. */
  const cancelByAdmin = (admin: UserProfile, id: string, reason: string | null): Promise<WriteResult> =>
    calendar(async (tx) => {
      const booking = await load(tx, id);
      if (booking === null || !canCancelAppointment(admin, booking)) {
        throw bookingNotFound();
      }
      return cancel(admin, booking, tx, "admin", reason);
    });

  const listOwn = (client: UserProfile): Promise<BookingWithClient[]> =>
    prisma.booking.findMany({
      where: { clientProfileId: client.id },
      include: withHistory,
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    });

  const getOwn = (client: UserProfile, id: string): Promise<BookingWithClient> => loadOwn(prisma, client, id);

  /** Admin: bookings starting on a local date (all statuses). */
  /** Bookings starting on any local date of from–to (inclusive), studio time zone, all statuses. */
  const listForRange = ({ from, to }: { from: LocalDate; to: LocalDate }): Promise<BookingWithClient[]> =>
    prisma.booking.findMany({
      where: {
        startsAt: {
          gte: localDateTimeToInstant(from, 0, rules.timeZone),
          lt: localDateTimeToInstant(addDays(to, 1), 0, rules.timeZone),
        },
      },
      include: withHistory,
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    });

  const getAny = async (id: string): Promise<BookingWithClient> => {
    const booking = await load(prisma, id);
    if (booking === null) {
      throw bookingNotFound();
    }
    return booking;
  };

  /**
   * Working time for the client views of `list` (deadlines and the
   * reschedule hint), one set of queries for the whole list; null when no
   * booking in it is confirmed.
   */
  const workingTimeFor = async (list: BookingWithClient[]): Promise<WorkingTime | null> => {
    const confirmed = list.filter((booking) => booking.status === "confirmed").map((booking) => booking.startsAt);
    if (confirmed.length === 0) {
      return null;
    }
    return loadWorkingTime(prisma, { ...rescheduleRange(now(), confirmed, rules), timeZone: rules.timeZone });
  };

  /** Sales covering the starts of `list` (one query), for the visit prices in views. */
  const salesFor = async (list: BookingWithClient[]): Promise<SalePeriod[]> => {
    if (list.length === 0) {
      return [];
    }
    const starts = list.map((booking) => booking.startsAt.getTime());
    return loadSales(prisma, {
      serviceIds: [...new Set(list.map((booking) => booking.serviceId))],
      from: new Date(Math.min(...starts)),
      to: new Date(Math.max(...starts) + 1),
    });
  };

  return { create, reschedule, cancelOwn, cancelByAdmin, listOwn, getOwn, listForRange, getAny, workingTimeFor, salesFor };
};
