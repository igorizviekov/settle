import { REFUND_REASON_LABELS, REFUND_REASONS, type OrderDetailDto, type RefundReason } from '@settle/shared';
import { Alert, Button, Flex, Form, Modal, Select, Typography } from 'antd';
import { useToast } from '../toast';
import { useRequestRefund } from '../api';
import { colors } from '../theme';
import { errorText, money } from './ui';

/** Self-service full refund with a required reason. */
export function RefundModal({ order, open, onClose }: { order: OrderDetailDto; open: boolean; onClose: () => void }) {
  const refund = useRequestRefund(order.id);
  const [form] = Form.useForm<{ reason: RefundReason }>();
  const message = useToast();

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      destroyOnHidden
      width={480}
      title={`Refund order #${order.number}`}
    >
      <Form
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={({ reason }) =>
          refund.mutate(reason, {
            onSuccess: () => {
              message.success('Refund requested. We’ll email you when it’s issued.');
              onClose();
            },
          })
        }
      >
        <Flex justify="space-between" align="baseline" style={{ marginBottom: 16 }}>
          <span>Full refund</span>
          <strong style={{ fontSize: 22, color: colors.navy }}>{money(order.totalMinor, order.currency)}</strong>
        </Flex>
        <Form.Item
          name="reason"
          label="Why are you requesting a refund?"
          rules={[{ required: true, message: 'Choose a reason' }]}
        >
          <Select
            placeholder="Choose a reason"
            options={REFUND_REASONS.map((r) => ({ value: r, label: REFUND_REASON_LABELS[r] }))}
            size="large"
          />
        </Form.Item>
        <Alert
          type="info"
          showIcon
          title="What happens next"
          description={
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              <li>The money goes back to the bank account you paid from.</li>
              <li>Banks can take 5–10 working days to show it.</li>
              {order.coupon && <li>Coupon {order.coupon.code} used on this order isn’t returned.</li>}
            </ul>
          }
          style={{ marginBottom: 16 }}
        />
        {refund.isError && <Alert type="error" showIcon title={errorText(refund.error)} style={{ marginBottom: 16 }} />}
        <Flex gap={8} justify="flex-end">
          <Button onClick={onClose}>Keep my order</Button>
          <Button type="primary" htmlType="submit" loading={refund.isPending}>
            Request refund
          </Button>
        </Flex>
        <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 12, marginBottom: 0 }}>
          Refunds are processed automatically. Partial refunds aren’t available.
        </Typography.Paragraph>
      </Form>
    </Modal>
  );
}
