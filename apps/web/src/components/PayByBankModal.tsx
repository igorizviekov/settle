import {
  BANKS,
  PAYMENT_FAILURE_LABELS,
  PAYMENT_FAILURE_REASONS,
  type OrderDetailDto,
  type PaymentFailureReason,
} from '@settle/shared';
import { Alert, Button, Flex, Input, Modal, Select, Typography } from 'antd';
import { useToast } from '../toast';
import { Landmark, Search, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { usePay } from '../api';
import { colors } from '../theme';
import { errorText, formatDuration, money, useCountdown } from './ui';

/**
 * Simulated pay-by-bank (Open Banking) flow. Collects no credentials or account
 * details: the customer picks a bank, then approves or declines as they would in their banking app.
 */
export function PayByBankModal({
  order,
  open,
  onClose,
}: {
  order: OrderDetailDto;
  open: boolean;
  onClose: () => void;
}) {
  const [bank, setBank] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [reason, setReason] = useState<PaymentFailureReason>('rejected_by_bank');
  const pay = usePay(order.id);
  const remaining = useCountdown(order.expiresAt, order.serverNow);
  const message = useToast();

  const close = () => {
    setBank(null);
    setSearch('');
    pay.reset();
    onClose();
  };

  const submit = (outcome: 'success' | 'failure') =>
    pay.mutate(
      { outcome, bank: bank!, failureReason: outcome === 'failure' ? reason : undefined },
      {
        onSuccess: (updated) => {
          if (updated.paymentStatus === 'paid') message.success('Payment received. Your order is confirmed.');
          else message.warning('Payment declined. You can try again before the window closes.');
          close();
        },
      },
    );

  const banks = BANKS.filter((b) => b.toLowerCase().includes(search.toLowerCase()));

  return (
    <Modal
      open={open}
      onCancel={close}
      footer={null}
      destroyOnHidden
      width={480}
      title={`Pay ${money(order.totalMinor, order.currency)} by bank`}
    >
      <Alert
        type="info"
        showIcon
        title="Simulated Open Banking payment: no money moves and no bank details are collected."
        style={{ marginBottom: 16 }}
      />
      <Typography.Text strong style={{ display: 'block', marginBottom: 12, color: colors.navy }}>
        {bank ? `Step 2 of 2 · Approve in your app` : 'Step 1 of 2 · Choose your bank'}
      </Typography.Text>

      {!bank ? (
        <Flex vertical gap={12}>
          <Input
            prefix={<Search size={16} color={colors.muted} />}
            placeholder="Search banks"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            autoFocus
          />
          <div style={{ maxHeight: 300, overflowY: 'auto', border: `1px solid ${colors.hairline}`, borderRadius: 12 }}>
            {banks.map((b) => (
              <button key={b} type="button" className="bank-row" onClick={() => setBank(b)}>
                <span className="bank-mark">
                  <Landmark size={16} strokeWidth={1.6} />
                </span>
                {b}
              </button>
            ))}
            {!banks.length && (
              <Typography.Paragraph type="secondary" style={{ padding: 16, margin: 0 }}>
                No bank matches “{search}”.
              </Typography.Paragraph>
            )}
          </div>
        </Flex>
      ) : (
        <Flex vertical gap={16} align="stretch">
          <Flex vertical align="center" gap={8} style={{ padding: '12px 0', textAlign: 'center' }}>
            <span
              style={{
                width: 56,
                height: 56,
                borderRadius: 16,
                background: colors.mintTint,
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <Smartphone size={26} color={colors.navy} strokeWidth={1.5} />
            </span>
            <div style={{ fontWeight: 700, color: colors.navy, fontSize: 16 }}>
              Approve the payment in your {bank} app
            </div>
            <Typography.Text type="secondary" style={{ fontSize: 13 }}>
              {money(order.totalMinor, order.currency)} to Settle · order #{order.number} · {formatDuration(remaining)}{' '}
              left
            </Typography.Text>
          </Flex>
          {pay.isError && <Alert type="error" showIcon title={errorText(pay.error)} />}
          <Button
            type="primary"
            size="large"
            block
            loading={pay.isPending && pay.variables?.outcome === 'success'}
            onClick={() => submit('success')}
          >
            Approve payment
          </Button>
          <Flex gap={8}>
            <Select
              value={reason}
              onChange={setReason}
              options={PAYMENT_FAILURE_REASONS.map((r) => ({ value: r, label: PAYMENT_FAILURE_LABELS[r] }))}
              style={{ flex: 1, minWidth: 0 }}
              aria-label="Decline reason"
            />
            <Button
              danger
              loading={pay.isPending && pay.variables?.outcome === 'failure'}
              onClick={() => submit('failure')}
            >
              Decline
            </Button>
          </Flex>
          <Button type="link" onClick={() => setBank(null)} style={{ alignSelf: 'center' }}>
            Choose a different bank
          </Button>
        </Flex>
      )}
    </Modal>
  );
}
