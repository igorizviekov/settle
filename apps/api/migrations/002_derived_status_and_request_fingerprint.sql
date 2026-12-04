-- 1. Order status is derived from payment status instead of stored, so the two can never disagree.
-- 2. Idempotency keys carry a fingerprint of the request, so reusing a key for a different
--    basket is rejected instead of returning the earlier order.

DROP VIEW orders_view;
DROP INDEX orders_coupon_active;
ALTER TABLE orders DROP COLUMN status;

-- Single-use coupons: at most one order that hasn't expired may hold a coupon.
CREATE UNIQUE INDEX orders_coupon_active ON orders (coupon_id)
  WHERE coupon_id IS NOT NULL AND payment_status <> 'expired';

ALTER TABLE orders ADD COLUMN idempotency_fingerprint text;

-- Deadline-aware reads: an unpaid order past expires_at reads as expired even before the sweeper
-- has persisted it, and the order status is derived from that effective payment status.
CREATE VIEW orders_view AS
SELECT o.*,
       e.effective_payment_status,
       CASE e.effective_payment_status
         WHEN 'awaiting_payment' THEN 'pending'
         WHEN 'failed'           THEN 'pending'
         WHEN 'paid'             THEN 'confirmed'
         WHEN 'refund_pending'   THEN 'confirmed'
         WHEN 'refunded'         THEN 'refunded'
         ELSE 'cancelled'
       END AS effective_status
FROM orders o
CROSS JOIN LATERAL (
  SELECT CASE WHEN o.payment_status IN ('awaiting_payment', 'failed') AND o.expires_at <= now()
              THEN 'expired' ELSE o.payment_status END AS effective_payment_status
) e;
