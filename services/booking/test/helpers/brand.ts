import type { Brand } from "../../src/shared/email/brand-layout.js";

/** The brand of client emails in tests (no real studio data). */
export const TEST_BRAND: Brand = {
  frontendUrl: "https://front.example.invalid",
  assetsUrl: "https://front.example.invalid/email",
  studio: { phone: "06 12 34 56 78", email: "studio@example.invalid", address: "1 rue de l'Exemple, 75001 Paris", hours: "Mar – Dim, 10h – 19h" },
};
