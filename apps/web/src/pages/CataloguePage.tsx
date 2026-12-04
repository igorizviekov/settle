import { COUNTRY_NAMES, formatPercent, type Category, type ProductDto } from '@settle/shared';
import { Alert, Button, Card, Col, Flex, Row, Skeleton, Tag, Typography } from 'antd';
import { useToast } from '../toast';
import { FilterControl } from '../components/FilterControl';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { useCatalogue, useMe } from '../api';
import { Eyebrow, money, PageContainer, ProductTile } from '../components/ui';
import { useBasket, useMarket, useUi } from '../store';
import { colors } from '../theme';

type CategoryFilter = 'all' | Category | 'home';

const AVAILABILITY: Record<
  ProductDto['availability'],
  { label: (p: ProductDto) => string; color: string; bg: string }
> = {
  in_stock: { label: () => 'In stock', color: colors.mintText, bg: colors.mintTint },
  low_stock: { label: (p) => `Only ${p.stockLeft} left`, color: colors.amber, bg: 'rgba(180,83,9,0.09)' },
  backorder: { label: () => 'Made to order · ships later', color: colors.navy, bg: '#EEF1F5' },
  out_of_stock: { label: () => 'Sold out', color: colors.muted, bg: '#F0F0F0' },
  not_sold_in_currency: { label: () => 'Not sold in this market', color: colors.muted, bg: '#F0F0F0' },
  coming_soon: { label: () => 'Coming soon', color: colors.muted, bg: '#F0F0F0' },
};

function ProductCard({ product, currency }: { product: ProductDto; currency: 'GBP' | 'EUR' }) {
  const basket = useBasket();
  const message = useToast();
  const inBasket = basket.quantityOf(product.id);
  const availability = AVAILABILITY[product.availability];
  const canAdd = product.maxQuantity > 0 && inBasket < product.maxQuantity;

  return (
    <Card
      variant="outlined"
      style={{ height: '100%', borderColor: colors.hairline }}
      styles={{ body: { padding: 16, display: 'flex', flexDirection: 'column', height: '100%', gap: 12 } }}
    >
      <ProductTile name={product.name} category={product.category} />
      <div style={{ flex: 1 }}>
        <Typography.Title level={5} style={{ margin: 0, fontSize: 16, lineHeight: 1.35 }}>
          {product.name}
        </Typography.Title>
        <Typography.Paragraph
          type="secondary"
          ellipsis={{ rows: 2, tooltip: product.shortDescription }}
          style={{ fontSize: 13, margin: '6px 0 0' }}
        >
          {product.shortDescription}
        </Typography.Paragraph>
      </div>
      <Flex justify="space-between" align="center" gap={8} wrap>
        <div>
          {product.price ? (
            <>
              <div style={{ fontSize: 20, fontWeight: 700, color: colors.navy, fontVariantNumeric: 'tabular-nums' }}>
                {money(product.price.grossMinor, currency)}
              </div>
              <div style={{ fontSize: 11, color: colors.muted }}>incl. VAT</div>
            </>
          ) : (
            <div style={{ fontSize: 14, color: colors.muted }}>Price unavailable</div>
          )}
        </div>
        <Tag
          style={{
            borderRadius: 999,
            border: 'none',
            color: availability.color,
            background: availability.bg,
            fontWeight: 600,
            marginInlineEnd: 0,
          }}
        >
          {availability.label(product)}
        </Tag>
      </Flex>
      <Button
        type={inBasket ? 'default' : 'primary'}
        block
        disabled={!canAdd}
        icon={inBasket ? <Check size={16} /> : undefined}
        onClick={() => {
          basket.add(product.id, product.maxQuantity);
          message.success(`${product.name} added to your basket`, { duration: 1.5 });
        }}
      >
        {product.maxQuantity === 0
          ? 'Unavailable'
          : inBasket
            ? inBasket >= product.maxQuantity
              ? `${inBasket} in basket (max)`
              : `${inBasket} in basket · add another`
            : 'Add to basket'}
      </Button>
    </Card>
  );
}

export function CataloguePage() {
  const market = useMarket();
  const { data: me } = useMe();
  const catalogue = useCatalogue(market.currency, market.country);
  const ui = useUi();
  const [filter, setFilter] = useState<CategoryFilter>('all');

  const products = (catalogue.data?.products ?? []).filter((p) =>
    filter === 'all' ? true : filter === 'home' ? p.category === null : p.category === filter,
  );

  return (
    <>
      <section style={{ padding: 'clamp(24px, 6vw, 64px) 0 clamp(24px, 4vw, 40px)' }}>
        <PageContainer>
          <Eyebrow>{me ? `Welcome back, ${me.name.split(' ')[0]}` : 'Delivering across the UK and Ireland'}</Eyebrow>
          <h1 className="hero-title">
            Furniture and tech for the way you <span style={{ color: colors.mintLarge }}>live and work</span>
          </h1>
          <Typography.Paragraph style={{ fontSize: 16, maxWidth: 560, color: colors.text, marginBottom: 0 }}>
            Solid-wood pieces, quiet workspace tech and the small things that make a room feel finished.
            {catalogue.data && (
              <>
                {' '}
                Prices for {COUNTRY_NAMES[market.country]} in {market.currency}, including{' '}
                {formatPercent(catalogue.data.vatRateBps)} VAT.
              </>
            )}
          </Typography.Paragraph>
          {!me && (
            <Typography.Paragraph type="secondary" style={{ fontSize: 13, marginTop: 8 }}>
              Already a customer?{' '}
              <Button type="link" onClick={ui.openSignIn} style={{ padding: 0, height: 'auto', fontWeight: 700 }}>
                Sign in
              </Button>{' '}
              to see prices for your account and your coupons.
            </Typography.Paragraph>
          )}
        </PageContainer>
      </section>

      <PageContainer>
        <Flex justify="space-between" align="center" wrap gap={12} style={{ marginBottom: 20 }}>
          <FilterControl<CategoryFilter>
            label="Product category"
            value={filter}
            onChange={setFilter}
            options={[
              { label: 'All products', value: 'all' },
              { label: 'Furniture', value: 'furniture' },
              { label: 'Electronics', value: 'electronics' },
              { label: 'Home & accessories', value: 'home' },
            ]}
          />
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            {products.length} products
          </Typography.Text>
        </Flex>

        {catalogue.isError && <Alert type="error" showIcon title="We couldn't load the catalogue. Please refresh." />}
        <Row gutter={[16, 16]}>
          {catalogue.isPending
            ? Array.from({ length: 6 }, (_, i) => (
                <Col key={i} xs={24} sm={12} lg={8}>
                  <Card variant="outlined">
                    <Skeleton active />
                  </Card>
                </Col>
              ))
            : products.map((p) => (
                <Col key={p.id} xs={24} sm={12} lg={8}>
                  <ProductCard product={p} currency={market.currency} />
                </Col>
              ))}
        </Row>
      </PageContainer>
    </>
  );
}
