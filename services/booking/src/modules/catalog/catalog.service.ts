import type { PrismaClient, Service, ServiceSale } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import { addDays, localDateTimeOf, localDateTimeToInstant } from "../schedule/zoned-time.js";
import { pricingAt } from "./pricing.js";
import { loadSales } from "./service-sale.service.js";

/**
 * Public view of a service: what the frontend needs to show and book it,
 * including its client-facing texts (set by data migrations). Photos and card
 * design live in the frontend, keyed by the service id.
 */
export type PublicServiceView = {
  id: string;
  name: string;
  /** Short client-facing text (French); null when the service has none. */
  description: string | null;
  /** Client-facing features shown as a list, in order; empty when none. */
  features: string[];
  durationMinutes: number;
  /** Regular price (integer euro cents). */
  priceCents: number;
  /** Price of a visit starting now: the sale price while a sale is active, otherwise priceCents. */
  effectivePriceCents: number;
  /** Only while a sale is active now; otherwise both null. */
  salePriceCents: number | null;
  saleEndsAt: string | null;
  currency: "EUR";
  /**
   * Active and upcoming sales of the service that overlap the booking
   * horizon (now … end of the local day today + horizonDays), by start: a
   * booking created now for a visit starting in [startsAt, endsAt) gets
   * salePriceCents.
   */
  sales: { salePriceCents: number; startsAt: string; endsAt: string }[];
};

/**
 * `now` is the server time of this request (sales are decided per request);
 * `sales` are the sales overlapping the horizon (any service; those of this
 * one are picked).
 */
export const toPublicServiceView = (service: Service, sales: readonly ServiceSale[], now: Date): PublicServiceView => {
  const own = sales.filter((sale) => sale.serviceId === service.id);
  const pricing = pricingAt(service, own, now);
  return {
    id: service.id,
    name: service.name,
    description: service.description,
    features: service.features,
    durationMinutes: service.durationMinutes,
    priceCents: pricing.priceCents,
    effectivePriceCents: pricing.effectivePriceCents,
    salePriceCents: pricing.salePriceCents,
    saleEndsAt: pricing.saleEndsAt?.toISOString() ?? null,
    currency: "EUR",
    sales: own.map((sale) => ({
      salePriceCents: sale.salePriceCents,
      startsAt: sale.startsAt.toISOString(),
      endsAt: sale.endsAt.toISOString(),
    })),
  };
};

export const serviceNotFound = () =>
  new AppError(404, "Service not found", { code: "SERVICE_NOT_FOUND" });

export type CatalogService = ReturnType<typeof createCatalogService>;

/**
 * Fixed catalogue of services, read-only for the application. The list is
 * maintained with data migrations (docs/booking.md, "Каталог послуг"): no
 * admin routes create, change or delete services. A service is bookable while
 * archivedAt is null. Bookings keep their own snapshot of name, duration and
 * price, fixed when booked: the seasonal sale covering the visit at that
 * moment, if any (pricing.ts); sales are managed by the admin
 * (service-sale.service.ts).
 */
export const createCatalogService = ({
  prisma,
  timeZone,
  horizonDays,
}: {
  prisma: PrismaClient;
  timeZone: string;
  /** The booking horizon: sales are listed up to the end of the local day today + this. */
  horizonDays: number;
}) => {
  const listBookable = (): Promise<Service[]> =>
    prisma.service.findMany({ where: { archivedAt: null }, orderBy: [{ name: "asc" }, { id: "asc" }] });

  /** A bookable service, or 404 (services that are not bookable are not public). */
  const getBookable = async (id: string): Promise<Service> => {
    const service = await prisma.service.findFirst({ where: { id, archivedAt: null } });
    if (service === null) {
      throw serviceNotFound();
    }
    return service;
  };

  /** Sales overlapping [now, end of the local day today + horizonDays) of the given services. */
  const salesInHorizon = (serviceIds: string[], now: Date): Promise<ServiceSale[]> => {
    const today = localDateTimeOf(now, timeZone).date;
    const horizonEnd = localDateTimeToInstant(addDays(today, horizonDays + 1), 0, timeZone);
    return loadSales(prisma, { serviceIds, from: now, to: horizonEnd });
  };

  return { listBookable, getBookable, salesInHorizon };
};
