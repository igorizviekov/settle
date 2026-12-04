import { COUNTRY_NAMES } from '@settle/shared';
import { Alert, Avatar, Button, Divider, Flex, Form, Input, Modal, Typography } from 'antd';
import { useToast } from '../toast';
import { useDemoAccounts, useSignIn } from '../api';
import { useUi } from '../store';
import { colors } from '../theme';
import { errorText } from './ui';

/** Email form used by the sign-in dialog and by checkout's first step. */
export function EmailSignInForm({
  onSignedIn,
  submitLabel = 'Continue',
}: {
  onSignedIn?: () => void;
  submitLabel?: string;
}) {
  const signIn = useSignIn();
  const [form] = Form.useForm<{ email: string }>();
  const demo = useDemoAccounts(true);
  const message = useToast();

  const submit = (email: string) =>
    signIn.mutate(email, {
      onSuccess: (me) => {
        message.success(`Welcome back, ${me.name.split(' ')[0]}`);
        form.resetFields();
        onSignedIn?.();
      },
    });

  return (
    <div>
      <Form form={form} layout="vertical" requiredMark={false} onFinish={(v) => submit(v.email)}>
        <Form.Item
          name="email"
          label="Email address"
          rules={[
            { required: true, message: 'Enter your email address' },
            { type: 'email', message: 'Enter a valid email address' },
          ]}
        >
          <Input size="large" type="email" autoComplete="email" placeholder="you@example.com" autoFocus />
        </Form.Item>
        {signIn.isError && <Alert type="error" showIcon title={errorText(signIn.error)} style={{ marginBottom: 16 }} />}
        <Button type="primary" size="large" htmlType="submit" block loading={signIn.isPending}>
          {submitLabel}
        </Button>
        <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 12, marginBottom: 0 }}>
          Demo sign-in: there's no password, and orders need an existing customer account.
        </Typography.Paragraph>
      </Form>

      {!!demo.data?.length && (
        <>
          <Divider plain style={{ fontSize: 12, color: colors.muted }}>
            Or use a demo account
          </Divider>
          <Flex vertical gap={6}>
            {demo.data.map((a) => (
              <button
                key={a.email}
                type="button"
                onClick={() => submit(a.email)}
                disabled={signIn.isPending}
                className="demo-account"
              >
                <Avatar
                  size={34}
                  style={{ background: colors.surface, color: colors.navy, fontWeight: 700, fontSize: 12 }}
                >
                  {a.name
                    .split(' ')
                    .map((p) => p[0])
                    .join('')}
                </Avatar>
                <span style={{ textAlign: 'left', minWidth: 0 }}>
                  <span style={{ display: 'block', fontWeight: 600, color: colors.navy }}>
                    {a.name}{' '}
                    <span style={{ fontWeight: 500, color: colors.muted, fontSize: 12 }}>
                      · {COUNTRY_NAMES[a.deliveryCountry]} · {a.orderCurrency}
                    </span>
                  </span>
                  <span style={{ display: 'block', fontSize: 12, color: colors.muted }}>{a.note}</span>
                </span>
              </button>
            ))}
          </Flex>
        </>
      )}
    </div>
  );
}

export function SignInModal() {
  const ui = useUi();
  return (
    <Modal
      open={ui.signInOpen}
      onCancel={ui.closeSignIn}
      footer={null}
      destroyOnHidden
      width={460}
      title="Sign in to Settle"
    >
      <EmailSignInForm onSignedIn={ui.closeSignIn} submitLabel="Sign in" />
    </Modal>
  );
}
