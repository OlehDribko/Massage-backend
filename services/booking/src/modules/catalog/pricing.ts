/**
 * Prices of services and visits, in one place (docs/booking.md, "Ціни й
 * сезонні акції"). Pure: callers load the sales.
 *
 * A seasonal sale (ServiceSale) lowers the price of one service for a
 * period [startsAt, endsAt). The price of a VISIT is decided by its start:
 * a visit whose startsAt lies in a sale of its service costs the sale
 * price, otherwise the regular price. So rescheduling into or out of a sale,
 * or changing, ending or deleting a sale, changes the price of the visit
 * (payment is on site; there is no prepayment).
 */

/** The part of a ServiceSale that decides prices. */
export type SalePeriod = {
  serviceId: string;
  salePriceCents: number;
  startsAt: Date;
  endsAt: Date;
};

/** The sale of `serviceId` covering `at` (start inclusive, end exclusive), if any. */
export const saleAt = <S extends SalePeriod>(sales: readonly S[], serviceId: string, at: Date): S | null =>
  sales.find(
    (sale) => sale.serviceId === serviceId && sale.startsAt.getTime() <= at.getTime() && at.getTime() < sale.endsAt.getTime(),
  ) ?? null;

/** Catalogue prices of a service at a moment (the public fields kept for the frontend). */
export type ServicePricing = {
  /** Regular price (integer euro cents). */
  priceCents: number;
  /** Price of a visit at `at`: the sale price while a sale covers it, otherwise priceCents. */
  effectivePriceCents: number;
  /** Only while a sale covers `at`; otherwise both null. */
  salePriceCents: number | null;
  saleEndsAt: Date | null;
};

export const pricingAt = (
  service: { id: string; priceCents: number },
  sales: readonly SalePeriod[],
  at: Date,
): ServicePricing => {
  const sale = saleAt(sales, service.id, at);
  if (sale === null) {
    return { priceCents: service.priceCents, effectivePriceCents: service.priceCents, salePriceCents: null, saleEndsAt: null };
  }
  return { priceCents: service.priceCents, effectivePriceCents: sale.salePriceCents, salePriceCents: sale.salePriceCents, saleEndsAt: sale.endsAt };
};

/** Price of a booking's visit. */
export type VisitPrice = {
  /** What the visit costs: the sale price when a sale of the service covers startsAt, otherwise regularPriceCents. */
  priceCents: number;
  /** The regular price stored with the booking when it was created (Booking.priceCents). */
  regularPriceCents: number;
  /** The sale price applied, or null. */
  salePriceCents: number | null;
};

export const visitPrice = (
  booking: { serviceId: string; startsAt: Date; priceCents: number },
  sales: readonly SalePeriod[],
): VisitPrice => {
  const sale = saleAt(sales, booking.serviceId, booking.startsAt);
  return {
    priceCents: sale?.salePriceCents ?? booking.priceCents,
    regularPriceCents: booking.priceCents,
    salePriceCents: sale?.salePriceCents ?? null,
  };
};
