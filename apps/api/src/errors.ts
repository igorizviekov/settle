import type { ProblemDto } from '@settle/shared';

/** A domain error that maps 1:1 to an RFC 7807 problem response with a stable code. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly title: string,
    readonly detail?: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(detail ?? title);
  }

  toProblem(): ProblemDto {
    return {
      type: `https://settle.test/problems/${this.code.toLowerCase().replaceAll('_', '-')}`,
      title: this.title,
      status: this.status,
      code: this.code,
      ...(this.detail ? { detail: this.detail } : {}),
      ...this.extra,
    };
  }
}

export const errors = {
  unauthenticated: () => new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue'),
  customerNotFound: () =>
    new AppError(404, 'CUSTOMER_NOT_FOUND', "We couldn't find an account with that email address"),
  emailMismatch: (signedInAs: string) =>
    new AppError(
      422,
      'EMAIL_MISMATCH',
      "That email doesn't match the account you're signed in with",
      `You're signed in as ${signedInAs}. Sign out to order with another email.`,
    ),
  idempotencyKeyReused: () =>
    new AppError(
      422,
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used for a different order',
      'Send a new key for a new request.',
    ),
  orderNotFound: () => new AppError(404, 'ORDER_NOT_FOUND', 'Order not found'),
  productNotFound: (productId: string) =>
    new AppError(422, 'PRODUCT_NOT_FOUND', 'A product in your basket no longer exists', undefined, { productId }),
  productUnavailableInCurrency: (productId: string, name: string, currency: string) =>
    new AppError(422, 'PRODUCT_UNAVAILABLE_IN_CURRENCY', `${name} isn't sold in ${currency}`, undefined, { productId }),
  insufficientStock: (productId: string, name: string, available: number) =>
    new AppError(
      409,
      'INSUFFICIENT_STOCK',
      available > 0 ? `Only ${available} ${name} left` : `${name} is sold out`,
      undefined,
      { productId, available: Math.max(available, 0) },
    ),
  couponInvalid: (code: string) => new AppError(422, 'COUPON_INVALID', `Coupon ${code} isn't on your account`),
  couponExpired: (code: string) => new AppError(422, 'COUPON_EXPIRED', `Coupon ${code} has expired`),
  couponNotApplicable: (code: string, category: string) =>
    new AppError(
      422,
      'COUPON_NOT_APPLICABLE',
      `Coupon ${code} only applies to ${category}, and none is in your basket`,
    ),
  couponInUse: (code: string, orderNumber: number | null, paid: boolean) =>
    new AppError(
      409,
      'COUPON_IN_USE',
      paid
        ? `Coupon ${code} was already used${orderNumber ? ` on order #${orderNumber}` : ''}`
        : `Coupon ${code} is reserved by order #${orderNumber} until its payment window ends`,
      undefined,
      { orderNumber },
    ),
  orderExpired: () => new AppError(409, 'ORDER_EXPIRED', 'The 10-minute payment window for this order has ended'),
  invalidTransition: (detail: string) =>
    new AppError(409, 'INVALID_TRANSITION', "That action isn't available for this order", detail),
};
