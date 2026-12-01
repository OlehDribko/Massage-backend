import { Router, type Request } from "express";
import { idempotencyKeyFrom } from "../../shared/http/idempotency-key.js";
import { withValidatedBody } from "../../shared/http/validated-body.js";
import { requireActor } from "../access/require-access.js";
import { createSalesSchema, saleIdSchema, updateSaleSchema } from "./service-sale.schema.js";
import { saleNotFound, type ServiceSaleService } from "./service-sale.service.js";
import { toAdminSaleView, toAdminServiceView } from "./service-sale.view.js";

const saleIdFrom = (req: Request): string => {
  const parsed = saleIdSchema.safeParse(req.params.saleId);
  if (!parsed.success) {
    throw saleNotFound();
  }
  return parsed.data;
};

type Deps = { sales: ServiceSaleService; timeZone: string; now: () => Date };

/** /api/admin/services: the bookable services with their regular prices and sales. Mount behind authenticate + requireAdmin. */
export const createAdminServicesRouter = ({ sales, timeZone, now }: Deps): Router => {
  const router = Router();
  router.get("/", async (_req, res) => {
    const services = await sales.listServices();
    const at = now();
    res.status(200).json({ timeZone, services: services.map((service) => toAdminServiceView(service, at, timeZone)) });
  });
  return router;
};

/** /api/admin/service-sales: seasonal sales. Mount behind authenticate + requireAdmin. */
export const createAdminServiceSalesRouter = ({ sales, timeZone, now }: Deps): Router => {
  const router = Router();

  router.post(
    "/",
    withValidatedBody(createSalesSchema, async (body, res, _next, req) => {
      const idempotencyKey = idempotencyKeyFrom(req);
      const result = await sales.createBatch(requireActor(req), body, idempotencyKey);
      if (!result.changed) {
        res.setHeader("Idempotent-Replayed", "true");
      }
      const at = now();
      res.status(result.changed ? 201 : 200).json({ timeZone, sales: result.sales.map((sale) => toAdminSaleView(sale, at, timeZone)) });
    }),
  );

  router.patch(
    "/:saleId",
    withValidatedBody(updateSaleSchema, async (body, res, _next, req) => {
      const result = await sales.update(requireActor(req), saleIdFrom(req), body);
      res.status(200).json({ timeZone, sale: toAdminSaleView(result.sale, now(), timeZone), changed: result.changed });
    }),
  );

  router.post("/:saleId/end", async (req, res) => {
    const result = await sales.end(requireActor(req), saleIdFrom(req));
    res.status(200).json({ timeZone, sale: toAdminSaleView(result.sale, now(), timeZone) });
  });

  router.delete("/:saleId", async (req, res) => {
    const id = saleIdFrom(req);
    await sales.remove(id);
    res.status(200).json({ id, deleted: true });
  });

  return router;
};
