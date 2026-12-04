import { Button, Drawer, Empty, Flex, Grid, InputNumber, Typography } from 'antd';
import { Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router';
import { useCatalogue } from '../api';
import { useBasket, useMarket, useUi } from '../store';
import { colors } from '../theme';
import { money, ProductTile } from './ui';

export function BasketDrawer() {
  const ui = useUi();
  const basket = useBasket();
  const market = useMarket();
  const catalogue = useCatalogue(market.currency, market.country);
  const navigate = useNavigate();
  const screens = Grid.useBreakpoint();

  const products = new Map(catalogue.data?.products.map((p) => [p.id, p]));
  const lines = basket.items.map((i) => ({ ...i, product: products.get(i.productId) }));
  const total = lines.reduce((sum, l) => sum + (l.product?.price ? l.product.price.grossMinor * l.quantity : 0), 0);
  const hasUnavailable = lines.some((l) => !l.product?.price || l.product.maxQuantity === 0);

  return (
    <Drawer
      open={ui.basketOpen}
      onClose={ui.closeBasket}
      title={`Basket${basket.count ? ` · ${basket.count}` : ''}`}
      size={screens.sm ? 420 : '100%'}
      footer={
        basket.items.length ? (
          <Flex vertical gap={12} style={{ padding: '8px 0' }}>
            <Flex justify="space-between" align="baseline">
              <span>
                Total{' '}
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  incl. VAT
                </Typography.Text>
              </span>
              <strong style={{ fontSize: 20, color: colors.navy }}>{money(total, market.currency)}</strong>
            </Flex>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Discounts and your final VAT are confirmed at checkout.
            </Typography.Text>
            <Button
              type="primary"
              size="large"
              block
              disabled={hasUnavailable}
              onClick={() => {
                ui.closeBasket();
                navigate('/checkout');
              }}
            >
              Go to checkout
            </Button>
          </Flex>
        ) : null
      }
    >
      {!basket.items.length ? (
        <Empty description="Your basket is empty" style={{ marginTop: 48 }}>
          <Button onClick={ui.closeBasket}>Keep shopping</Button>
        </Empty>
      ) : (
        <Flex vertical gap={16}>
          {lines.map(({ productId, quantity, product }) => (
            <Flex key={productId} gap={12} align="flex-start">
              <ProductTile name={product?.name ?? ''} category={product?.category ?? null} size="sm" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, color: colors.navy }}>{product?.name ?? 'Unavailable item'}</div>
                {product?.price ? (
                  <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                    {money(product.price.grossMinor, market.currency)} each
                  </Typography.Text>
                ) : (
                  <Typography.Text type="danger" style={{ fontSize: 13 }}>
                    Not sold in {market.currency}: remove to continue
                  </Typography.Text>
                )}
                {product && product.price && product.maxQuantity === 0 && (
                  <div>
                    <Typography.Text type="danger" style={{ fontSize: 13 }}>
                      Sold out: remove to continue
                    </Typography.Text>
                  </div>
                )}
                <Flex align="center" gap={8} style={{ marginTop: 8 }}>
                  <InputNumber
                    size="small"
                    min={1}
                    max={Math.max(product?.maxQuantity ?? 1, 1)}
                    value={quantity}
                    onChange={(v) => v && basket.setQuantity(productId, v)}
                    aria-label="Quantity"
                    style={{ width: 72 }}
                  />
                  <Button
                    type="text"
                    size="small"
                    icon={<Trash2 size={15} />}
                    onClick={() => basket.remove(productId)}
                    aria-label="Remove"
                  />
                </Flex>
              </div>
              {product?.price && (
                <strong style={{ color: colors.navy, whiteSpace: 'nowrap' }}>
                  {money(product.price.grossMinor * quantity, market.currency)}
                </strong>
              )}
            </Flex>
          ))}
        </Flex>
      )}
    </Drawer>
  );
}
