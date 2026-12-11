import type { Prisma, PrismaClient, Service, ServiceSale, UserProfile } from "../../generated/prisma/client.js";
import { classifyTransactionFailure, isRetryableTransactionFailure } from "../../shared/database/transaction-failure.js";
import { AppError } from "../../shared/errors/app-error.js";
import { idempotencyKeyReused } from "../../shared/http/idempotency-key.js";
import { addDays, daysBetween, localDateTimeOf, localDateTimeToInstant, type LocalDate } from "../schedule/zoned-time.js";
import type { CreateSalesRequest, UpdateSaleRequest } from "./service-sale.schema.js";

/**
 * Seasonal sales of services (admin): a lower price of one service for a
 * period of local dates (docs/booking.md, "Ціни й сезонні акції").
 *
 * Every write runs in one transaction that first locks the rows of the
 * services concerned (FOR UPDATE, in id order): two writers of the same
 * service wait for each other, so the check "at most one sale of a service
 * at any moment" and the write are atomic. Bookings do not take these locks:
 * a booking reads the sales existing when it is created and stores its price
 * (catalog/pricing.ts); later changes of sales never touch it.
 *
 * Owner's rules (2026-12-01): a sale starts today (Paris) or later; a sale
 * that has started cannot be changed, only ended (POST /:id/end); a sale
 * that has not started can be changed or deleted.
 *
 * A sale whose first date is today starts when it is written, not at 00:00
 * (saleStartingNoEarlierThan): the part of the day already gone cannot be
 * booked, so a sale ended early today does not block a new one from today,
 * and stored periods of a service never overlap.
 */

export type SaleStatus = "scheduled" | "active" | "finished";

/** A period of local dates (inclusive) as instants: 00:00 of the first date to 24:00 (the next 00:00) of the last. */
export const salePeriodOf = (startsOn: LocalDate, endsOn: LocalDate, timeZone: string): { startsAt: Date; endsAt: Date } => ({
  startsAt: localDateTimeToInstant(startsOn, 0, timeZone),
  endsAt: localDateTimeToInstant(addDays(endsOn, 1), 0, timeZone),
});

/**
 * The period of a sale written at `now`: salePeriodOf, with the start moved
 * to `now` when 00:00 of the first date has passed (a sale from today).
 * Prices of slots still to come are the same; the overlap check and the
 * stored period then cover only the part of the day not yet gone.
 */
export const saleStartingNoEarlierThan = (
  startsOn: LocalDate,
  endsOn: LocalDate,
  timeZone: string,
  now: Date,
): { startsAt: Date; endsAt: Date } => {
  const period = salePeriodOf(startsOn, endsOn, timeZone);
  return period.startsAt.getTime() < now.getTime() ? { startsAt: now, endsAt: period.endsAt } : period;
};

/** Local dates of a sale: the date of its start and the date of its last moment. */
export const saleDatesOf = (sale: { startsAt: Date; endsAt: Date }, timeZone: string): { startsOn: LocalDate; endsOn: LocalDate } => ({
  startsOn: localDateTimeOf(sale.startsAt, timeZone).date,
  endsOn: localDateTimeOf(new Date(sale.endsAt.getTime() - 1), timeZone).date,
});

export const saleStatus = (sale: { startsAt: Date; endsAt: Date }, now: Date): SaleStatus => {
  if (now.getTime() < sale.startsAt.getTime()) {
    return "scheduled";
  }
  return now.getTime() < sale.endsAt.getTime() ? "active" : "finished";
};

export type SaleWriteResult = { sale: ServiceSale; changed: boolean };

export const saleNotFound = () => new AppError(404, "Sale not found", { code: "SALE_NOT_FOUND" });

type FieldError = { field: (string | number)[]; message: string };

const invalid = (errors: FieldError[]) => new AppError(400, "Validation failed", { code: "VALIDATION_FAILED", details: { errors } });

const busy = (cause: unknown) =>
  new AppError(503, "The catalogue is busy; retry shortly", { code: "SALE_BUSY", details: { retryAfterSeconds: 2 }, cause });

