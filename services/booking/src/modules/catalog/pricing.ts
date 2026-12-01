/**
 * Prices of services and bookings, in one place (docs/booking.md, "Ціни й
 * сезонні акції"). Pure: callers load the sales.
 *
 * A seasonal sale (ServiceSale) lowers the price of one service for a
 * period [startsAt, endsAt). A booking gets its price when it is CREATED:
 * the sale that covers the visit's start at that moment, if any, otherwise
 * the regular price. The price is stored in the booking; rescheduling and
 * later changes of sales (created, changed, ended, deleted) never change it.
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

/** The price stored in a new booking. */
export type BookingPrice = {
  /** What the visit costs: the sale price when a sale covers the start, otherwise the regular price. */
  priceCents: number;
  /** The regular price of the service now. */
  regularPriceCents: number;
  /** The sale price applied, or null. */
  salePriceCents: number | null;
};

/**
 * Price of a booking created now for a visit starting at `startsAt` (sales:
 * those existing now). A sale price that is no longer below the regular
 * price (the catalogue lowered it after the sale was set) is not a sale:
 * the regular price applies.
 */
export const bookingPriceAt = (
  service: { id: string; priceCents: number },
  sales: readonly SalePeriod[],
  startsAt: Date,
): BookingPrice => {
  const found = saleAt(sales, service.id, startsAt);
  const sale = found !== null && found.salePriceCents < service.priceCents ? found : null;
  return {
    priceCents: sale?.salePriceCents ?? service.priceCents,
    regularPriceCents: service.priceCents,
    salePriceCents: sale?.salePriceCents ?? null,
  };
};

/**
 * Price of a stored booking as shown. Bookings created before seasonal sales
 * have no regular / sale price recorded: their price is shown as regular.
 */
export const storedBookingPrice = (booking: {
  priceCents: number;
  regularPriceCents: number | null;
  salePriceCents: number | null;
}): BookingPrice => ({
  priceCents: booking.priceCents,
  regularPriceCents: booking.regularPriceCents ?? booking.priceCents,
  salePriceCents: booking.salePriceCents,
});
