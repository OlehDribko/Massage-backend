-- The client's acknowledgement email of a gift card request ("Demande
-- reçue", docs/gift-card-requests.md): its own outbox event type, so the CHECK
-- constraints of the outbox and of notification deliveries are widened
-- (DROP + ADD). No data changes; older releases never write or take this type.

ALTER TABLE "OutboxEvent"
    DROP CONSTRAINT "OutboxEvent_type_known",
    ADD CONSTRAINT "OutboxEvent_type_known" CHECK (
        "type" IN ('booking.created', 'booking.rescheduled', 'booking.cancelled', 'gift_card_request.created', 'gift_card_request.received', 'gift_card.issued')
    );

ALTER TABLE "NotificationDelivery"
    DROP CONSTRAINT "NotificationDelivery_event_type",
    ADD CONSTRAINT "NotificationDelivery_event_type" CHECK (
        "eventType" IN ('booking.created', 'booking.rescheduled', 'booking.cancelled', 'gift_card_request.created', 'gift_card_request.received', 'gift_card.issued')
    );
