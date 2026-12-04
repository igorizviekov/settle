import type { OrderFilter, OrderSummaryDto } from '@settle/shared';
import { Alert, Button, Card, Empty, Flex, Grid, Skeleton, Table, Typography } from 'antd';
import { FilterControl } from '../components/FilterControl';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMe, useOrders } from '../api';
import { EmailSignInForm } from '../components/SignInModal';
import { errorText, formatDate, money, PageContainer, PaymentStatusTag } from '../components/ui';
import { colors } from '../theme';

type Filter = OrderFilter | 'all';

const FILTERS: Array<{ label: string; value: Filter }> = [
  { label: 'All', value: 'all' },
  { label: 'Awaiting payment', value: 'awaiting_payment' },
  { label: 'Paid', value: 'paid' },
  { label: 'Refunded', value: 'refunded' },
  { label: 'Cancelled', value: 'cancelled' },
];

function itemsSummary(o: OrderSummaryDto) {
  const [first, ...rest] = o.itemNames;
  return rest.length ? `${first} + ${rest.length} more` : (first ?? '');
}

const isStruck = (o: OrderSummaryDto) => o.paymentStatus === 'expired';

function OrderCard({ order }: { order: OrderSummaryDto }) {
  return (
    <Link to={`/account/orders/${order.id}`} style={{ color: 'inherit' }}>
      <Card variant="outlined" hoverable styles={{ body: { padding: 16 } }}>
        <Flex justify="space-between" align="flex-start" gap={12}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 700, color: colors.navy }}>#{order.number}</div>
            <div style={{ fontSize: 13, color: colors.muted }}>
              {formatDate(order.createdAt)} · {order.itemCount} {order.itemCount === 1 ? 'item' : 'items'}
            </div>
            <div
              style={{ fontSize: 13, marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            >
              {itemsSummary(order)}
            </div>
          </div>
          <Flex vertical align="flex-end" gap={6}>
            <strong style={{ color: colors.navy, textDecoration: isStruck(order) ? 'line-through' : undefined }}>
              {money(order.totalMinor, order.currency)}
            </strong>
            <PaymentStatusTag status={order.paymentStatus} />
          </Flex>
        </Flex>
      </Card>
    </Link>
  );
}

export function OrdersPage() {
  const { data: me, isPending: meLoading } = useMe();
  const [filter, setFilter] = useState<Filter>('all');
  const orders = useOrders(filter);
  const screens = Grid.useBreakpoint();
  const navigate = useNavigate();

  if (meLoading)
    return (
      <PageContainer>
        <Skeleton active style={{ marginTop: 24 }} />
      </PageContainer>
    );
  if (!me) {
    return (
      <PageContainer narrow>
        <Card variant="outlined" title="Sign in to see your orders" style={{ maxWidth: 480, margin: '24px auto' }}>
          <EmailSignInForm submitLabel="Sign in" />
        </Card>
      </PageContainer>
    );
  }

  const rows = orders.data?.pages.flatMap((p) => p.orders) ?? [];

  return (
    <PageContainer>
      <Flex justify="space-between" align="flex-end" wrap gap={12} style={{ margin: '8px 0 20px' }}>
        <div>
          <Typography.Title level={2} style={{ margin: 0 }}>
            My orders
          </Typography.Title>
          <Typography.Text type="secondary">
            {me.completedOrdersCount} completed · {me.abandonedOrdersCount} not paid in time
          </Typography.Text>
        </div>
        <FilterControl<Filter> label="Order status" value={filter} onChange={setFilter} options={FILTERS} />
      </Flex>

      {orders.isError && <Alert type="error" showIcon title={errorText(orders.error)} style={{ marginBottom: 16 }} />}

      {orders.isPending ? (
        <Skeleton active paragraph={{ rows: 6 }} />
      ) : !rows.length ? (
        <Card variant="outlined">
          <Empty description={filter === 'all' ? 'No orders yet' : 'No orders here'}>
            <Link to="/">
              <Button type="primary">Start shopping</Button>
            </Link>
          </Empty>
        </Card>
      ) : screens.md ? (
        <Card variant="outlined" styles={{ body: { padding: 0 } }}>
          <Table<OrderSummaryDto>
            rowKey="id"
            dataSource={rows}
            pagination={false}
            onRow={(o) => ({ onClick: () => navigate(`/account/orders/${o.id}`), style: { cursor: 'pointer' } })}
            columns={[
              {
                title: 'Order',
                dataIndex: 'number',
                render: (n: number, o) => (
                  <Link to={`/account/orders/${o.id}`} style={{ fontWeight: 700 }}>
                    #{n}
                  </Link>
                ),
              },
              { title: 'Placed', dataIndex: 'createdAt', render: (d: string) => formatDate(d) },
              {
                title: 'Items',
                key: 'items',
                render: (_, o) => (
                  <span>
                    {itemsSummary(o)} <Typography.Text type="secondary">· {o.itemCount}</Typography.Text>
                  </span>
                ),
                ellipsis: true,
              },
              {
                title: 'Status',
                dataIndex: 'paymentStatus',
                render: (_, o) => <PaymentStatusTag status={o.paymentStatus} />,
              },
              {
                title: 'Total',
                key: 'total',
                align: 'right',
                render: (_, o) => (
                  <strong
                    style={{
                      color: colors.navy,
                      textDecoration: isStruck(o) ? 'line-through' : undefined,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {money(o.totalMinor, o.currency)}
                  </strong>
                ),
              },
            ]}
          />
        </Card>
      ) : (
        <Flex vertical gap={10}>
          {rows.map((o) => (
            <OrderCard key={o.id} order={o} />
          ))}
        </Flex>
      )}

      {orders.hasNextPage && (
        <Flex justify="center" style={{ marginTop: 20 }}>
          <Button onClick={() => orders.fetchNextPage()} loading={orders.isFetchingNextPage}>
            Load more
          </Button>
        </Flex>
      )}
    </PageContainer>
  );
}
