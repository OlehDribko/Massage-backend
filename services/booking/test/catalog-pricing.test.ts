import { describe, expect, it } from "vitest";
import { bookingPriceAt, pricingAt, saleAt, storedBookingPrice, type SalePeriod } from "../src/modules/catalog/pricing.js";
import { saleDatesOf, salePeriodOf, saleStartingNoEarlierThan, saleStatus } from "../src/modules/catalog/service-sale.service.js";
import { localDateTimeToInstant } from "../src/modules/schedule/zoned-time.js";

// Seasonal sales (owner's decisions 2026-12-01): a booking gets the price of
// the sale that covers its start when it is created, stored in the booking;
// a sale covers 00:00 of its first Paris date to 24:00 of its last.

const PARIS = "Europe/Paris";
const SERVICE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const local = (date: string, hhmm: string): Date => {
  const [h = "0", m = "0"] = hhmm.split(":");
  return localDateTimeToInstant(date, Number(h) * 60 + Number(m), PARIS);
};
const sale = (startsOn: string, endsOn: string, salePriceCents = 6900, serviceId = SERVICE): SalePeriod => ({
  serviceId,
  salePriceCents,
  ...salePeriodOf(startsOn, endsOn, PARIS),
});

describe("the period of a sale: Paris dates, inclusive", () => {
  it("from 00:00 of the first date to 24:00 of the last (winter time)", () => {
    const period = salePeriodOf("2027-01-10", "2027-01-12", PARIS);
    expect(period.startsAt.toISOString()).toBe("2027-01-09T23:00:00.000Z");
    expect(period.endsAt.toISOString()).toBe("2027-01-12T23:00:00.000Z");
    expect(saleDatesOf(period, PARIS)).toEqual({ startsOn: "2027-01-10", endsOn: "2027-01-12" });
  });

  it("a one-day sale lasts that whole day", () => {
    const one = [sale("2027-01-10", "2027-01-10")];
    expect(saleAt(one, SERVICE, local("2027-01-09", "23:59"))).toBeNull();
    expect(saleAt(one, SERVICE, local("2027-01-10", "00:00"))).not.toBeNull();
    expect(saleAt(one, SERVICE, local("2027-01-10", "23:59"))).not.toBeNull();
    expect(saleAt(one, SERVICE, local("2027-01-11", "00:00"))).toBeNull();
  });

  it("March change of time (2027-03-28 is 23 h long): bounds at local midnights", () => {
    const period = salePeriodOf("2027-03-28", "2027-03-28", PARIS);
    expect(period.startsAt.toISOString()).toBe("2027-03-27T23:00:00.000Z"); // 00:00 CET
    expect(period.endsAt.toISOString()).toBe("2027-03-28T22:00:00.000Z"); // 24:00 = 00:00 CEST
    expect(period.endsAt.getTime() - period.startsAt.getTime()).toBe(23 * 3_600_000);
    expect(saleDatesOf(period, PARIS)).toEqual({ startsOn: "2027-03-28", endsOn: "2027-03-28" });
  });

  it("October change of time (2027-10-31 is 25 h long): bounds at local midnights", () => {
    const period = salePeriodOf("2027-10-30", "2027-10-31", PARIS);
    expect(period.startsAt.toISOString()).toBe("2027-10-29T22:00:00.000Z"); // 00:00 CEST
    expect(period.endsAt.toISOString()).toBe("2027-10-31T23:00:00.000Z"); // 24:00 = 00:00 CET
    const sales = [sale("2027-10-30", "2027-10-31")];
    expect(saleAt(sales, SERVICE, local("2027-10-31", "23:30"))).not.toBeNull();
    expect(saleAt(sales, SERVICE, local("2027-11-01", "00:00"))).toBeNull();
  });

  it("status by the clock: scheduled, active (start inclusive), finished (end exclusive)", () => {
    const period = salePeriodOf("2027-01-10", "2027-01-12", PARIS);
    expect(saleStatus(period, new Date(period.startsAt.getTime() - 1))).toBe("scheduled");
    expect(saleStatus(period, period.startsAt)).toBe("active");
    expect(saleStatus(period, new Date(period.endsAt.getTime() - 1))).toBe("active");
    expect(saleStatus(period, period.endsAt)).toBe("finished");
  });
});

