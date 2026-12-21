-- The buyer's email is what the admin always has (owner's decision
-- 2026-12-21, admin mock-up « Подарункові сертифікати »): the card is sent
-- to the buyer, who hands it on; the receiver's email is optional. A card
-- keeps at least one address (giver's or receiver's): existing cards all
-- have the receiver's. The emails of a card without the receiver's address
-- are the outbox type gift_card.sent_to_giver, which releases before this
-- one skip (their payload requires it), so the type CHECKs are widened.
-- DROP + ADD; existing rows satisfy the new constraints.

ALTER TABLE "GiftCard"
    DROP CONSTRAINT "GiftCard_people",
    ADD CONSTRAINT "GiftCard_people" CHECK (
        ("personalDataErasedAt" IS NULL
            AND "recipientFirstName" IS NOT NULL AND char_length("recipientFirstName") BETWEEN 1 AND 80
            AND "recipientLastName" IS NOT NULL AND char_length("recipientLastName") BETWEEN 1 AND 80
            AND ("recipientEmail" IS NULL OR "recipientEmail" = lower("recipientEmail"))
            AND ("senderFirstName" IS NULL OR char_length("senderFirstName") BETWEEN 1 AND 80)
            AND ("senderLastName" IS NULL OR char_length("senderLastName") BETWEEN 1 AND 80)
            AND ("senderEmail" IS NULL OR "senderEmail" = lower("senderEmail"))
            AND ("senderEmail" IS NOT NULL OR "recipientEmail" IS NOT NULL))
        OR ("personalDataErasedAt" IS NOT NULL
            AND "senderFirstName" IS NULL AND "senderLastName" IS NULL AND "senderEmail" IS NULL
            AND "recipientFirstName" IS NULL AND "recipientLastName" IS NULL AND "recipientEmail" IS NULL)
    );

ALTER TABLE "OutboxEvent"
    DROP CONSTRAINT "OutboxEvent_type_known",
    ADD CONSTRAINT "OutboxEvent_type_known" CHECK (
        "type" IN ('booking.created', 'booking.rescheduled', 'booking.cancelled', 'gift_card_request.created', 'gift_card_request.received', 'gift_card.issued', 'gift_card.sent', 'gift_card.abonnement_sent', 'gift_card.sent_to_giver')
    );

ALTER TABLE "NotificationDelivery"
    DROP CONSTRAINT "NotificationDelivery_event_type",
    ADD CONSTRAINT "NotificationDelivery_event_type" CHECK (
        "eventType" IN ('booking.created', 'booking.rescheduled', 'booking.cancelled', 'gift_card_request.created', 'gift_card_request.received', 'gift_card.issued', 'gift_card.sent', 'gift_card.abonnement_sent', 'gift_card.sent_to_giver')
    );
