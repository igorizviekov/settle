import {
  COUNTRY_NAMES,
  formatMoney,
  formatPercent,
  REFUND_REASON_LABELS,
  type Country,
  type Currency,
  type RefundReason,
} from '@settle/shared';
import { config } from '../config.js';
import type { Email } from './mailer.js';

export interface EmailOrder {
  id: string;
  number: number;
  customerName: string;
  email: string;
  currency: Currency;
  deliveryCountry: Country;
  vatRateBps: number;
  couponCode: string | null;
  couponDiscountBps: number | null;
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
  createdAt: Date;
  refundReason: RefundReason | null;
  lines: Array<{ productName: string; quantity: number; unitPriceMinor: number; netMinor: number }>;
}

const NAVY = '#13273F';
const MINT = '#2CD19E';
const MINT_TEXT = '#0E7C5B';
const MUTED = '#666666';

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function layout(title: string, body: string): string {
  return `<!doctype html>
<html><body style="margin:0;padding:0;background:#F6F7F5;font-family:Montserrat,Arial,Helvetica,sans-serif;color:#262626">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F6F7F5;padding:32px 12px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:18px;border:1px solid #ECECEC">
<tr><td style="padding:28px 32px 8px">
<div style="font-size:26px;font-weight:800;color:${NAVY};letter-spacing:-0.5px">settle</div>
</td></tr>
<tr><td style="padding:8px 32px 0">
<div style="font-size:13px;letter-spacing:2px;color:${MUTED}"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${MINT};margin-right:8px"></span>${escape(title.toUpperCase())}</div>
</td></tr>
<tr><td style="padding:8px 32px 32px">${body}</td></tr>
</table>
<p style="font-size:12px;color:${MUTED};margin-top:16px">Settle is a demo store · payments are simulated</p>
</td></tr></table>
</body></html>`;
}

function summaryRows(order: EmailOrder, totalLabel: string): string {
  const money = (m: number) => formatMoney(m, order.currency);
  const row = (label: string, value: string, opts: { bold?: boolean; color?: string } = {}) =>
    `<tr><td style="padding:4px 0;color:${opts.color ?? MUTED};${opts.bold ? `font-weight:700;color:${NAVY};font-size:16px` : ''}">${label}</td>
     <td align="right" style="padding:4px 0;${opts.bold ? `font-weight:700;color:${NAVY};font-size:16px` : ''}${opts.color ? `;color:${opts.color}` : ''}">${value}</td></tr>`;
  const lines = order.lines
    .map(
      (l) => `<tr><td style="padding:8px 0;border-bottom:1px solid #F0F0F0">${escape(l.productName)}<br>
        <span style="color:${MUTED};font-size:13px">${l.quantity} × ${money(l.unitPriceMinor)}</span></td>
        <td align="right" style="padding:8px 0;border-bottom:1px solid #F0F0F0;white-space:nowrap">${money(l.netMinor)}</td></tr>`,
    )
    .join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;margin-top:16px">
    ${lines}
    <tr><td colspan="2" style="height:8px"></td></tr>
    ${row('Subtotal (excl. VAT)', money(order.subtotalMinor))}
    ${order.discountMinor > 0 ? row(`Discount${order.couponCode ? ` (${escape(order.couponCode)})` : ''}`, `−${money(order.discountMinor)}`, { color: MINT_TEXT }) : ''}
    ${row(`VAT ${formatPercent(order.vatRateBps)} (${COUNTRY_NAMES[order.deliveryCountry]})`, money(order.vatMinor))}
    ${row(totalLabel, money(order.totalMinor), { bold: true })}
  </table>`;
}

const button = (href: string, label: string) =>
  `<a href="${href}" style="display:inline-block;margin-top:24px;background:${NAVY};color:#ffffff;text-decoration:none;font-weight:700;padding:14px 28px;border-radius:999px">${label}</a>`;

function firstName(name: string) {
  return name.split(' ')[0] ?? name;
}

export function orderConfirmationEmail(order: EmailOrder): Email {
  const url = `${config.APP_URL}/account/orders/${order.id}`;
  const body = `
    <h1 style="font-size:24px;line-height:1.25;color:${NAVY};margin:12px 0 8px">Thanks for your order, ${escape(firstName(order.customerName))}.</h1>
    <p style="margin:0;color:#262626;line-height:1.5">We've received your payment for order <strong>#${order.number}</strong>. Here's what you ordered.</p>
    ${summaryRows(order, 'Total paid')}
    ${button(url, 'View your order')}`;
  const text = [
    `Thanks for your order, ${firstName(order.customerName)}.`,
    `Order #${order.number}`,
    ...order.lines.map((l) => `${l.quantity} × ${l.productName}: ${formatMoney(l.netMinor, order.currency)}`),
    `Subtotal (excl. VAT): ${formatMoney(order.subtotalMinor, order.currency)}`,
    order.discountMinor ? `Discount: -${formatMoney(order.discountMinor, order.currency)}` : '',
    `VAT ${formatPercent(order.vatRateBps)}: ${formatMoney(order.vatMinor, order.currency)}`,
    `Total paid: ${formatMoney(order.totalMinor, order.currency)}`,
    url,
  ]
    .filter(Boolean)
    .join('\n');
  return {
    to: order.email,
    subject: `Order #${order.number} confirmed`,
    html: layout('Order confirmed', body),
    text,
    messageId: `<order-${order.id}-confirmation@settle.test>`,
  };
}

export function refundConfirmationEmail(order: EmailOrder): Email {
  const url = `${config.APP_URL}/account/orders/${order.id}`;
  const amount = formatMoney(order.totalMinor, order.currency);
  const reason = order.refundReason ? REFUND_REASON_LABELS[order.refundReason] : null;
  const body = `
    <h1 style="font-size:24px;line-height:1.25;color:${NAVY};margin:12px 0 8px">Your refund of ${amount} is on its way.</h1>
    <p style="margin:0;line-height:1.5">We've refunded order <strong>#${order.number}</strong> in full to the bank account you paid from.
    Banks can take 5–10 working days to show it.${reason ? ` Reason given: ${escape(reason)}.` : ''}</p>
    ${order.couponCode ? `<p style="margin:12px 0 0;color:${MUTED};font-size:13px">Coupon ${escape(order.couponCode)} used on this order isn't returned.</p>` : ''}
    ${summaryRows(order, 'Total refunded')}
    ${button(url, 'View your order')}`;
  const text = `Your refund of ${amount} for order #${order.number} is on its way. Banks can take 5–10 working days to show it.\n${url}`;
  return {
    to: order.email,
    subject: `Refund issued for order #${order.number}`,
    html: layout('Refund issued', body),
    text,
    messageId: `<order-${order.id}-refund@settle.test>`,
  };
}
