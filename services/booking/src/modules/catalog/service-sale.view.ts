import type { Service, ServiceSale } from "../../generated/prisma/client.js";
import type { LocalDate } from "../schedule/zoned-time.js";
import { saleDatesOf, saleStatus, type SaleStatus } from "./service-sale.service.js";

/** A sale as the admin sees it. */
export type AdminSaleView = {
  id: string;
  serviceId: string;
  salePriceCents: number;
  /** Local dates (studio time zone), inclusive. */
  startsOn: LocalDate;
  endsOn: LocalDate;
  /** The period as instants, [startsAt, endsAt). */
  startsAt: string;
  endsAt: string;
  /** By the server clock: scheduled (not started), active, finished. */
  status: SaleStatus;
  /** When the admin ended it early (then endsAt is that moment); otherwise null. */
  endedEarlyAt: string | null;
  /** null only for a sale copied from the old service sale fields by the migration. */
  createdByProfileId: string | null;
  updatedByProfileId: string | null;
  createdAt: string;
  updatedAt: string;
};

export const toAdminSaleView = (sale: ServiceSale, now: Date, timeZone: string): AdminSaleView => ({
  id: sale.id,
  serviceId: sale.serviceId,
  salePriceCents: sale.salePriceCents,
  ...saleDatesOf(sale, timeZone),
  startsAt: sale.startsAt.toISOString(),
  endsAt: sale.endsAt.toISOString(),
  status: saleStatus(sale, now),
  endedEarlyAt: sale.endedEarlyAt?.toISOString() ?? null,
  createdByProfileId: sale.createdByProfileId,
  updatedByProfileId: sale.updatedByProfileId,
  createdAt: sale.createdAt.toISOString(),
  updatedAt: sale.updatedAt.toISOString(),
});

export type AdminServiceView = {
  id: string;
  name: string;
  durationMinutes: number;
  /** Regular price, integer euro cents. */
  priceCents: number;
  currency: "EUR";
  /** All sales of the service (active, scheduled, finished), oldest first. */
  sales: AdminSaleView[];
};

export const toAdminServiceView = (service: Service & { sales: ServiceSale[] }, now: Date, timeZone: string): AdminServiceView => ({
  id: service.id,
  name: service.name,
  durationMinutes: service.durationMinutes,
  priceCents: service.priceCents,
  currency: "EUR",
  sales: service.sales.map((sale) => toAdminSaleView(sale, now, timeZone)),
});
