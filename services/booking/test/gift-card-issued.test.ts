import { describe, expect, it } from "vitest";
import { audiencesFor } from "../src/modules/gift-cards/issued/issued-card.events.js";
import { addMonthsClamped, issueGiftCardSchema, serialNumberSchema } from "../src/modules/gift-cards/issued/issued-card.schema.js";
import type { IssuedGiftCardPayload } from "../src/notifications/gift-card-issued-contract.js";
import { parseIssuedGiftCardEvent } from "../src/notifications/gift-card-issued-contract.js";
import { renderIssuedGiftCardEmail } from "../src/notifications/gift-card-issued-template.js";
import { TEST_BRAND } from "./helpers/brand.js";

const payload = (overrides: Partial<IssuedGiftCardPayload> = {}): IssuedGiftCardPayload => ({
  giftCardId: "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d",
  serialNumber: "CC-2026-0004",
  kind: "service",
  service: { name: "Tuina", durationMinutes: 60 },
  amountCents: null,
  sender: { firstName: "Marie", lastName: "Dupont", email: "marie@example.invalid" },
  recipient: { firstName: "Paul", lastName: "Martin", email: "paul@example.invalid" },
  issuedOn: "2026-12-02",
  validUntil: "2027-06-02",
  audience: "recipient",
  reason: "issued",
  ...overrides,
});

describe("validity: issuedOn + 6 calendar months, clamped to the end of the month", () => {
  it.each([
    ["2026-12-02", "2027-06-02"],
    ["2026-08-31", "2027-02-28"],
    ["2027-08-31", "2028-02-29"],
    ["2026-07-31", "2027-01-31"],
    ["2026-03-31", "2026-09-30"],
  ])("%s → %s", (from, to) => {
    expect(addMonthsClamped(from, 6)).toBe(to);
  });
});

describe("request validation", () => {
  it("serial numbers: trimmed, letters, digits, -, / and spaces, 1–40", () => {
    expect(serialNumberSchema.parse("  CC-2026/0004 ")).toBe("CC-2026/0004");
    for (const bad of ["", "CC_2026", "x".repeat(41), "CC<1>"]) {
      expect(serialNumberSchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it("a service card needs a service and no amount; an amount card the reverse", () => {
    const people = {
      serialNumber: "CC-1",
      sender: { firstName: "Marie", lastName: "Dupont", email: "Marie@Example.invalid" },
      recipient: { firstName: "Paul", lastName: "Martin", email: "paul@example.invalid" },
    };
    expect(issueGiftCardSchema.safeParse({ kind: "service", serviceId: "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d", ...people }).success).toBe(true);
    expect(issueGiftCardSchema.safeParse({ kind: "service", amountCents: 100, ...people }).success).toBe(false);
    expect(issueGiftCardSchema.safeParse({ kind: "amount", amountCents: 12000, ...people }).success).toBe(true);
    expect(issueGiftCardSchema.safeParse({ kind: "amount", amountCents: 0, ...people }).success).toBe(false);
    expect(issueGiftCardSchema.safeParse({ kind: "amount", amountCents: 120.5, ...people }).success).toBe(false);
    const parsed = issueGiftCardSchema.parse({ kind: "amount", amountCents: 12000, ...people });
    expect(parsed.sender.email).toBe("marie@example.invalid");
  });

  it("who gets an email: both, one, or only the receiver when the addresses are the same", () => {
    const card = { senderEmail: "a@example.invalid", recipientEmail: "b@example.invalid" };
    expect(audiencesFor(card, "both")).toEqual(["sender", "recipient"]);
    expect(audiencesFor(card, "sender")).toEqual(["sender"]);
    expect(audiencesFor({ senderEmail: "a@example.invalid", recipientEmail: "a@example.invalid" }, "both")).toEqual(["recipient"]);
    expect(audiencesFor({ senderEmail: "a@example.invalid", recipientEmail: "a@example.invalid" }, "sender")).toEqual(["recipient"]);
  });
});

describe("gift card emails (Figma 1040:1748 / 1040:1824)", () => {
  it("to the receiver, massage card: subject, texts, the card, booking button; no unsubscribe sentence", () => {
    const email = renderIssuedGiftCardEmail(payload(), TEST_BRAND);
    expect(email.subject).toBe("Marie Dupont vous offre une carte cadeau");
    expect(email.text).toContain("VOTRE CARTE CADEAU\nUn cadeau pour vous 🎁");
    expect(email.text).toContain("Bonjour Paul, Marie Dupont vous offre un moment de détente.");
    expect(email.text).toContain("Présentez cette carte, sur votre téléphone ou imprimée, lors du rendez-vous.");
    expect(email.text).toContain("CARTE CADEAU — N° CC-2026-0004\nUn moment de détente offert par Marie Dupont\nBénéficiaire : Paul Martin\nMassage : Tuina\nDurée : 1 h");
    expect(email.text).toContain("Date d’émission : 02/12/2026\nValable jusqu’au : 02/06/2027");
    expect(email.text).toContain("Pour réserver, indiquez simplement le numéro de la carte.");
    expect(email.text).toContain("Réserver une séance : https://front.example.invalid/reserver");
    expect(`${email.html}${email.text}`).not.toMatch(/désinscri|inscrit\(e\)/);
    expect(email.html).toContain("background-image:url('https://front.example.invalid/email/gift-card.jpg')");
    expect(email.html).toContain('bgcolor="#1c1914"');
    expect(email.html).toContain('bgcolor="#2e2720"');
    expect(email.html).toContain("icon-phone.png");
    expect(email.html).not.toMatch(/<svg/i);
    for (const tag of email.html.match(/<img [^>]*>/g) ?? []) {
      expect(tag).toMatch(/ width="\d+" height="\d+" alt="[^"]+"/);
    }
  });

  it("to the giver, amount card", () => {
    const email = renderIssuedGiftCardEmail(payload({ audience: "sender", kind: "amount", service: null, amountCents: 12000 }), TEST_BRAND);
    expect(email.subject).toBe("Votre carte cadeau pour Paul Martin est prête");
    expect(email.text).toContain("Votre carte est prête 🎁");
    expect(email.text).toContain("Bonjour Marie, merci pour votre confiance !");
    expect(email.text).toContain(
      "Voici la carte cadeau pour Paul Martin. Nous l’avons également envoyée par e-mail à Paul Martin. La carte peut aussi être imprimée et présentée lors du rendez-vous.",
    );
    expect(email.text).not.toMatch(/\belle\b|\bil\b|\blui\b/);
    expect(email.text).toContain("À utiliser pour : Le soin de votre choix\nValeur : 120 €");
  });

  it("escapes names and the serial number in HTML", () => {
    const email = renderIssuedGiftCardEmail(
      payload({ sender: { firstName: "<script>", lastName: "&Co", email: "x@example.invalid" }, serialNumber: "A/1" }),
      TEST_BRAND,
    );
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("&lt;script&gt; &amp;Co");
  });

  it("the consumer accepts what the producer writes and refuses an inconsistent payload", () => {
    const row = { type: "gift_card.issued", schemaVersion: 1, aggregateType: "gift_card", aggregateId: payload().giftCardId };
    expect(parseIssuedGiftCardEvent({ ...row, payload: payload() }).ok).toBe(true);
    expect(parseIssuedGiftCardEvent({ ...row, payload: payload({ amountCents: 100 }) })).toEqual({ ok: false, reason: "inconsistent_payload" });
  });
});
