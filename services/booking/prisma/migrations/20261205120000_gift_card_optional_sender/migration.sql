-- The giver of an issued gift card is optional (owner's decision 2026-12-02,
-- docs/gift-card-requests.md, "Видача карти"): each of the giver's name, last
-- name and email may be missing while the receiver's stay required. The
-- emails of a card are written as the new outbox type gift_card.sent, which
-- releases before this one skip (they handle gift_card.issued with a complete
-- giver only), so the type CHECKs are widened. DROP + ADD; existing rows
-- satisfy the new constraints (they are stricter cases of them).

ALTER TABLE "GiftCard"
    DROP CONSTRAINT "GiftCard_people",
    ADD CONSTRAINT "GiftCard_people" CHECK (
        ("personalDataErasedAt" IS NULL
            AND char_length("recipientFirstName") BETWEEN 1 AND 80 AND char_length("recipientLastName") BETWEEN 1 AND 80
            AND "recipientEmail" = lower("recipientEmail")
            AND ("senderFirstName" IS NULL OR char_length("senderFirstName") BETWEEN 1 AND 80)
            AND ("senderLastName" IS NULL OR char_length("senderLastName") BETWEEN 1 AND 80)
            AND ("senderEmail" IS NULL OR "senderEmail" = lower("senderEmail")))
        OR ("personalDataErasedAt" IS NOT NULL
            AND "senderFirstName" IS NULL AND "senderLastName" IS NULL AND "senderEmail" IS NULL
            AND "recipientFirstName" IS NULL AND "recipientLastName" IS NULL AND "recipientEmail" IS NULL)
    );

ALTER TABLE "OutboxEvent"
    DROP CONSTRAINT "OutboxEvent_type_known",
    ADD CONSTRAINT "OutboxEvent_type_known" CHECK (
        "type" IN ('booking.created', 'booking.rescheduled', 'booking.cancelled', 'gift_card_request.created', 'gift_card_request.received', 'gift_card.issued', 'gift_card.sent')
    );

ALTER TABLE "NotificationDelivery"
    DROP CONSTRAINT "NotificationDelivery_event_type",
    ADD CONSTRAINT "NotificationDelivery_event_type" CHECK (
        "eventType" IN ('booking.created', 'booking.rescheduled', 'booking.cancelled', 'gift_card_request.created', 'gift_card_request.received', 'gift_card.issued', 'gift_card.sent')
    );