describe("catalogue prices at a moment", () => {
  it("no sale: the regular price", () => {
    expect(pricingAt({ id: SERVICE, priceCents: 8500 }, [], local("2027-01-10", "12:00"))).toEqual({
      priceCents: 8500,
      effectivePriceCents: 8500,
      salePriceCents: null,
      saleEndsAt: null,
    });
  });

  it("a sale covering the moment: its price and end; another service's sale does not count", () => {
    const sales = [sale("2027-01-10", "2027-01-12"), sale("2027-01-01", "2027-01-31", 5000, OTHER)];
    expect(pricingAt({ id: SERVICE, priceCents: 8500 }, sales, local("2027-01-11", "12:00"))).toEqual({
      priceCents: 8500,
      effectivePriceCents: 6900,
      salePriceCents: 6900,
      saleEndsAt: local("2027-01-13", "00:00"),
    });
    expect(pricingAt({ id: SERVICE, priceCents: 8500 }, sales, local("2027-01-13", "00:00")).effectivePriceCents).toBe(8500);
  });
});

describe("the price of a new booking: the sale covering its start at booking time", () => {
  const sales = [sale("2027-01-10", "2027-01-12")];
  const at = (date: string, time: string, priceCents = 8500) => bookingPriceAt({ id: SERVICE, priceCents }, sales, local(date, time));

  it("a start in the period gets the sale price, before and after it the regular price", () => {
    expect(at("2027-01-10", "09:00")).toEqual({ priceCents: 6900, regularPriceCents: 8500, salePriceCents: 6900 });
    expect(at("2027-01-12", "19:00")).toEqual({ priceCents: 6900, regularPriceCents: 8500, salePriceCents: 6900 });
    expect(at("2027-01-09", "19:00")).toEqual({ priceCents: 8500, regularPriceCents: 8500, salePriceCents: null });
    expect(at("2027-01-13", "09:00")).toEqual({ priceCents: 8500, regularPriceCents: 8500, salePriceCents: null });
  });

  it("only the start counts: a session starting at 23:30 on the last day is on sale even if it ends after midnight", () => {
    expect(at("2027-01-12", "23:30").priceCents).toBe(6900);
  });

  it("a sale price no longer below the regular price (the catalogue lowered it) is not applied", () => {
    expect(at("2027-01-11", "10:00", 6900)).toEqual({ priceCents: 6900, regularPriceCents: 6900, salePriceCents: null });
  });

  it("a stored booking shows its own price; one from before sales shows it as regular", () => {
    expect(storedBookingPrice({ priceCents: 6900, regularPriceCents: 8500, salePriceCents: 6900 })).toEqual({ priceCents: 6900, regularPriceCents: 8500, salePriceCents: 6900 });
    expect(storedBookingPrice({ priceCents: 6500, regularPriceCents: null, salePriceCents: null })).toEqual({ priceCents: 6500, regularPriceCents: 6500, salePriceCents: null });
  });
});

describe("a sale written today starts no earlier than now", () => {
  const at = (date: string, minutes: number) => localDateTimeToInstant(date, minutes, PARIS);

  it("from a future date: 00:00 of it, as salePeriodOf", () => {
    const now = at("2027-03-01", 14 * 60 + 5);
    expect(saleStartingNoEarlierThan("2027-03-02", "2027-03-04", PARIS, now)).toEqual(salePeriodOf("2027-03-02", "2027-03-04", PARIS));
  });

  it("from today: now, same end; the dates stay today to the last date", () => {
    const now = at("2027-03-01", 14 * 60 + 5);
    const period = saleStartingNoEarlierThan("2027-03-01", "2027-03-01", PARIS, now);
    expect(period).toEqual({ startsAt: now, endsAt: at("2027-03-02", 0) });
    expect(saleDatesOf(period, PARIS)).toEqual({ startsOn: "2027-03-01", endsOn: "2027-03-01" });
  });

  it("exactly at 00:00 of the first date: 00:00", () => {
    const midnight = at("2027-03-01", 0);
    expect(saleStartingNoEarlierThan("2027-03-01", "2027-03-01", PARIS, midnight).startsAt).toEqual(midnight);
  });
});
