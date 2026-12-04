import cookie from '@fastify/cookie';
import { BANKS, COUNTRIES, CURRENCIES, ORDER_FILTERS, PAYMENT_FAILURE_REASONS, REFUND_REASONS } from '@settle/shared';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { z, ZodError } from 'zod';
import { config, instanceId } from './config.js';
import type { Db } from './db.js';
import { listCatalogue } from './domain/catalog.js';
import { findCustomerByEmail, getMe, listDemoAccounts } from './domain/customers.js';
import {
  createOrder,
  getOrderDetail,
  listOrders,
  payOrder,
  quoteOrder,
  requestRefund,
  resendConfirmation,
} from './domain/orders.js';
import { AppError, errors } from './errors.js';
import { clearSessionCookie, requireCustomerId, SESSION_COOKIE, setSessionCookie, verifySession } from './session.js';

const emailBody = z.object({ email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address')) });

const orderBody = z.object({
  items: z
    .array(z.object({ productId: z.string().min(1).max(64), quantity: z.number().int().min(1).max(99) }))
    .min(1, 'Your basket is empty')
    .max(50, 'At most 50 different items per order'),
  couponCode: z.string().trim().max(40).nullish(),
});

// Placing an order repeats the customer's email (the brief's "provide email"); it must match the session.
const createOrderBody = orderBody.extend(emailBody.shape);

const paymentBody = z.object({
  outcome: z.enum(['success', 'failure']),
  bank: z.enum(BANKS),
  failureReason: z.enum(PAYMENT_FAILURE_REASONS).optional(),
});

const refundBody = z.object({ reason: z.enum(REFUND_REASONS) });

const catalogueQuery = z.object({
  currency: z.enum(CURRENCIES).default('GBP'),
  country: z.enum(COUNTRIES).default('GB'),
});

const ordersQuery = z.object({
  status: z.enum(ORDER_FILTERS).optional(),
  cursor: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

const idempotencyKeyHeader = z.string().trim().min(8).max(100).optional();

/** An invalid UUID can't match any order: answer 404 rather than leak validation details. */
function orderIdParam(params: unknown): string {
  const parsed = z.object({ id: z.uuid() }).safeParse(params);
  if (!parsed.success) throw errors.orderNotFound();
  return parsed.data.id;
}

/** Set by the server on SIGTERM: readiness starts failing so the load balancer stops routing here. */
export interface Lifecycle {
  draining: boolean;
}

export function buildApp(
  pool: Db,
  opts: FastifyServerOptions = {},
  lifecycle: Lifecycle = { draining: false },
): FastifyInstance {
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      base: { instanceId, role: 'api' },
      redact: ['req.headers.cookie', 'res.headers["set-cookie"]'],
    },
    trustProxy: true,
    ...opts,
  });

  // JSON-only API: with text/plain removed, a cross-site form post can't trigger an action (CSRF).
  app.removeContentTypeParser('text/plain');
  app.register(cookie);

  app.addHook('onSend', async (_request, reply) => {
    reply.header('X-Instance-Id', instanceId);
  });

  app.setErrorHandler((error, request, reply) => {
    let appError: AppError;
    if (error instanceof AppError) {
      appError = error;
    } else if (error instanceof ZodError) {
      appError = new AppError(400, 'VALIDATION_ERROR', error.issues[0]?.message ?? 'Invalid request', undefined, {
        issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    } else {
      const err = error as { statusCode?: number; message?: string };
      if (err.statusCode && err.statusCode < 500) {
        // Framework errors (malformed JSON, wrong content type…) get stable codes, not Fastify internals.
        const code = { 413: 'PAYLOAD_TOO_LARGE', 415: 'UNSUPPORTED_MEDIA_TYPE' }[err.statusCode] ?? 'BAD_REQUEST';
        appError = new AppError(err.statusCode, code, err.message ?? 'Bad request');
      } else {
        request.log.error({ err: error }, 'unhandled error');
        appError = new AppError(500, 'INTERNAL_ERROR', 'Something went wrong on our side');
      }
    }
    void reply.status(appError.status).type('application/problem+json').send(appError.toProblem());
  });

  app.setNotFoundHandler((_request, reply) => {
    void reply
      .status(404)
      .type('application/problem+json')
      .send(new AppError(404, 'NOT_FOUND', 'Not found').toProblem());
  });

  app.register(
    async (api) => {
      // --- Health -------------------------------------------------------------
      api.get('/health/live', async () => ({ status: 'ok', instanceId }));
      api.get('/health/ready', async (_request, reply) => {
        if (lifecycle.draining) return reply.status(503).send({ status: 'draining', instanceId });
        try {
          await pool.query('SELECT 1');
          return { status: 'ready', instanceId };
        } catch {
          return reply.status(503).send({ status: 'unavailable', instanceId });
        }
      });

      // --- Identity (simulated) --------------------------------------------
      api.post('/auth/session', async (request, reply) => {
        const { email } = emailBody.parse(request.body);
        const customer = await findCustomerByEmail(pool, email);
        if (!customer) throw errors.customerNotFound();
        await setSessionCookie(reply, customer.id);
        return { customer: await getMe(pool, customer.id) };
      });

      api.delete('/auth/session', async (_request, reply) => {
        clearSessionCookie(reply);
        return reply.status(204).send();
      });

      api.get('/auth/demo-accounts', async () => {
        if (!config.DEMO_MODE) throw new AppError(404, 'NOT_FOUND', 'Not found');
        return listDemoAccounts(pool);
      });

      // The current session: the signed-in customer, or null. Always 200, so a signed-out visitor
      // isn't an error (and doesn't put a 401 in the browser console on every page load).
      api.get('/auth/session', async (request, reply) => {
        const customerId = await verifySession(request.cookies[SESSION_COOKIE]);
        const customer = customerId ? await getMe(pool, customerId) : null;
        if (customerId && !customer) clearSessionCookie(reply); // account no longer exists
        return { customer };
      });

      // --- Catalogue (public) -----------------------------------------------------------
      api.get('/products', async (request, reply) => {
        const { currency, country } = catalogueQuery.parse(request.query);
        // Shared caches (a CDN) may hold it briefly; browsers always revalidate, so stock
        // shown right after placing an order is never stale.
        reply.header('Cache-Control', 'public, max-age=0, s-maxage=15');
        return listCatalogue(pool, currency, country);
      });

      // --- Orders (always scoped to the signed-in customer) ---------------------------
      api.post('/orders/quote', async (request) => {
        const customerId = await requireCustomerId(request);
        return quoteOrder(pool, customerId, orderBody.parse(request.body));
      });

      api.post('/orders', async (request, reply) => {
        const customerId = await requireCustomerId(request);
        const input = createOrderBody.parse(request.body);
        const key = idempotencyKeyHeader.parse(request.headers['idempotency-key']);
        const { orderId, created } = await createOrder(pool, customerId, input, key ?? null);
        const order = await getOrderDetail(pool, customerId, orderId);
        return reply.status(created ? 201 : 200).send(order);
      });

      api.get('/orders', async (request) => {
        const customerId = await requireCustomerId(request);
        const { status, cursor, limit } = ordersQuery.parse(request.query);
        return listOrders(pool, customerId, { filter: status, cursor, limit });
      });

      api.get('/orders/:id', async (request) => {
        const customerId = await requireCustomerId(request);
        return getOrderDetail(pool, customerId, orderIdParam(request.params));
      });

      api.post('/orders/:id/payments', async (request) => {
        const customerId = await requireCustomerId(request);
        const orderId = orderIdParam(request.params);
        await payOrder(pool, customerId, orderId, paymentBody.parse(request.body));
        return getOrderDetail(pool, customerId, orderId);
      });

      api.post('/orders/:id/refund', async (request, reply) => {
        const customerId = await requireCustomerId(request);
        const orderId = orderIdParam(request.params);
        await requestRefund(pool, customerId, orderId, refundBody.parse(request.body).reason);
        return reply.status(202).send(await getOrderDetail(pool, customerId, orderId));
      });

      api.post('/orders/:id/confirmation-email', async (request, reply) => {
        const customerId = await requireCustomerId(request);
        const orderId = orderIdParam(request.params);
        await resendConfirmation(pool, customerId, orderId);
        return reply.status(202).send(await getOrderDetail(pool, customerId, orderId));
      });
    },
    { prefix: '/api' },
  );

  return app;
}
