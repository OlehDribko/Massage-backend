import { renderBrandEmail, type Brand } from "../shared/email/brand-layout.js";
import type { RenderedEmail } from "../shared/email/layout.js";

/**
 * The client's acknowledgement of a gift card request, "Demande reçue"
 * (Figma 810:7293): client layout with the header photo, no button, the
 * studio footer without the unsubscribe sentence (not a marketing email).
 */
export const renderGiftCardReceivedEmail = (brand: Brand): RenderedEmail =>
  renderBrandEmail(
    {
      subject: "Votre demande de carte cadeau est bien reçue",
      preheader: "Votre demande de carte cadeau a bien été reçue.",
      top: { kind: "header" },
      eyebrow: "Demande reçue",
      title: "Merci !",
      emoji: "✨",
      intro: "Votre demande de carte cadeau a bien été reçue.",
      paragraphs: ["Votre praticienne vous contactera prochainement pour vous indiquer les prochaines étapes."],
      highlight: "Rien à faire de votre côté pour le moment.",
    },
    brand,
  );
