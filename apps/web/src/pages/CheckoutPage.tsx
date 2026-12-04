import { CATEGORY_LABELS, type CouponDto } from '@settle/shared';
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Flex,
  Input,
  InputNumber,
  Radio,
  Row,
  Skeleton,
  Steps,
  Typography,
} from 'antd';
import { useToast } from '../toast';
import { Trash2 } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ApiError, useCatalogue, useMe, usePlaceOrder, useQuote } from '../api';
import { EmailSignInForm } from '../components/SignInModal';
import { errorText, LineItem, money, PageContainer, PriceSummary } from '../components/ui';
import { useBasket, useMarket } from '../store';
import { colors } from '../theme';

const COUPON_STATE_TEXT: Record<Exclude<CouponDto['state'], 'usable'>, (c: CouponDto) => string> = {
  expired: () => 'Expired',
  used: (c) => `Used on order #${c.orderNumber}`,
  in_use: (c) => `Reserved by order #${c.orderNumber} awaiting payment`,
};

function couponLabel(c: CouponDto) {
  return `${c.discountPercentage}% off ${c.category ? CATEGORY_LABELS[c.category].toLowerCase() : 'everything'}`;
}

export function CheckoutPage() {
  const { data: me, isPending: meLoading } = useMe();
  const basket = useBasket();
  const market = useMarket();
  const catalogue = useCatalogue(market.currency, market.country);
  const navigate = useNavigate();
  const placeOrder = usePlaceOrder();
  const message = useToast();

  const [couponCode, setCouponCode] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState('');
  // One idempotency key per distinct request: a retried or double-clicked "Place order" can't create two
  // orders, and changing the basket or coupon after a failed attempt gets a fresh key.
  const attempt = useRef<{ body: string; key: string } | null>(null);

  const quote = useQuote(basket.items, couponCode, !!me);
  const quoteError = quote.error instanceof ApiError ? quote.error : null;
  const couponError = quoteError?.code.startsWith('COUPON_') ? quoteError : null;

  const products = useMemo(() => new Map(catalogue.data?.products.map((p) => [p.id, p])), [catalogue.data]);
  const basketCategories = new Set(basket.items.map((i) => products.get(i.productId)?.category ?? null));

  if (!basket.items.length) {
    return (
      <PageContainer narrow>
        <Card variant="outlined" style={{ marginTop: 24 }}>
          <Empty description="Your basket is empty">
            <Link to="/">
              <Button type="primary">Browse the shop</Button>
            </Link>
          </Empty>
        </Card>
      </PageContainer>
    );
  }

  const submit = (email: string) => {
    const request = { email, items: basket.items, couponCode };
    const body = JSON.stringify(request);
    if (attempt.current?.body !== body) attempt.current = { body, key: crypto.randomUUID() };
    placeOrder.mutate(
      { ...request, idempotencyKey: attempt.current.key },
      {
        onSuccess: (order) => {
          navigate(`/account/orders/${order.id}`);
          basket.clear();
          attempt.current = null;
          message.success(`Order #${order.number} placed. Pay within 10 minutes to confirm it.`);
        },
      },
    );
  };

  const basketLines = (editable: boolean) =>
    catalogue.isPending ? (
      <Skeleton active avatar paragraph={{ rows: 1 }} />
    ) : (
      basket.items.map((item) => {
        const product = products.get(item.productId);
        const line = quote.data?.lines.find((l) => l.productId === item.productId);
        const lineError = quoteError?.problem.productId === item.productId ? errorText(quoteError) : null;
        return (
          <LineItem
            key={item.productId}
            name={product?.name ?? 'Unavailable item'}
            category={product?.category ?? null}
            currency={market.currency}
            quantity={item.quantity}
            unitPriceMinor={line?.unitPriceMinor ?? product?.price?.netMinor ?? null}
            discountMinor={line?.discountMinor}
            error={lineError}
          >
            {editable && (
              <Flex align="center" gap={8} style={{ marginTop: 8 }}>
                <InputNumber
                  size="small"
                  min={1}
                  max={Math.max(product?.maxQuantity ?? 99, 1)}
                  value={item.quantity}
                  onChange={(v) => v && basket.setQuantity(item.productId, v)}
                  aria-label={`Quantity of ${product?.name ?? 'item'}`}
                  style={{ width: 72 }}
                />
                <Button
                  type="text"
                  size="small"
                  icon={<Trash2 size={15} />}
                  onClick={() => basket.remove(item.productId)}
                  aria-label="Remove item"
                />
              </Flex>
            )}
          </LineItem>
        );
      })
    );

  return (
    <PageContainer>
      <Typography.Title level={2} style={{ marginTop: 8 }}>
        Checkout
      </Typography.Title>
      <Steps
        current={me ? 1 : 0}
        size="small"
        responsive={false}
        titlePlacement="vertical"
        style={{ maxWidth: 480, marginBottom: 28 }}
        items={[{ title: 'Your email' }, { title: 'Review' }, { title: 'Pay by bank' }]}
      />

      {!me ? (
        <Row gutter={[24, 24]}>
          <Col xs={24} md={13} lg={11}>
            <Card variant="outlined" title="Who's ordering?" loading={meLoading}>
              <Typography.Paragraph type="secondary">
                Enter the email address on your Settle account. Your account sets the currency, delivery country and
                coupons for this order.
              </Typography.Paragraph>
              <EmailSignInForm />
            </Card>
          </Col>
          <Col xs={24} md={11} lg={{ span: 10, offset: 3 }}>
            <Card variant="outlined" title={`Your basket · ${basket.count} ${basket.count === 1 ? 'item' : 'items'}`}>
              <Flex vertical gap={16}>
                {basketLines(false)}
              </Flex>
              <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: '16px 0 0' }}>
                Prices are shown excluding VAT. Your coupons and final VAT are applied once we know your account.
              </Typography.Paragraph>
            </Card>
          </Col>
        </Row>
      ) : (
        <Row gutter={[24, 24]}>
          <Col xs={{ span: 24, order: 2 }} lg={{ span: 14, order: 1 }}>
            <Flex vertical gap={16}>
              <Card variant="outlined" title={`Your basket · ${basket.count} ${basket.count === 1 ? 'item' : 'items'}`}>
                <Flex vertical gap={16}>
                  {basketLines(true)}
                </Flex>
              </Card>

              <Card variant="outlined" title="Coupon">
                <Radio.Group
                  value={couponCode ?? ''}
                  onChange={(e) => setCouponCode(e.target.value || null)}
                  style={{ width: '100%' }}
                >
                  <Flex vertical gap={8}>
                    <Radio value="" className="choice">
                      No coupon
                    </Radio>
                    {me.coupons.map((c) => {
                      const categoryMissing = c.category !== null && !basketCategories.has(c.category);
                      const disabled = c.state !== 'usable' || categoryMissing;
                      const reason =
                        c.state !== 'usable'
                          ? COUPON_STATE_TEXT[c.state](c)
                          : categoryMissing
                            ? `Add ${CATEGORY_LABELS[c.category!].toLowerCase()} to use it`
                            : null;
                      return (
                        <Radio key={c.code} value={c.code} disabled={disabled} className="choice">
                          <span style={{ fontWeight: 700, color: disabled ? colors.muted : colors.navy }}>
                            {c.code}
                          </span>{' '}
                          <span style={{ color: disabled ? colors.muted : colors.mintText }}>· {couponLabel(c)}</span>
                          {reason && <div style={{ fontSize: 12, color: colors.muted }}>{reason}</div>}
                        </Radio>
                      );
                    })}
                  </Flex>
                </Radio.Group>
                <Flex gap={8} style={{ marginTop: 16 }}>
                  <Input
                    placeholder="Have a code?"
                    value={codeInput}
                    onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                    onPressEnter={() => codeInput.trim() && setCouponCode(codeInput.trim())}
                    aria-label="Coupon code"
                  />
                  <Button
                    onClick={() => codeInput.trim() && setCouponCode(codeInput.trim())}
                    disabled={!codeInput.trim()}
                  >
                    Apply
                  </Button>
                </Flex>
                {couponError && (
                  <Alert
                    type="warning"
                    showIcon
                    title={couponError.problem.title}
                    style={{ marginTop: 12 }}
                    action={
                      <Button size="small" type="text" onClick={() => setCouponCode(null)}>
                        Remove
                      </Button>
                    }
                  />
                )}
              </Card>
            </Flex>
          </Col>

          <Col xs={{ span: 24, order: 1 }} lg={{ span: 10, order: 2 }}>
            <div style={{ position: 'sticky', top: 96 }}>
              <Card variant="outlined" title="Order summary">
                <Typography.Paragraph type="secondary" style={{ fontSize: 13 }}>
                  Ordering as <strong style={{ color: colors.navy }}>{me.email}</strong>
                </Typography.Paragraph>
                {quote.isPending && !quote.data ? (
                  <Skeleton active paragraph={{ rows: 4 }} />
                ) : quote.data ? (
                  <div style={{ opacity: quote.isFetching || quoteError ? 0.5 : 1, transition: 'opacity .2s' }}>
                    <PriceSummary breakdown={quote.data} />
                  </div>
                ) : null}
                {quoteError && !couponError && (
                  <Alert type="error" showIcon title={errorText(quoteError)} style={{ marginTop: 12 }} />
                )}
                {placeOrder.isError && (
                  <Alert type="error" showIcon title={errorText(placeOrder.error)} style={{ marginTop: 12 }} />
                )}
                <Button
                  type="primary"
                  size="large"
                  block
                  style={{ marginTop: 16 }}
                  disabled={!quote.data || !!quoteError || quote.isFetching}
                  loading={placeOrder.isPending}
                  onClick={() => submit(me.email)}
                >
                  Place order
                  {quote.data && !quoteError ? ` · ${money(quote.data.totalMinor, quote.data.currency)}` : ''}
                </Button>
                <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 12, marginBottom: 0 }}>
                  Placing the order reserves your items for 10 minutes while you pay by bank.
                </Typography.Paragraph>
              </Card>
            </div>
          </Col>
        </Row>
      )}
    </PageContainer>
  );
}
