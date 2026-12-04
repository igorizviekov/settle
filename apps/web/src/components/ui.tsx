import {
  COUNTRY_NAMES,
  formatMoney,
  formatPercent,
  type BreakdownDto,
  type Category,
  type Currency,
  type OrderStatus,
  type PaymentStatus,
  type TimelineEventDto,
} from '@settle/shared';
import { Flex, Tag, Timeline, Typography } from 'antd';
import {
  Armchair,
  Bed,
  BookOpen,
  Cable,
  Earbuds,
  Flame,
  Headphones,
  Keyboard,
  Lamp,
  LampDesk,
  Layers,
  Library,
  Monitor,
  Mouse,
  Package,
  PlugZap,
  Router,
  Sofa,
  Speaker,
  Sprout,
  Tv,
  Usb,
  Utensils,
  Webcam,
  Archive,
  Check,
  Clock,
  TriangleAlert,
  X,
  Square,
  type LucideIcon,
} from 'lucide-react';
import { createElement, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { ApiError } from '../api';
import { colors } from '../theme';

export function Wordmark({ size = 28 }: { size?: number }) {
  return (
    <span style={{ fontSize: size, fontWeight: 800, color: colors.navy, letterSpacing: '-0.03em', lineHeight: 1 }}>
      settle
    </span>
  );
}

export function Eyebrow({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        fontSize: 13,
        letterSpacing: 2,
        color: colors.text,
        ...style,
      }}
    >
      <span style={{ width: 8, height: 8, borderRadius: 8, background: colors.mint, flex: 'none' }} aria-hidden />
      <span>{children}</span>
    </div>
  );
}

export function PageContainer({ children, narrow }: { children: ReactNode; narrow?: boolean }) {
  return (
    <div style={{ maxWidth: narrow ? 880 : 1120, margin: '0 auto', padding: '0 var(--gutter)', width: '100%' }}>
      {children}
    </div>
  );
}

export function money(minor: number, currency: Currency) {
  return formatMoney(minor, currency);
}

// ---------------------------------------------------------------------------
// Status tags
// ---------------------------------------------------------------------------

const PAYMENT_TAGS: Record<PaymentStatus, { label: string; style: CSSProperties }> = {
  awaiting_payment: {
    label: 'Awaiting payment',
    style: { color: colors.navy, borderColor: colors.navy, background: '#fff' },
  },
  failed: {
    label: 'Payment declined',
    style: { color: colors.red, borderColor: 'transparent', background: 'rgba(217,45,32,0.08)' },
  },
  paid: { label: 'Paid', style: { color: colors.mintText, borderColor: 'transparent', background: colors.mintTint } },
  refund_pending: {
    label: 'Refund processing',
    style: { color: colors.amber, borderColor: 'transparent', background: 'rgba(180,83,9,0.09)' },
  },
  refunded: { label: 'Refunded', style: { color: colors.muted, borderColor: 'transparent', background: '#F0F0F0' } },
  expired: { label: 'Expired', style: { color: colors.muted, borderColor: 'transparent', background: '#F0F0F0' } },
};

const ORDER_TAGS: Record<OrderStatus, { label: string; style: CSSProperties }> = {
  pending: { label: 'Pending', style: { color: colors.navy, borderColor: colors.hairline, background: '#fff' } },
  confirmed: {
    label: 'Confirmed',
    style: { color: colors.mintText, borderColor: 'transparent', background: colors.mintTint },
  },
  cancelled: { label: 'Cancelled', style: { color: colors.muted, borderColor: 'transparent', background: '#F0F0F0' } },
  refunded: { label: 'Refunded', style: { color: colors.muted, borderColor: 'transparent', background: '#F0F0F0' } },
};

const tagBase: CSSProperties = { fontWeight: 600, paddingInline: 10, marginInlineEnd: 0, borderRadius: 999 };

export function PaymentStatusTag({ status }: { status: PaymentStatus }) {
  const t = PAYMENT_TAGS[status];
  return <Tag style={{ ...tagBase, ...t.style }}>{t.label}</Tag>;
}

export function OrderStatusTag({ status }: { status: OrderStatus }) {
  const t = ORDER_TAGS[status];
  return <Tag style={{ ...tagBase, ...t.style }}>{t.label}</Tag>;
}