/** Row lock waits at most this long (Neon may be waking up). */
const LOCK_TIMEOUT_MS = 5_000;

export type SaleConflict = {
  /** Index of the item in the batch (POST); null for a change of one sale (PATCH). */
  itemIndex: number | null;
  serviceId: string;
  serviceName: string;
  /** The existing sale of the service whose period overlaps. */
  sale: { id: string; salePriceCents: number; startsOn: LocalDate; endsOn: LocalDate; startsAt: string; endsAt: string };
};

export type ServiceSaleService = ReturnType<typeof createServiceSaleService>;

export const createServiceSaleService = ({
  prisma,
  timeZone,
  now,
}: {
  prisma: PrismaClient;
  timeZone: string;
  now: () => Date;
}) => {
  const transaction = async <T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> => {
    try {
      return await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT set_config('lock_timeout', ${`${String(LOCK_TIMEOUT_MS)}ms`}, true)`;
          return work(tx);
        },
        { maxWait: LOCK_TIMEOUT_MS, timeout: 3 * LOCK_TIMEOUT_MS },
      );
    } catch (error) {
      if (isRetryableTransactionFailure(classifyTransactionFailure(error))) {
        throw busy(error);
      }
      throw error;
    }
  };

  /** Locks the services (in id order, so two writers never deadlock) and returns them by id. */
  const lockServices = async (tx: Prisma.TransactionClient, ids: string[]): Promise<Map<string, Service>> => {
    const sorted = [...new Set(ids)].sort();
    for (const id of sorted) {
      await tx.$queryRaw<unknown[]>`SELECT 1 AS locked FROM "Service" WHERE id = ${id}::uuid FOR UPDATE`;
    }
    const services = await tx.service.findMany({ where: { id: { in: sorted } } });
    return new Map(services.map((service) => [service.id, service]));
  };

  /** Checks of the dates shared by create and change: the start today (Paris) or later, the end not before the start. */
  const dateErrors = (startsOn: LocalDate, endsOn: LocalDate, current: Date): FieldError[] => {
    const today = localDateTimeOf(current, timeZone).date;
    const errors: FieldError[] = [];
    if (daysBetween(today, startsOn) < 0) {
      errors.push({ field: ["startsOn"], message: `must be today (${today}) or later` });
    }
    if (daysBetween(startsOn, endsOn) < 0) {
      errors.push({ field: ["endsOn"], message: "must not be before startsOn" });
    }
    return errors;
  };

  const alreadyStarted = (sale: ServiceSale, current: Date) =>
    new AppError(409, "This sale has already started: it can only be ended", {
      code: "SALE_ALREADY_STARTED",
      details: { saleStatus: saleStatus(sale, current) },
    });

  const priceErrors = (service: Service | undefined, salePriceCents: number, path: (string | number)[]): FieldError[] => {
    if (service === undefined) {
      return [{ field: [...path, "serviceId"], message: "no such service" }];
    }
    if (service.archivedAt !== null) {
      return [{ field: [...path, "serviceId"], message: "the service is archived" }];
    }
    if (salePriceCents >= service.priceCents) {
      return [{ field: [...path, "salePriceCents"], message: `must be below the regular price (${String(service.priceCents)} cents)` }];
    }
    return [];
  };

  const conflictView = (sale: ServiceSale) => ({
    id: sale.id,
    salePriceCents: sale.salePriceCents,
    ...saleDatesOf(sale, timeZone),
    startsAt: sale.startsAt.toISOString(),
    endsAt: sale.endsAt.toISOString(),
  });

  const overlapping = (tx: Prisma.TransactionClient, serviceIds: string[], period: { startsAt: Date; endsAt: Date }, excludeId?: string) =>
    tx.serviceSale.findMany({
      where: {
        serviceId: { in: serviceIds },
        startsAt: { lt: period.endsAt },
        endsAt: { gt: period.startsAt },
        ...(excludeId === undefined ? {} : { id: { not: excludeId } }),
      },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    });

  const refuseOverlaps = (conflicts: SaleConflict[]): void => {
    if (conflicts.length > 0) {
      throw new AppError(409, "A service already has a sale in this period", { code: "SALE_OVERLAP", details: { saleConflicts: conflicts } });
    }
  };

  /**
   * Creates the same period for several services, all or nothing. Idempotent
   * per (admin, Idempotency-Key): a repeat with the same body returns the
   * sales created then that still exist (changed: false); the same key with
   * another body is 422 IDEMPOTENCY_KEY_REUSED.
   */
  const createBatch = (admin: UserProfile, request: CreateSalesRequest, idempotencyKey: string): Promise<{ sales: ServiceSale[]; changed: boolean }> => {
    const fingerprint = JSON.stringify([request.startsOn, request.endsOn, request.items.map((item) => [item.serviceId, item.salePriceCents])]);
    return transaction(async (tx) => {
      const previous = await tx.serviceSaleRequest.findUnique({
        where: { adminProfileId_idempotencyKey: { adminProfileId: admin.id, idempotencyKey } },
      });
      if (previous !== null) {
        if (previous.requestFingerprint !== fingerprint) {
          throw idempotencyKeyReused();
        }
        const sales = await tx.serviceSale.findMany({ where: { id: { in: previous.saleIds } } });
        const order = new Map(previous.saleIds.map((id, index) => [id, index]));
        return { sales: sales.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)), changed: false };
      }

      const services = await lockServices(tx, request.items.map((item) => item.serviceId));
      // One moment for the whole write: the date checks, the period and the timestamps.
      const current = now();
      const errors = [
        ...dateErrors(request.startsOn, request.endsOn, current),
        ...request.items.flatMap((item, index) => priceErrors(services.get(item.serviceId), item.salePriceCents, ["items", index])),
      ];
      if (errors.length > 0) {
        throw invalid(errors);
      }

      const period = saleStartingNoEarlierThan(request.startsOn, request.endsOn, timeZone, current);
      const existing = await overlapping(tx, request.items.map((item) => item.serviceId), period);
      refuseOverlaps(
        existing.map((sale) => ({
          itemIndex: request.items.findIndex((item) => item.serviceId === sale.serviceId),
          serviceId: sale.serviceId,
          serviceName: services.get(sale.serviceId)?.name ?? "",
          sale: conflictView(sale),
        })),
      );

      const sales: ServiceSale[] = [];
      for (const item of request.items) {
        sales.push(
          await tx.serviceSale.create({
            data: {
              serviceId: item.serviceId,
              salePriceCents: item.salePriceCents,
              ...period,
              createdByProfileId: admin.id,
              updatedByProfileId: admin.id,
              createdAt: current,
              updatedAt: current,
            },
          }),
        );
      }
      await tx.serviceSaleRequest.create({
        data: {
          adminProfileId: admin.id,
          idempotencyKey,
          requestFingerprint: fingerprint,
          saleIds: sales.map((sale) => sale.id),
          createdAt: current,
        },
      });
      return { sales, changed: true };
    });
  };

  /** Loads a sale and locks its service; 404 when there is none. */
  const lockSale = async (tx: Prisma.TransactionClient, id: string): Promise<{ sale: ServiceSale; service: Service }> => {
    const found = await tx.serviceSale.findUnique({ where: { id }, select: { serviceId: true } });
    if (found === null) {
      throw saleNotFound();
    }
    const service = (await lockServices(tx, [found.serviceId])).get(found.serviceId);
    // Read again under the lock: a concurrent writer may have changed or deleted it.
    const sale = await tx.serviceSale.findUnique({ where: { id } });
    if (sale === null || service === undefined) {
      throw saleNotFound();
    }
    return { sale, service };
  };

  /**
   * Changes the price and/or the dates of a sale that has not started yet
   * (409 SALE_ALREADY_STARTED otherwise), with the checks of a new sale on
   * the result (dates, price below the regular price, service not archived,
   * no overlap with another sale of the service). Dates not given keep the
   * current bounds. Existing bookings keep their price. Repeating a request
   * changes nothing (changed: false).
   */
  const update = (admin: UserProfile, id: string, request: UpdateSaleRequest): Promise<SaleWriteResult> =>
    transaction(async (tx) => {
      const { sale, service } = await lockSale(tx, id);
      const moment = now();
      if (sale.startsAt.getTime() <= moment.getTime()) {
        throw alreadyStarted(sale, moment);
      }
      const current = saleDatesOf(sale, timeZone);
      const startsOn = request.startsOn ?? current.startsOn;
      const endsOn = request.endsOn ?? current.endsOn;
      const salePriceCents = request.salePriceCents ?? sale.salePriceCents;
      const errors = [...dateErrors(startsOn, endsOn, moment), ...priceErrors(service, salePriceCents, [])];
      if (errors.length > 0) {
        throw invalid(errors);
      }
      const startsAt = request.startsOn === undefined ? sale.startsAt : saleStartingNoEarlierThan(startsOn, endsOn, timeZone, moment).startsAt;
      const endsAt = request.endsOn === undefined ? sale.endsAt : salePeriodOf(startsOn, endsOn, timeZone).endsAt;
      if (
        startsAt.getTime() === sale.startsAt.getTime() &&
        endsAt.getTime() === sale.endsAt.getTime() &&
        salePriceCents === sale.salePriceCents
      ) {
        return { sale, changed: false };
      }
      refuseOverlaps(
        (await overlapping(tx, [sale.serviceId], { startsAt, endsAt }, sale.id)).map((other) => ({
          itemIndex: null,
          serviceId: other.serviceId,
          serviceName: service.name,
          sale: conflictView(other),
        })),
      );
      const updated = await tx.serviceSale.update({
        where: { id },
        data: {
          salePriceCents,
          startsAt,
          endsAt,
          updatedByProfileId: admin.id,
          updatedAt: moment,
        },
      });
      return { sale: updated, changed: true };
    });

  /**
   * Ends (cancels) an active sale now: endsAt = endedEarlyAt = now; 409
   * SALE_NOT_ACTIVE otherwise. Bookings already made keep their price.
   */
  const end = (admin: UserProfile, id: string): Promise<SaleWriteResult> =>
    transaction(async (tx) => {
      const { sale } = await lockSale(tx, id);
      const current = now();
      // Strictly after the start: the period must stay non-empty.
      if (!(sale.startsAt.getTime() < current.getTime() && current.getTime() < sale.endsAt.getTime())) {
        throw new AppError(409, "Only a sale that is running can be ended", {
          code: "SALE_NOT_ACTIVE",
          details: { saleStatus: saleStatus(sale, current) },
        });
      }
      const updated = await tx.serviceSale.update({
        where: { id },
        data: { endsAt: current, endedEarlyAt: current, updatedByProfileId: admin.id, updatedAt: current },
      });
      return { sale: updated, changed: true };
    });

  /** Deletes a sale that has not started yet; 409 SALE_ALREADY_STARTED otherwise. */
  const remove = (id: string): Promise<void> =>
    transaction(async (tx) => {
      const { sale } = await lockSale(tx, id);
      const current = now();
      if (sale.startsAt.getTime() <= current.getTime()) {
        throw alreadyStarted(sale, current);
      }
      await tx.serviceSale.delete({ where: { id } });
    });

  /** Bookable (not archived) services with all their sales, oldest first. */
  const listServices = (): Promise<(Service & { sales: ServiceSale[] })[]> =>
    prisma.service.findMany({
      where: { archivedAt: null },
      include: { sales: { orderBy: [{ startsAt: "asc" }, { id: "asc" }] } },
      orderBy: [{ name: "asc" }, { durationMinutes: "asc" }, { id: "asc" }],
    });

  return { createBatch, update, end, remove, listServices };
};

/** Sales of the given services that overlap [from, to) (all services when serviceIds is undefined). */
export const loadSales = (
  db: Prisma.TransactionClient | PrismaClient,
  { serviceIds, from, to }: { serviceIds?: string[]; from: Date; to: Date },
): Promise<ServiceSale[]> =>
  db.serviceSale.findMany({
    where: {
      ...(serviceIds === undefined ? {} : { serviceId: { in: serviceIds } }),
      startsAt: { lt: to },
      endsAt: { gt: from },
    },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
  });
