import { renderBrandEmail, type Brand } from "../../../shared/email/brand-layout.js";
import type { RenderedEmail } from "../../../shared/email/layout.js";

// Marketing emails (double opt-in) in the client layout of the Figma "Email"
// page (shared/email/brand-layout.ts). Links are built by the server from
// FRONTEND_URL and signed tokens; the layout escapes them for HTML.

export const emailTemplates = {
  /** Asks to confirm the subscription: the person is not subscribed yet, so no unsubscribe sentence. */
  marketingConfirmationRequest(confirmUrl: string, brand: Brand): RenderedEmail {
    return renderBrandEmail(
      {
        subject: "Confirmez votre inscription aux offres",
        preheader: "Un clic pour confirmer votre inscription aux offres.",
        top: { kind: "header" },
        eyebrow: "Inscription aux offres",
        title: "Confirmez votre inscription",
        emoji: "✉️",
        intro: "Bonjour,",
        paragraphs: [
          "Vous avez demandé à recevoir les offres saisonnières et les nouvelles disponibilités. Merci de confirmer votre inscription :",
        ],
        button: { label: "Confirmer mon inscription", url: confirmUrl },
        smallPrint:
          "Ce lien est valable 7 jours. Si vous n’êtes pas à l’origine de cette demande, ignorez simplement cet e-mail : vous ne serez pas inscrit·e.",
      },
      brand,
    );
  },
  /** Welcome after the confirmation (Figma 791:853), with the personal unsubscribe link. */
  offersSubscriptionConfirmation(unsubscribeUrl: string, brand: Brand): RenderedEmail {
    return renderBrandEmail(
      {
        subject: "Votre inscription aux offres est confirmée",
        preheader: "Merci pour votre inscription !",
        top: { kind: "header" },
        eyebrow: "Inscription confirmée",
        title: "Bienvenue",
        emoji: "🤍",
        intro: "Merci pour votre inscription !",
        paragraphs: [
          "Vous faites désormais partie de nos privilégiés et serez parmi les premiers à découvrir nos offres saisonnières, tarifs spéciaux et invitations exclusives.",
        ],
        highlight: "Nous avons hâte de prendre soin de vous.",
        button: { label: "Réserver une séance", url: `${brand.frontendUrl}/reserver` },
        unsubscribeUrl,
      },
      brand,
    );
  },
};