/**
 * One order line, shown the same way in checkout and on the order page: quantity × unit price,
 * any coupon discount, and the line amount excluding VAT (VAT is added in the summary below).
 */
export function LineItem(props: {
  name: string;
  category: Category | null;
  currency: Currency;
  quantity: number;
  unitPriceMinor: number | null;
  discountMinor?: number;
  error?: string | null;
  children?: ReactNode;
}) {
  const { currency, quantity, unitPriceMinor, discountMinor = 0 } = props;
  return (
    <Flex gap={12} align="flex-start">
      <ProductTile name={props.name} category={props.category} size="sm" />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600, color: colors.navy }}>{props.name}</div>
        {unitPriceMinor != null && (
          <div style={{ fontSize: 13, color: colors.muted }}>
            {quantity} × {money(unitPriceMinor, currency)} excl. VAT
            {discountMinor > 0 && <span style={{ color: colors.mintText }}> · −{money(discountMinor, currency)}</span>}
          </div>
        )}
        {props.error && <div style={{ fontSize: 13, color: colors.red }}>{props.error}</div>}
        {props.children}
      </div>
      {unitPriceMinor != null && (
        <strong style={{ color: colors.navy, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
          {money(unitPriceMinor * quantity - discountMinor, currency)}
        </strong>
      )}
    </Flex>
  );
}

const ICON_RULES: Array<[RegExp, LucideIcon]> = [
  [/corner sofa|sofa/i, Sofa],
  [/armchair|chair/i, Armchair],
  [/dining table/i, Utensils],
  [/standing desk|desk shelf/i, LampDesk],
  [/bed frame/i, Bed],
  [/bedside/i, Lamp],
  [/bookcase/i, Library],
  [/sideboard|bench/i, Archive],
  [/coffee table/i, Square],
  [/monitor/i, Monitor],
  [/headphones/i, Headphones],
  [/earbuds/i, Earbuds],
  [/speaker/i, Speaker],
  [/lamp/i, LampDesk],
  [/keyboard/i, Keyboard],
  [/mouse/i, Mouse],
  [/webcam/i, Webcam],
  [/recorder|receiver/i, Tv],
  [/wi-fi|mesh/i, Router],
  [/charger/i, PlugZap],
  [/hub|dock/i, Usb],
  [/throw|cushion|rug/i, Layers],
  [/plant/i, Sprout],
  [/notebook/i, BookOpen],
  [/candle/i, Flame],
  [/cable/i, Cable],
];

export function iconFor(name: string, category: Category | null): LucideIcon {
  return (
    ICON_RULES.find(([re]) => re.test(name))?.[1] ??
    (category === 'electronics' ? Monitor : category === 'furniture' ? Armchair : Package)
  );
}

