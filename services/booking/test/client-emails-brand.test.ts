import { describe, expect, it } from "vitest";
import { renderGiftCardReceivedEmail } from "../src/notifications/gift-card-received-template.js";
import { renderEmail } from "../src/notifications/templates.js";
import { TEST_BRAND } from "./helpers/brand.js";
import { cancelledPayload, createdPayload, eventOf, rescheduledPayload } from "./helpers/booking-event.js";

// Client emails about bookings and the "Demande reçue" email in the client
// layout (docs/notifications.md, section 15): the same texts and details as
// before, the header photo, Stefaniia's signature, the studio footer, no
// button and no unsubscribe sentence. Studio emails keep their layout.

const options = { senderName: "Studio", brand: TEST_BRAND };

const expectClientLayout = (email: { html: string; text: string }) => {
  expect(email.html).toContain('src="https://front.example.invalid/email/header.jpg" width="600" height="267"');
  expect(email.text).toContain("À très bientôt,\nVotre spécialiste, Stefaniia");
  expect(email.text).toContain("06 12 34 56 78 · studio@example.invalid");
  expect(`${email.html}${email.text}`).not.toMatch(/désinscri|inscrit\(e\)/);
  expect(email.html).not.toMatch(/<svg/i);
  for (const tag of email.html.match(/<img [^>]*>/g) ?? []) {
    expect(tag).toMatch(/ width="\d+" height="\d+" alt="[^"]+"/);
  }
};

describe("client emails about bookings, client layout", () => {
  it("confirmed: the same subject, texts and details", () => {
    const email = renderEmail(eventOf("booking.created", createdPayload()), "client", options);
    expect(email.subject).toBe("Votre rendez-vous est confirmé");
    expect(email.text).toContain("VOTRE RENDEZ-VOUS\nRendez-vous confirmé");
    expect(email.text).toContain("Bonjour Anna,\n\nVotre rendez-vous est confirmé. Voici le récapitulatif.");
    expect(email.text).toMatch(/Date : .+\nPrestation : .+\nDurée : .+\nPrix : .+\nPaiement : sur place, le jour du rendez-vous/);
    expectClientLayout(email);
  });

  it("moved: new and previous time", () => {
    const email = renderEmail(eventOf("booking.rescheduled", rescheduledPayload()), "client", options);
    expect(email.subject).toBe("Votre rendez-vous a été déplacé");
    expect(email.text).toContain("Rendez-vous déplacé");
    expect(email.text).toMatch(/Nouvel horaire : .+\nAncien horaire : .+/);
    expectClientLayout(email);
  });

  it("cancelled by the client and by the studio, with the reason and the note", () => {
    const byClient = renderEmail(eventOf("booking.cancelled", cancelledPayload("client", null)), "client", options);
    expect(byClient.text).toContain("Votre rendez-vous a été annulé à votre demande.");
    expect(byClient.text).toContain("Vous pouvez reprendre rendez-vous à tout moment.");
    expectClientLayout(byClient);
    const byStudio = renderEmail(eventOf("booking.cancelled", cancelledPayload("admin", "Fermeture <exceptionnelle>")), "client", options);
    expect(byStudio.text).toContain("Le studio a annulé votre rendez-vous.");
    expect(byStudio.text).toContain("Motif : Fermeture <exceptionnelle>");
    expect(byStudio.html).toContain("Fermeture &lt;exceptionnelle&gt;");
  });

  it("no name in the profile: Bonjour,", () => {
    const email = renderEmail(
      eventOf("booking.created", createdPayload({ client: { profileId: "1d2e3f40-5a6b-4c7d-8e9f-0a1b2c3d4e5f", name: null, email: "a@example.invalid", phone: null } })),
      "client",
      options,
    );
    expect(email.text).toContain("RENDEZ-VOUS\nRendez-vous confirmé\n\nBonjour,\n");
  });

    it("studio emails keep their layout; without a brand the client email keeps the earlier layout", () => {
    const studio = renderEmail(eventOf("booking.created", createdPayload()), "studio", options);
    expect(studio.html).not.toContain("header.jpg");
    expect(studio.text).toContain("Message automatique du système de réservation.");
    const fallback = renderEmail(eventOf("booking.created", createdPayload()), "client", { senderName: "Studio" });
    expect(fallback.html).not.toContain("header.jpg");
    expect(fallback.text.endsWith("À bientôt,\nStudio")).toBe(true);
  });
});

describe("Demande reçue (Figma 810:7293)", () => {
  it("subject, eyebrow, title, texts; no button; footer without the unsubscribe sentence", () => {
    const email = renderGiftCardReceivedEmail(TEST_BRAND);
    expect(email.subject).toBe("Votre demande de carte cadeau est bien reçue");
    expect(email.text).toContain(
      "DEMANDE REÇUE\nMerci ! ✨\n\nVotre demande de carte cadeau a bien été reçue.\n\nVotre praticienne vous contactera prochainement pour vous indiquer les prochaines étapes.\n\nRien à faire de votre côté pour le moment.",
    );
    expect(email.html).not.toContain("border-radius:999px");
    expect(email.text).not.toMatch(/ : https?:\/\//);
    expectClientLayout(email);
  });
});
