import type { AdminNotificationStatus, ClientNotificationStatus } from "../../notifications/status.js";
import type { BookingRules } from "../schedule/booking-rules.js";
import { storedBookingPrice } from "../catalog/pricing.js";
import type { WorkingTime } from "../schedule/working-time.js";
import { adminCancellationAllowed, clientChangeAllowed, clientChangeDeadline, phaseOf, type BookingPhase } from "./booking.rules.js";
import type { BookingWithClient } from "./booking.service.js";

type TimeRange = { startsAt: string; endsAt: string };

export type BookingHistoryEntry =
  | { type: "created"; at: string }
  | { type: "rescheduled"; at: string; from: TimeRange; to: TimeRange }
  | { type: "cancelled"; at: string; by: "client" | "admin" };

type BookingViewBase = {
  id: string;
  status: "confirmed" | "cancelled";
  /** Derived from the server clock. */
  phase: BookingPhase;
  timeZone: string;
  startsAt: string;
  endsAt: string;
  /**
   * Snapshot taken when the booking was created; never changed afterwards
   * (rescheduling, changes of sales or of the catalogue). priceCents is what
   * the visit costs: the sale price when a seasonal sale covered its start
   * at booking time (then salePriceCents = priceCents and regularPriceCents
   * is the crossed-out price), otherwise the regular price.
   */
  service: {
    id: string;
    name: string;
    durationMinutes: number;
    priceCents: number;
    regularPriceCents: number;
    /** The sale price applied to this visit, or null. */
    salePriceCents: number | null;
    currency: string;
  };
  /** Paid at the studio; there is no online payment. */
  payment: "on_site";
  cancellation: { by: "client" | "admin"; at: string; reason: string | null } | null;
  /** UI hints only; the server re-checks on every request. */
  allowedActions: { reschedule: boolean; cancel: boolean };
  history: BookingHistoryEntry[];
  createdAt: string;
};

export type ClientBookingView = BookingViewBase & {
  /**
   * Time limits of the client's own actions (ISO, UTC):
   * - rescheduleUntil and cancelUntil: the same moment, INCLUSIVE (the
   *   action is possible while now <= it): the last moment at which the
   *   current start could still be booked as a new one (two working hours,
   *   BookingRules minLeadWorkingMinutes, current schedule).
   *   clientChangeDeadline computes it once for both.
   * Both null for a cancelled booking. Informational: allowedActions and the server
   * decide.
   */
  deadlines: { rescheduleUntil: string | null; cancelUntil: string | null };
  /**
   * The client's own email about the latest change of this booking. Separate
   * from `status`: a failed email never changes the booking. null when
   * booking emails are off on this server.
   */
  notification: ClientNotificationStatus | null;
};

export type AdminBookingView = BookingViewBase & {
  /**
   * Contacts from the snapshot taken when the booking was created (not the
   * current profile); null after the retention purge of a deleted account.
   * deleted: the client has deleted their account.
   */
  client: { profileId: string; name: string | null; email: string | null; phone: string | null; deleted: boolean };
  /** Client and studio results for every change of the booking, oldest first; empty when emails are off. */
  notifications: AdminNotificationStatus[];
};

/** Base view with the admin's cancel rule; the client view sets both actions by the client's limit (the admin never reschedules). */
const toBaseView = (booking: BookingWithClient, now: Date, rules: BookingRules): BookingViewBase => {
  const price = storedBookingPrice(booking);
  const active = booking.status === "confirmed";
  const history: BookingHistoryEntry[] = [
    { type: "created", at: booking.createdAt.toISOString() },
    ...booking.timeChanges.map(
      (change): BookingHistoryEntry => ({
        type: "rescheduled",
        at: change.changedAt.toISOString(),
        from: { startsAt: change.previousStartsAt.toISOString(), endsAt: change.previousEndsAt.toISOString() },
        to: { startsAt: change.newStartsAt.toISOString(), endsAt: change.newEndsAt.toISOString() },
      }),
    ),
  ];
  if (booking.cancelledAt !== null && booking.cancelledBy !== null) {
    history.push({ type: "cancelled", at: booking.cancelledAt.toISOString(), by: booking.cancelledBy });
  }

  return {
    id: booking.id,
    status: booking.status,
    phase: phaseOf(booking, now),
    timeZone: rules.timeZone,
    startsAt: booking.startsAt.toISOString(),
    endsAt: booking.endsAt.toISOString(),
    service: {
      id: booking.serviceId,
      name: booking.serviceName,
      durationMinutes: booking.durationMinutes,
      priceCents: price.priceCents,
      regularPriceCents: price.regularPriceCents,
      salePriceCents: price.salePriceCents,
      currency: booking.currency,
    },
    payment: "on_site",
    cancellation:
      booking.cancelledAt !== null && booking.cancelledBy !== null
        ? { by: booking.cancelledBy, at: booking.cancelledAt.toISOString(), reason: booking.cancellationReason }
        : null,
    allowedActions: {
      reschedule: false,
      cancel: active && adminCancellationAllowed(booking.startsAt, now),
    },
    history,
    createdAt: booking.createdAt.toISOString(),
  };
};

/**
 * `working` must cover rescheduleRange(now, [startsAt of the confirmed
 * bookings shown]); null only when no confirmed booking is shown.
 */
export const toClientBookingView = (
  booking: BookingWithClient,
  now: Date,
  rules: BookingRules,
  working: WorkingTime | null,
  notification: ClientNotificationStatus | null = null,
): ClientBookingView => {
  const base = toBaseView(booking, now, rules);
  if (booking.status === "cancelled") {
    return { ...base, deadlines: { rescheduleUntil: null, cancelUntil: null }, notification };
  }
  if (working === null) {
    throw new Error("working time is required for a confirmed booking");
  }
  // One limit for both of the client's actions.
  const until = clientChangeDeadline(booking.startsAt, rules, working).toISOString();
  const allowed = clientChangeAllowed(booking.startsAt, now, rules, working);
  return {
    ...base,
    allowedActions: { reschedule: allowed, cancel: allowed },
    deadlines: { rescheduleUntil: until, cancelUntil: until },
    notification,
  };
};

/**
 * Contacts shown to the admin: the booking's snapshot. A booking without any
 * snapshot value was created by an API version from before snapshots (during
 * a rollback); it shows the profile, which is empty once deleted.
 */
const clientContacts = (booking: BookingWithClient): { name: string | null; email: string | null; phone: string | null } =>
  booking.clientName === null && booking.clientEmail === null && booking.clientPhoneE164 === null && booking.client.deletedAt === null
    ? { name: booking.client.name, email: booking.client.email, phone: booking.client.phoneE164 }
    : { name: booking.clientName, email: booking.clientEmail, phone: booking.clientPhoneE164 };

export const toAdminBookingView = (
  booking: BookingWithClient,
  now: Date,
  rules: BookingRules,
  notifications: AdminNotificationStatus[] = [],
): AdminBookingView => ({
  ...toBaseView(booking, now, rules),
  // The client's own reschedule rights are not the admin's actions.
  allowedActions: { reschedule: false, cancel: booking.status === "confirmed" && adminCancellationAllowed(booking.startsAt, now) },
  client: { profileId: booking.client.id, ...clientContacts(booking), deleted: booking.client.deletedAt !== null },
  notifications,
});