export function ProductTile({
  name,
  category,
  size = 'md',
}: {
  name: string;
  category: Category | null;
  size?: 'sm' | 'md';
}) {
  const dims = size === 'sm' ? { box: 56, icon: 24, radius: 12 } : { box: '100%', icon: 44, radius: 14 };
  // createElement with a looked-up (module-level) icon component, not a component defined during render.
  const icon = createElement(iconFor(name, category), { size: dims.icon, strokeWidth: 1.4, color: colors.navy });
  return (
    <div
      aria-hidden
      style={{
        width: dims.box,
        height: size === 'sm' ? 56 : 150,
        borderRadius: dims.radius,
        background: colors.surface,
        display: 'grid',
        placeItems: 'center',
        flex: 'none',
        position: 'relative',
      }}
    >
      {icon}
      {size === 'md' && (
        <span
          style={{
            position: 'absolute',
            top: 14,
            right: 14,
            width: 8,
            height: 8,
            borderRadius: 8,
            background: colors.mint,
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Price breakdown
// ---------------------------------------------------------------------------

export function PriceSummary({
  breakdown,
  totalLabel = 'Total payable',
}: {
  breakdown: BreakdownDto;
  totalLabel?: string;
}) {
  const m = (minor: number) => money(minor, breakdown.currency);
  const row = (label: ReactNode, value: ReactNode, style?: CSSProperties) => (
    <Flex justify="space-between" align="baseline" gap={12} style={{ padding: '4px 0', ...style }}>
      <span>{label}</span>
      <span style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{value}</span>
    </Flex>
  );
  return (
    <div style={{ fontSize: 14 }}>
      {row(<Typography.Text type="secondary">Subtotal (excl. VAT)</Typography.Text>, m(breakdown.subtotalMinor))}
      {breakdown.discountMinor > 0 &&
        row(
          <span style={{ color: colors.mintText }}>
            Discount
            {breakdown.coupon
              ? ` · ${breakdown.coupon.code} (${breakdown.coupon.discountPercentage}%${breakdown.coupon.category ? ` off ${breakdown.coupon.category}` : ''})`
              : ''}
          </span>,
          <span style={{ color: colors.mintText }}>−{m(breakdown.discountMinor)}</span>,
        )}
      {row(
        <Typography.Text type="secondary">
          VAT {formatPercent(breakdown.vatRateBps)} · {COUNTRY_NAMES[breakdown.deliveryCountry]}
        </Typography.Text>,
        m(breakdown.vatMinor),
      )}
      <div style={{ borderTop: `1px solid ${colors.hairline}`, margin: '10px 0 6px' }} />
      {row(
        <strong style={{ color: colors.navy, fontSize: 16 }}>{totalLabel}</strong>,
        <strong style={{ color: colors.navy, fontSize: 20 }}>{m(breakdown.totalMinor)}</strong>,
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Countdown driven by the server clock, so a wrong browser clock can't mislead
// ---------------------------------------------------------------------------

export function useCountdown(expiresAt: string, serverNow: string): number {
  const [offset] = useState(() => Date.parse(serverNow) - Date.now());
  const [remaining, setRemaining] = useState(() => Date.parse(expiresAt) - (Date.now() + offset));
  useEffect(() => {
    const tick = () => setRemaining(Math.max(0, Date.parse(expiresAt) - (Date.now() + offset)));
    tick();
    const t = setInterval(tick, 250);
    return () => clearInterval(t);
  }, [expiresAt, offset]);
  return Math.max(0, remaining);
}

export function formatDuration(ms: number): string {
  const total = Math.ceil(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

/**
 * Each event gets a filled icon that says its outcome at a glance: done (green check), in progress
 * (grey clock), delayed (amber), failed (red cross), or a neutral step such as "Order placed" (navy dot).
 */
const TONE: Record<TimelineEventDto['tone'], { icon: LucideIcon | null; bg: string; label: string }> = {
  success: { icon: Check, bg: colors.mintText, label: 'Done' },
  pending: { icon: Clock, bg: '#9AA3AE', label: 'In progress' },
  warning: { icon: TriangleAlert, bg: colors.amber, label: 'Delayed' },
  error: { icon: X, bg: colors.red, label: 'Failed' },
  info: { icon: null, bg: colors.navy, label: '' },
};

function TimelineDot({ tone }: { tone: TimelineEventDto['tone'] }) {
  const t = TONE[tone];
  return (
    <span
      role={t.label ? 'img' : undefined}
      aria-label={t.label || undefined}
      style={{
        width: 20,
        height: 20,
        borderRadius: 20,
        background: t.icon ? t.bg : '#fff',
        border: t.icon ? 'none' : `5px solid ${t.bg}`,
        display: 'grid',
        placeItems: 'center',
      }}
    >
      {t.icon && createElement(t.icon, { size: 12, strokeWidth: 3, color: '#fff' })}
    </span>
  );
}

export function OrderTimeline({ events }: { events: TimelineEventDto[] }) {
  return (
    <Timeline
      items={events.map((e) => ({
        icon: <TimelineDot tone={e.tone} />,
        content: (
          <div>
            <div style={{ fontWeight: 600, color: colors.navy }}>{e.title}</div>
            {e.detail && <div style={{ color: colors.muted, fontSize: 13 }}>{e.detail}</div>}
            <div style={{ color: '#8C8C8C', fontSize: 12, marginTop: 2 }}>{formatDateTime(e.at)}</div>
          </div>
        ),
      }))}
    />
  );
}

export function formatDateTime(iso: string) {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

export function formatDate(iso: string) {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso));
}

/** Friendly copy for API problems. */
export function errorText(err: unknown): string {
  if (err instanceof ApiError)
    return err.problem.detail ? `${err.problem.title}. ${err.problem.detail}` : err.problem.title;
  return 'Something went wrong. Please try again.';
}
