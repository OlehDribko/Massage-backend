import { describe, expect, it } from "vitest";
import { TEST_BRAND } from "./helpers/brand.js";
import { emailTemplates } from "../src/modules/email/templates/email.templates.js";
import { EMAIL_COLORS, renderEmailLayout } from "../src/shared/email/layout.js";

const SENDER = "Стефанія Бень";

describe("email layout", () => {
  const email = renderEmailLayout({
    subject: "Sujet\r\nBcc: x@y",
    preheader: "Aperçu",
    title: "Rendez-vous confirmé",
    paragraphs: ["Bonjour <b>Anna</b>,"],
    details: [["Date", "mardi 2 mars 2027 à 09:00"]],
    action: { label: "Ouvrir", url: 'https://example.invalid/a?x=1&y="2"' },
    notes: ["Note"],
    signature: ["À bientôt,", SENDER],
  });

  it("is responsive and uses the site's colours, without remote images or fonts", () => {
    expect(email.html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(email.html).toContain("max-width:560px");
    expect(email.html).toContain("@media (max-width:600px)");
    for (const colour of [EMAIL_COLORS.page, EMAIL_COLORS.accent, EMAIL_COLORS.heading]) {
      expect(email.html).toContain(colour);
    }
    expect(email.html).not.toMatch(/<img|<link|@import|url\(/);
  });

  it("escapes values, keeps the subject on one line and has a complete text twin", () => {
    expect(email.subject).toBe("Sujet Bcc: x@y");
    expect(email.html).toContain("Bonjour &lt;b&gt;Anna&lt;/b&gt;,");
    expect(email.html).toContain('href="https://example.invalid/a?x=1&amp;y=&quot;2&quot;"');
    expect(email.text).toBe(
      [
        "Rendez-vous confirmé",
        "",
        "Bonjour <b>Anna</b>,",
        "",
        "Date : mardi 2 mars 2027 à 09:00",
        "",
        'Ouvrir : https://example.invalid/a?x=1&y="2"',
        "",
        "Note",
        "",
        "À bientôt,",
        SENDER,
      ].join("\n"),
    );
  });
});

describe("marketing emails (client layout, Figma 791:853)", () => {
  it("the footer shows only the studio details that are set (no hours without STUDIO_HOURS)", () => {
    const email = emailTemplates.offersSubscriptionConfirmation("https://x.example.invalid/u", { ...TEST_BRAND, studio: { ...TEST_BRAND.studio, hours: null } });
    expect(email.text).toContain("06 12 34 56 78 · studio@example.invalid\n1 rue de l'Exemple, 75001 Paris\n");
    expect(email.text).not.toContain("10h");
  });

  it("confirmation request: header photo, the link as a button and in the text; no unsubscribe sentence (not subscribed yet)", () => {
    const url = "https://massage-e9zb.vercel.app/marketing/confirm?token=abc.def";
    const email = emailTemplates.marketingConfirmationRequest(url, TEST_BRAND);
    expect(email.subject).toBe("Confirmez votre inscription aux offres");
    expect(email.html).toContain('src="https://front.example.invalid/email/header.jpg" width="600" height="267"');
    expect(email.html).toContain(`href="${url}"`);
    expect(email.text).toContain(`Confirmer mon inscription : ${url}`);
    expect(email.text).toContain("valable 7 jours");
    expect(email.text).not.toContain("désinscrire");
  });

  it("welcome: Bienvenue 🤍, the texts of the design, the booking button, signature, footer with the personal unsubscribe link", () => {
    const url = "https://massage-e9zb.vercel.app/unsubscribe?token=abc.def";
    const email = emailTemplates.offersSubscriptionConfirmation(url, TEST_BRAND);
    expect(email.subject).toBe("Votre inscription aux offres est confirmée");
    expect(email.text).toContain("INSCRIPTION CONFIRMÉE\nBienvenue 🤍\n\nMerci pour votre inscription !");
    expect(email.text).toContain("Vous faites désormais partie de nos privilégiés");
    expect(email.text).toContain("Nous avons hâte de prendre soin de vous.");
    expect(email.text).toContain("Réserver une séance : https://front.example.invalid/reserver");
    expect(email.text).toContain("À très bientôt,\nVotre spécialiste, Stefaniia");
    expect(email.text).toContain("06 12 34 56 78 · studio@example.invalid\n1 rue de l'Exemple, 75001 Paris · Mar – Dim, 10h – 19h");
    expect(email.text).toContain(`Se désinscrire : ${url}`);
    expect(email.html).toContain(`href="${url}" style="color:#cc7753`);
    expect(email.html).toContain("avatar-stefaniia.jpg");
    expect(email.html).not.toMatch(/<svg/i);
    for (const tag of email.html.match(/<img [^>]*>/g) ?? []) {
      expect(tag).toMatch(/ width="\d+" height="\d+" alt="[^"]+"/);
    }
  });
});
