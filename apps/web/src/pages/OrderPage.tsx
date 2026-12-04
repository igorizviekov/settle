import { COUNTRY_NAMES, formatPercent, type OrderDetailDto } from '@settle/shared';
import { Alert, Button, Card, Col, Flex, Result, Row, Skeleton, Typography } from 'antd';
import { useToast } from '../toast';
import { ArrowLeft, Clock, Mail } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError, useMe, useOrder, useResendConfirmation } from '../api';
import { EmailSignInForm } from '../components/SignInModal';
import { PayByBankModal } from '../components/PayByBankModal';
import { RefundModal } from '../components/RefundModal';
import {
  errorText,
  formatDateTime,
  formatDuration,
  LineItem,
  money,
  OrderStatusTag,
  OrderTimeline,
  PageContainer,
  PaymentStatusTag,
  PriceSummary,
  useCountdown,
} from '../components/ui';
import { useBasket, useUi } from '../store';
import { colors } from '../theme';

function PaymentWindow({ order, onPay }: { order: OrderDetailDto; onPay: () => void }) {
  const remaining = useCountdown(order.expiresAt, order.serverNow);
  const lastFailure = order.paymentStatus === 'failed' ? order.payments.at(-1) : null;
  const urgent = remaining < 120_000;
  return (
    <Card variant="outlined" style={{ borderColor: colors.navy }}>
      <Flex justify="space-between" align="center" wrap gap={16}>
        <Flex align="center" gap={14}>
          <span
            style={{
              width: 48,
              height: 48,
              borderRadius: 14,
              background: colors.mintTint,
              display: 'grid',
              placeItems: 'center',
              flex: 'none',
            }}
          >
            <Clock size={22} color={colors.navy} strokeWidth={1.6} />
          </span>
          <div>
            <div style={{ fontWeight: 700, color: colors.navy }}>
              {remaining > 0 ? 'Complete payment to confirm your order' : 'Payment window closing…'}
            </div>
            <div style={{ fontSize: 13, color: colors.muted }}>
              Items are reserved for{' '}
              <strong style={{ color: urgent ? colors.red : colors.navy, fontVariantNumeric: 'tabular-nums' }}>
                {formatDuration(remaining)}
              </strong>
              {lastFailure && ' · last attempt was declined'}
            </div>
          </div>
        </Flex>
        <Button type="primary" size="large" onClick={onPay} disabled={remaining <= 0}>
          {lastFailure ? 'Try again' : 'Pay by bank'} · {money(order.totalMinor, order.currency)}
        </Button>
      </Flex>
    </Card>
  );
}

function totalLabel(o: OrderDetailDto) {
  if (o.paymentStatus === 'refunded') return 'Total refunded';
  if (o.paidAt) return 'Total paid';
  return o.availableActions.includes('pay') ? 'Total payable' : 'Total';
}

