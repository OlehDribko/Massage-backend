import { z } from "zod";
import { localDateSchema, type LocalDate } from "../schedule/zoned-time.js";

/** At most this many services in one batch (the catalogue has a few dozen). */
export const MAX_SALE_ITEMS = 100;

/** Upper bound of a price in cents (a typo guard: 100 000 €). */
const MAX_CENTS = 10_000_000;

const salePriceSchema = z
  .int({ error: "must be a whole number of cents" })
  .min(1, { error: "must be more than 0" })
  .max(MAX_CENTS, { error: "is too large" });

export const saleIdSchema = z.uuid();

/** POST /api/admin/service-sales: one period, several services, all or nothing. */
export const createSalesSchema = z
  .strictObject({
    startsOn: localDateSchema,
    endsOn: localDateSchema,
    items: z
      .array(z.strictObject({ serviceId: z.uuid({ error: "must be a service id" }), salePriceCents: salePriceSchema }))
      .min(1, { error: "at least one item" })
      .max(MAX_SALE_ITEMS, { error: `at most ${String(MAX_SALE_ITEMS)} items` }),
  })
  .superRefine((body, ctx) => {
    const seen = new Map<string, number>();
    body.items.forEach((item, index) => {
      const first = seen.get(item.serviceId);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["items", index, "serviceId"], message: `the same service as item ${String(first)}` });
      } else {
        seen.set(item.serviceId, index);
      }
    });
  });

export type CreateSalesRequest = { startsOn: LocalDate; endsOn: LocalDate; items: { serviceId: string; salePriceCents: number }[] };

/** PATCH /api/admin/service-sales/:id: the price and/or the dates. */
export const updateSaleSchema = z
  .strictObject({
    salePriceCents: salePriceSchema.optional(),
    startsOn: localDateSchema.optional(),
    endsOn: localDateSchema.optional(),
  })
  .refine((body) => body.salePriceCents !== undefined || body.startsOn !== undefined || body.endsOn !== undefined, {
    message: "change at least one of salePriceCents, startsOn, endsOn",
  });

export type UpdateSaleRequest = { salePriceCents?: number | undefined; startsOn?: LocalDate | undefined; endsOn?: LocalDate | undefined };
