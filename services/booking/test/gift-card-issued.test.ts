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
  abonnement: null,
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
    expect(parsed.sender?.email).toBe("marie@example.invalid");
  });

  it("an abonnement card: a one-line name (1–120), 2–50 sessions, 15–240 minutes; nothing else", () => {
    const people = { serialNumber: "CC-2", recipient: { firstName: "Paul", lastName: "Martin", email: "paul@example.invalid" } };
    const abonnement = { name: "  Abonnement Massage Tuina ", sessions: 5, durationMinutes: 60 };
    const parsed = issueGiftCardSchema.parse({ kind: "abonnement", abonnement, ...people });
    expect(parsed.kind === "abonnement" && parsed.abonnement).toEqual({ name: "Abonnement Massage Tuina", sessions: 5, durationMinutes: 60 });
    for (const bad of [
      { ...abonnement, name: "" },
      { ...abonnement, name: "a\nb" },
      { ...abonnement, name: "x".repeat(121) },
      { ...abonnement, sessions: 1 },
      { ...abonnement, sessions: 51 },
      { ...abonnement, sessions: 5.5 },
      { ...abonnement, durationMinutes: 10 },
      { ...abonnement, durationMinutes: 300 },
      { ...abonnement, priceCents: 36000 },
      { name: "Abonnement" },
    ]) {
      expect(issueGiftCardSchema.safeParse({ kind: "abonnement", abonnement: bad, ...people }).success, JSON.stringify(bad)).toBe(false);
    }
    expect(issueGiftCardSchema.safeParse({ kind: "abonnement", ...people }).success).toBe(false);
    expect(issueGiftCardSchema.safeParse({ kind: "abonnement", abonnement, amountCents: 100, ...people }).success).toBe(false);
  });

  it("the giver is optional: absent, null, {} or blanks mean none; each field optional; blanks are missing", () => {
    const base = { kind: "amount", amountCents: 12000, serialNumber: "CC-1", recipient: { firstName: "Paul", lastName: "Martin", email: "paul@example.invalid" } };
    for (const sender of [undefined, null, {}, { firstName: "", lastName: "  ", email: "" }]) {
      expect(issueGiftCardSchema.parse({ ...base, sender }).sender, JSON.stringify(sender)).toBeNull();
    }
    expect(issueGiftCardSchema.parse({ ...base, sender: { firstName: " Marie ", lastName: "" } }).sender).toEqual({ firstName: "Marie", lastName: null, email: null });
    expect(issueGiftCardSchema.parse({ ...base, sender: { email: "Marie@Example.invalid" } }).sender).toEqual({ firstName: null, lastName: null, email: "marie@example.invalid" });
    // Given fields keep their rules; the receiver stays required.
    expect(issueGiftCardSchema.safeParse({ ...base, sender: { email: "not-an-email" } }).success).toBe(false);
    expect(issueGiftCardSchema.safeParse({ ...base, sender: { firstName: "x".repeat(81) } }).success).toBe(false);
    expect(issueGiftCardSchema.safeParse({ ...base, sender: { nickname: "M" } }).success).toBe(false);
    expect(issueGiftCardSchema.safeParse({ ...base, recipient: undefined }).success).toBe(false);
  });

  it("the receiver's email is optional (2026-12-21) when the giver has one; at least one address", () => {
    const base = { kind: "amount", amountCents: 12000, serialNumber: "CC-1", sender: { email: "Marie@Example.invalid" } };
    for (const email of [undefined, "", "  "]) {
      const parsed = issueGiftCardSchema.parse({ ...base, recipient: { firstName: "Paul", lastName: "Martin", email } });
      expect(parsed.recipient, JSON.stringify(email)).toEqual({ firstName: "Paul", lastName: "Martin", email: null });
    }
    expect(issueGiftCardSchema.safeParse({ ...base, recipient: { firstName: "Paul", lastName: "Martin", email: "nope" } }).success).toBe(false);
    expect(issueGiftCardSchema.safeParse({ ...base, recipient: { firstName: "", lastName: "Martin" } }).success).toBe(false);
    // Neither address: refused on the giver's email.
    const none = issueGiftCardSchema.safeParse({ ...base, sender: { firstName: "Marie" }, recipient: { firstName: "Paul", lastName: "Martin", email: "" } });
    expect(none.success).toBe(false);
    expect(none.error?.issues.map((issue) => issue.path.join("."))).toEqual(["sender.email"]);
  });

  it("who gets an email: both, one, or only the receiver when the addresses are the same", () => {
    const card = { senderEmail: "a@example.invalid", recipientEmail: "b@example.invalid" };
    expect(audiencesFor(card, "both")).toEqual(["sender", "recipient"]);
    expect(audiencesFor(card, "sender")).toEqual(["sender"]);
    expect(audiencesFor({ senderEmail: "a@example.invalid", recipientEmail: "a@example.invalid" }, "both")).toEqual(["recipient"]);
    expect(audiencesFor({ senderEmail: "a@example.invalid", recipientEmail: "a@example.invalid" }, "sender")).toEqual(["recipient"]);
    // No giver's address: the receiver only ("sender" alone is refused by the service before).
    expect(audiencesFor({ senderEmail: null, recipientEmail: "b@example.invalid" }, "both")).toEqual(["recipient"]);
    // No receiver's address: the giver only ("recipient" alone is refused by the service before).
    expect(audiencesFor({ senderEmail: "a@example.invalid", recipientEmail: null }, "both")).toEqual(["sender"]);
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
    // Every image has its size and a text, except the decorative notches (empty alt).
    for (const tag of email.html.match(/<img [^>]*>/g) ?? []) {
      expect(tag).toMatch(tag.includes("/notch-") ? / width="8" height="16" alt=""/ : / width="\d+" height="\d+" alt="[^"]+"/);
    }
  });

  it("the card of the mock-up (1040:1747): 480 px, notches on the dashed line, the second gift field at the right", () => {
    const email = renderIssuedGiftCardEmail(payload(), TEST_BRAND);
    expect(email.html).toContain('class="gift-card" role="presentation" width="480"');
    expect(email.html).toContain("https://front.example.invalid/email/notch-left.png");
    expect(email.html).toContain("https://front.example.invalid/email/notch-right.png");
    expect(email.html).toContain("border-top:1px dashed #d7c5aa");
    expect(email.html).toContain("border-radius:16px 16px 0 0");
    expect(email.html).toContain("border-radius:0 0 16px 16px");
    // « Durée » keeps its own width at the right of the massage.
    expect(email.html).toMatch(/<td valign="top" width="100%" style="padding:0 24px 0 0">.*Massage.*<\/td><td valign="top" style="padding:0;white-space:nowrap">.*Durée/);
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

  it("to the receiver, abonnement card: its name and sessions × duration, no price", () => {
    const email = renderIssuedGiftCardEmail(payload({ kind: "abonnement", service: null, abonnement: { name: "Abonnement Massage Tuina", sessions: 5, durationMinutes: 60 } }), TEST_BRAND);
    expect(email.text).toMatch(/Abonnement : Abonnement Massage Tuina\nSéances : 5 × 1\sh/);
    expect(email.html).toContain("Abonnement Massage Tuina");
    expect(email.html).toMatch(/5 × 1\sh/);
    expect(email.text).not.toMatch(/€/);
  });

  it("to the receiver without a giver's name: the giver is not mentioned at all", () => {
    for (const sender of [null, { firstName: null, lastName: null, email: "marie@example.invalid" }]) {
      const email = renderIssuedGiftCardEmail(payload({ sender }), TEST_BRAND);
      expect(email.subject).toBe("Une carte cadeau pour vous");
      expect(email.text).toContain("Bonjour Paul, un moment de détente vous est offert.");
      expect(email.html).toContain("Un moment de détente vous est offert.");
      expect(`${email.html}${email.text}`).not.toMatch(/offert par|vous offre|Un proche|null|undefined/);
      expect(email.text).toContain("CARTE CADEAU — N° CC-2026-0004\nBénéficiaire : Paul Martin");
    }
  });

  it("a partial giver's name is used as given", () => {
    const email = renderIssuedGiftCardEmail(payload({ sender: { firstName: "Marie", lastName: null, email: null } }), TEST_BRAND);
    expect(email.subject).toBe("Marie vous offre une carte cadeau");
    expect(email.text).toContain("Un moment de détente offert par Marie\n");
    const byLast = renderIssuedGiftCardEmail(payload({ sender: { firstName: null, lastName: "Dupont", email: null } }), TEST_BRAND);
    expect(byLast.text).toContain("Bonjour Paul, Dupont vous offre un moment de détente.");
  });

  it("to a giver without a name: Bonjour, merci pour votre confiance !", () => {
    const email = renderIssuedGiftCardEmail(payload({ audience: "sender", sender: { firstName: null, lastName: null, email: "marie@example.invalid" } }), TEST_BRAND);
    expect(email.subject).toBe("Votre carte cadeau pour Paul Martin est prête");
    expect(email.text).toContain("Bonjour, merci pour votre confiance !");
    expect(email.text).not.toMatch(/offert par/);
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
    // This release writes gift_card.sent; the giver may be missing.
    const sent = { ...row, type: "gift_card.sent" };
    expect(parseIssuedGiftCardEvent({ ...sent, payload: payload({ sender: null }) }).ok).toBe(true);
    expect(parseIssuedGiftCardEvent({ ...sent, payload: payload({ sender: { firstName: "Marie", lastName: null, email: null } }) }).ok).toBe(true);
    // An email to a giver without an address is inconsistent.
    expect(parseIssuedGiftCardEvent({ ...sent, payload: payload({ audience: "sender", sender: null }) })).toEqual({ ok: false, reason: "inconsistent_payload" });
    expect(parseIssuedGiftCardEvent({ ...row, type: "gift_card.other", payload: payload() })).toEqual({ ok: false, reason: "unsupported_event_type" });
    // Events of earlier releases have no abonnement field.
    const earlier: Record<string, unknown> = { ...payload() };
    delete earlier.abonnement;
    expect(parseIssuedGiftCardEvent({ ...sent, payload: earlier })).toEqual({ ok: true, payload: payload() });
    // Abonnement cards: their own type, and only with their package.
    const abonnement = payload({ kind: "abonnement", service: null, abonnement: { name: "Abonnement Massage Tuina", sessions: 5, durationMinutes: 60 } });
    const aboRow = { ...row, type: "gift_card.abonnement_sent" };
    expect(parseIssuedGiftCardEvent({ ...aboRow, payload: abonnement }).ok).toBe(true);
    expect(parseIssuedGiftCardEvent({ ...sent, payload: abonnement })).toEqual({ ok: false, reason: "inconsistent_payload" });
    expect(parseIssuedGiftCardEvent({ ...aboRow, payload: payload() })).toEqual({ ok: false, reason: "inconsistent_payload" });
    expect(parseIssuedGiftCardEvent({ ...aboRow, payload: payload({ kind: "abonnement", service: null }) })).toEqual({ ok: false, reason: "inconsistent_payload" });
    // Without the receiver's address: gift_card.sent_to_giver, any kind, to the giver only.
    const giverRow = { ...row, type: "gift_card.sent_to_giver" };
    const noAddress = { firstName: "Paul", lastName: "Martin", email: null };
    expect(parseIssuedGiftCardEvent({ ...giverRow, payload: payload({ audience: "sender", recipient: noAddress }) }).ok).toBe(true);
    expect(parseIssuedGiftCardEvent({ ...giverRow, payload: { ...abonnement, audience: "sender", recipient: noAddress } }).ok).toBe(true);
    expect(parseIssuedGiftCardEvent({ ...giverRow, payload: payload({ audience: "recipient", recipient: noAddress }) })).toEqual({ ok: false, reason: "inconsistent_payload" });
    expect(parseIssuedGiftCardEvent({ ...giverRow, payload: payload({ audience: "sender" }) })).toEqual({ ok: false, reason: "inconsistent_payload" });
    expect(parseIssuedGiftCardEvent({ ...sent, payload: payload({ audience: "sender", recipient: noAddress }) })).toEqual({ ok: false, reason: "inconsistent_payload" });
  });

  it("to the buyer of a card without the receiver's address: the giver's email, ready to hand on", () => {
    const email = renderIssuedGiftCardEmail(payload({ audience: "sender", recipient: { firstName: "Paul", lastName: "Martin", email: null } }), TEST_BRAND);
    expect(email.subject).toBe("Votre carte cadeau pour Paul Martin est prête");
  });
});