export function OrderPage() {
  const { id = '' } = useParams();
  const basket = useBasket();
  const ui = useUi();
  const { data: me, isPending: meLoading } = useMe();
  const order = useOrder(id);
  const resend = useResendConfirmation(id);
  const message = useToast();
  const [payOpen, setPayOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);

  if (!meLoading && !me) {
    return (
      <PageContainer narrow>
        <Card variant="outlined" title="Sign in to see this order" style={{ maxWidth: 480, margin: '24px auto' }}>
          <EmailSignInForm submitLabel="Sign in" />
        </Card>
      </PageContainer>
    );
  }
  if (meLoading || order.isPending) {
    return (
      <PageContainer narrow>
        <Skeleton active paragraph={{ rows: 10 }} style={{ marginTop: 24 }} />
      </PageContainer>
    );
  }
  if (order.isError || !order.data) {
    const notFound = order.error instanceof ApiError && order.error.status === 404;
    return (
      <PageContainer narrow>
        <Result
          status={notFound ? '404' : 'error'}
          title={notFound ? 'Order not found' : "We couldn't load this order"}
          subTitle={notFound ? 'It may belong to a different account.' : errorText(order.error)}
          extra={
            <Link to="/account/orders">
              <Button type="primary">My orders</Button>
            </Link>
          }
        />
      </PageContainer>
    );
  }

  const o = order.data;
  const can = (a: OrderDetailDto['availableActions'][number]) => o.availableActions.includes(a);

  return (
    <PageContainer>
      <Link
        to="/account/orders"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          color: colors.muted,
          fontSize: 14,
          marginTop: 8,
        }}
      >
        <ArrowLeft size={16} /> My orders
      </Link>

      <Flex justify="space-between" align="flex-end" wrap gap={12} style={{ margin: '12px 0 20px' }}>
        <div>
          <Typography.Title level={2} style={{ margin: 0 }}>
            Order #{o.number}
          </Typography.Title>
          <Typography.Text type="secondary">Placed {formatDateTime(o.createdAt)}</Typography.Text>
        </div>
        <Flex gap={8} wrap>
          {/* Both statuses, unless they say the same thing (e.g. refunded/refunded). */}
          {o.status !== o.paymentStatus && <OrderStatusTag status={o.status} />}
          <PaymentStatusTag status={o.paymentStatus} />
        </Flex>
      </Flex>

      <Flex vertical gap={16}>
        {can('pay') && <PaymentWindow order={o} onPay={() => setPayOpen(true)} />}
        {o.paymentStatus === 'expired' && (
          <Alert
            type="warning"
            showIcon
            title="The payment window ended"
            description="This order wasn’t paid within 10 minutes, so it was cancelled and its items were released."
            action={
              <Button
                size="small"
                onClick={() => {
                  o.lines.forEach((l) => basket.setQuantity(l.productId, l.quantity));
                  ui.openBasket();
                }}
              >
                Add items to basket
              </Button>
            }
          />
        )}
        {o.paymentStatus === 'refund_pending' && (
          <Alert
            type={o.refundDelayed ? 'warning' : 'info'}
            showIcon
            title={o.refundDelayed ? 'Refund processing, taking longer than usual' : 'Refund processing'}
            description={
              o.refundDelayed
                ? 'Our payment provider hasn’t confirmed the refund yet. Our team has been notified and will follow up.'
                : 'We’re returning the money to your bank account. This usually takes a few seconds here.'
            }
          />
        )}
        {o.paymentStatus === 'refunded' && o.refundedAt && (
          <Alert
            type="success"
            showIcon
            title={`Refunded ${money(o.totalMinor, o.currency)} on ${formatDateTime(o.refundedAt)}`}
            description="Banks can take 5–10 working days to show it."
          />
        )}
        {o.confirmationEmail.status === 'failed' && (
          <Alert
            type="warning"
            showIcon
            icon={<Mail size={18} />}
            title="We couldn’t send your confirmation email"
            description="Your order and payment are fine. You can ask us to send it again."
            action={
              can('resend_confirmation') && (
                <Button
                  size="small"
                  loading={resend.isPending}
                  onClick={() =>
                    resend.mutate(undefined, { onSuccess: () => message.success('Confirmation email queued') })
                  }
                >
                  Resend
                </Button>
              )
            }
          />
        )}
      </Flex>

      <Row gutter={[24, 24]} style={{ marginTop: 24 }}>
        <Col xs={24} lg={15}>
          <Flex vertical gap={16}>
            <Card variant="outlined" title="Items">
              <Flex vertical gap={16}>
                {o.lines.map((l) => (
                  <LineItem
                    key={l.productId}
                    name={l.productName}
                    category={l.category}
                    currency={o.currency}
                    quantity={l.quantity}
                    unitPriceMinor={l.unitPriceMinor}
                    discountMinor={l.discountMinor}
                  />
                ))}
              </Flex>
              <div style={{ borderTop: `1px solid ${colors.hairline}`, margin: '20px 0 12px' }} />
              <PriceSummary breakdown={o} totalLabel={totalLabel(o)} />
            </Card>

            {can('refund') && (
              <Card variant="outlined">
                <Flex justify="space-between" align="center" wrap gap={12}>
                  <div>
                    <div style={{ fontWeight: 700, color: colors.navy }}>Changed your mind?</div>
                    <div style={{ fontSize: 13, color: colors.muted }}>
                      You can request a full refund of this order.
                    </div>
                  </div>
                  <Button onClick={() => setRefundOpen(true)}>Request a refund</Button>
                </Flex>
              </Card>
            )}
          </Flex>
        </Col>
        <Col xs={24} lg={9}>
          <Flex vertical gap={16}>
            <Card variant="outlined" title="Order history">
              <OrderTimeline events={o.timeline} />
            </Card>
            <Card variant="outlined" title="Details" styles={{ body: { fontSize: 14 } }}>
              <Flex vertical gap={8}>
                <Flex justify="space-between">
                  <Typography.Text type="secondary">Delivery country</Typography.Text>
                  <span>{COUNTRY_NAMES[o.deliveryCountry]}</span>
                </Flex>
                <Flex justify="space-between">
                  <Typography.Text type="secondary">Currency</Typography.Text>
                  <span>{o.currency}</span>
                </Flex>
                <Flex justify="space-between">
                  <Typography.Text type="secondary">VAT rate</Typography.Text>
                  <span>{formatPercent(o.vatRateBps)} standard</span>
                </Flex>
                {o.coupon && (
                  <Flex justify="space-between">
                    <Typography.Text type="secondary">Coupon</Typography.Text>
                    <span>
                      {o.coupon.code} · {o.coupon.discountPercentage}%
                    </span>
                  </Flex>
                )}
              </Flex>
            </Card>
          </Flex>
        </Col>
      </Row>

      <PayByBankModal order={o} open={payOpen} onClose={() => setPayOpen(false)} />
      <RefundModal order={o} open={refundOpen} onClose={() => setRefundOpen(false)} />
    </PageContainer>
  );
}
