import type {
  BreakdownDto,
  CatalogueDto,
  Country,
  Currency,
  DemoAccountDto,
  MeDto,
  OrderDetailDto,
  OrderFilter,
  OrderListDto,
  PaymentFailureReason,
  ProblemDto,
  RefundReason,
  SessionDto,
} from '@settle/shared';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: ProblemDto,
  ) {
    super(problem.title);
  }
  get code() {
    return this.problem.code;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      credentials: 'same-origin',
      ...init,
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new ApiError(0, {
      type: 'about:blank',
      title: "Can't reach Settle right now. Check your connection.",
      status: 0,
      code: 'NETWORK_ERROR',
    });
  }
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(
      response.status,
      body?.code
        ? body
        : { type: 'about:blank', title: 'Something went wrong', status: response.status, code: 'HTTP_ERROR' },
    );
  }
  return body as T;
}

const post = <T>(path: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  request<T>(path, { method: 'POST', body: JSON.stringify(body), headers });

export interface BasketItem {
  productId: string;
  quantity: number;
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export const keys = {
  me: ['me'] as const,
  catalogue: (currency: Currency, country: Country) => ['catalogue', currency, country] as const,
  orders: (filter: OrderFilter | 'all') => ['orders', filter] as const,
  order: (id: string) => ['order', id] as const,
};

/** The signed-in customer, or null when signed out. */
export function useMe() {
  return useQuery({
    queryKey: keys.me,
    queryFn: async () => (await request<SessionDto>('/auth/session')).customer,
    staleTime: 30_000,
  });
}

export function useDemoAccounts(enabled: boolean) {
  return useQuery({
    queryKey: ['demo-accounts'],
    queryFn: () => request<DemoAccountDto[]>('/auth/demo-accounts').catch(() => []),
    enabled,
    staleTime: Infinity,
  });
}

export function useCatalogue(currency: Currency, country: Country) {
  return useQuery({
    queryKey: keys.catalogue(currency, country),
    queryFn: () => request<CatalogueDto>(`/products?currency=${currency}&country=${country}`),
    placeholderData: keepPreviousData,
  });
}

export function useQuote(items: BasketItem[], couponCode: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['quote', items, couponCode],
    queryFn: () => post<BreakdownDto>('/orders/quote', { items, couponCode }),
    enabled: enabled && items.length > 0,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useOrders(filter: OrderFilter | 'all') {
  const { data: me } = useMe();
  return useInfiniteQuery({
    queryKey: keys.orders(filter),
    enabled: !!me, // orders belong to a session; don't ask without one
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '10' });
      if (filter !== 'all') params.set('status', filter);
      if (pageParam) params.set('cursor', String(pageParam));
      return request<OrderListDto>(`/orders?${params}`);
    },
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.nextCursor,
  });
}

const TRANSITIONAL = new Set(['awaiting_payment', 'failed', 'refund_pending']);

/** Polls while something is still happening in the background. */
export function useOrder(id: string) {
  const { data: me } = useMe();
  return useQuery({
    queryKey: keys.order(id),
    enabled: !!me,
    queryFn: () => request<OrderDetailDto>(`/orders/${id}`),
    refetchInterval: (query) => {
      const order = query.state.data;
      if (!order) return false;
      const busy =
        (TRANSITIONAL.has(order.paymentStatus) && !order.refundDelayed) ||
        ['queued', 'retrying'].includes(order.confirmationEmail.status) ||
        ['queued', 'retrying'].includes(order.refundEmail.status);
      return busy ? 2000 : false;
    },
  });
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export function useSignIn() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (email: string) => (await post<SessionDto>('/auth/session', { email })).customer as MeDto,
    onSuccess: (me) => {
      qc.setQueryData(keys.me, me);
      void qc.invalidateQueries({ queryKey: ['orders'] });
    },
  });
}

/**
 * Signs out without ever rendering an account page in a signed-out state (no "sign in" flash, no
 * request without a session): leave for the shop first, and forget the session only once the shop
 * route has actually rendered. The router commits navigations in a transition, so clearing the
 * cache straight after navigate() would still re-render the old page signed out.
 */
export function useSignOut() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const leaving = useRef(false);

  const forgetSession = useCallback(() => {
    qc.setQueryData(keys.me, null);
    qc.removeQueries({ queryKey: ['orders'] });
    qc.removeQueries({ queryKey: ['order'] });
    qc.removeQueries({ queryKey: ['quote'] });
  }, [qc]);

  useEffect(() => {
    if (leaving.current && pathname === '/') {
      leaving.current = false;
      forgetSession();
    }
  }, [pathname, forgetSession]);

  return useMutation({
    mutationFn: () => request<void>('/auth/session', { method: 'DELETE' }),
    onSuccess: () => {
      if (pathname === '/') return forgetSession();
      leaving.current = true;
      navigate('/', { replace: true });
    },
  });
}

function useOrderMutation<V>(fn: (vars: V) => Promise<OrderDetailDto>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (order) => {
      qc.setQueryData(keys.order(order.id), order);
      void qc.invalidateQueries({ queryKey: ['orders'] });
      void qc.invalidateQueries({ queryKey: keys.me });
      void qc.invalidateQueries({ queryKey: ['catalogue'] });
    },
  });
}

export function usePlaceOrder() {
  return useOrderMutation(
    ({
      idempotencyKey,
      ...body
    }: {
      email: string;
      items: BasketItem[];
      couponCode: string | null;
      idempotencyKey: string;
    }) => post<OrderDetailDto>('/orders', body, { 'Idempotency-Key': idempotencyKey }),
  );
}

export function usePay(orderId: string) {
  return useOrderMutation(
    (vars: { outcome: 'success' | 'failure'; bank: string; failureReason?: PaymentFailureReason }) =>
      post<OrderDetailDto>(`/orders/${orderId}/payments`, vars),
  );
}

export function useRequestRefund(orderId: string) {
  return useOrderMutation((reason: RefundReason) => post<OrderDetailDto>(`/orders/${orderId}/refund`, { reason }));
}

export function useResendConfirmation(orderId: string) {
  return useOrderMutation(() => post<OrderDetailDto>(`/orders/${orderId}/confirmation-email`));
}
