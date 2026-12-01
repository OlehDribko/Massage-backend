import { Router, type Request } from "express";
import { serviceIdSchema } from "./catalog.schema.js";
import { serviceNotFound, toPublicServiceView, type CatalogService } from "./catalog.service.js";

/** Service id from the path; a malformed id is simply not found. */
export const serviceIdFrom = (req: Request): string => {
  const parsed = serviceIdSchema.safeParse(req.params.serviceId);
  if (!parsed.success) {
    throw serviceNotFound();
  }
  return parsed.data;
};

/**
 * Public: GET /api/services, GET /api/services/:serviceId. No token needed;
 * only bookable services. Services themselves are changed by data
 * migrations; their seasonal sales by /api/admin/service-sales.
 */
export const createPublicCatalogRouter = (catalog: CatalogService, now: () => Date): Router => {
  const router = Router();

  // Prices depend on the request time (a sale can end at any moment): never
  // let a client or intermediary reuse an older answer.
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get("/", async (_req, res) => {
    const services = await catalog.listBookable();
    const at = now();
    const sales = await catalog.salesInHorizon(services.map((service) => service.id), at);
    res.status(200).json({ services: services.map((service) => toPublicServiceView(service, sales, at)) });
  });

  router.get("/:serviceId", async (req, res) => {
    const service = await catalog.getBookable(serviceIdFrom(req));
    const at = now();
    res.status(200).json({ service: toPublicServiceView(service, await catalog.salesInHorizon([service.id], at), at) });
  });

  return router;
};
