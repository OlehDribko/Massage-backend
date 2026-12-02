import type { EmailBrandConfig } from "../../config/config.js";
import type { Brand } from "./brand-layout.js";

/**
 * The brand of client emails from configuration; `frontendUrl` overrides
 * FRONTEND_URL (marketing has its own, always set). null when no frontend
 * URL is known: client emails cannot be rendered (images, buttons).
 */
export const brandOf = (config: EmailBrandConfig, frontendUrl: string | null = config.frontendUrl): Brand | null => {
  if (frontendUrl === null) {
    return null;
  }
  const base = frontendUrl.replace(/\/+$/, "");
  return { frontendUrl: base, assetsUrl: config.assetsUrl ?? `${base}/email`, studio: config.studio };
};
