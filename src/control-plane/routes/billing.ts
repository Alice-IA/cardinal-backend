import type { FastifyInstance } from 'fastify';
import {
  createPaymentRequestSchema,
  redeemPromoCodeSchema,
} from '../../modules/billing/billing.schema';
import {
  cancelUserSubscription,
  createUserPayment,
  getUserSubscription,
  listUserPayments,
  redeemPromoCode,
  resumeUserSubscription,
} from '../../modules/billing/billing.service';
import {
  createStripeCheckoutSession,
  type StripeDeps,
} from '../../modules/billing/stripe.service';
import { authUser } from '../plugins/auth-user';

const subscriptionProperties = {
  status: { type: 'string' },
  source: { type: 'string' },
  periodStart: { type: 'string', format: 'date-time' },
  periodEnd: { type: 'string', format: 'date-time' },
  daysRemaining: { type: 'integer' },
  cancelAtPeriodEnd: { type: 'boolean' },
};

const paymentRequestProperties = {
  id: { type: 'string' },
  userId: { type: 'string' },
  amountCents: { type: 'integer' },
  currency: { type: 'string' },
  method: { type: 'string' },
  reference: { type: 'string' },
  note: { type: 'string', nullable: true },
  status: { type: 'string' },
  reviewedBy: { type: 'string', nullable: true },
  reviewedAt: { type: 'string', format: 'date-time', nullable: true },
  createdAt: { type: 'string', format: 'date-time' },
  updatedAt: { type: 'string', format: 'date-time' },
};

const getSubscriptionSchema = {
  description: 'Obtiene la suscripción actual del usuario (o null si no tiene)',
  security: [{ bearerAuth: [] }],
  response: {
    200: {
      type: 'object',
      properties: {
        subscription: {
          type: 'object',
          nullable: true,
          properties: subscriptionProperties,
        },
      },
      required: ['subscription'],
    },
  },
};

const mutateSubscriptionSchema = {
  description: 'Actualiza la bandera cancelAtPeriodEnd de la suscripción vigente',
  security: [{ bearerAuth: [] }],
  response: {
    200: {
      type: 'object',
      properties: {
        subscription: {
          type: 'object',
          properties: subscriptionProperties,
        },
      },
      required: ['subscription'],
    },
  },
};

const listPaymentsSchema = {
  description: 'Lista las solicitudes de pago manual del usuario',
  security: [{ bearerAuth: [] }],
  response: {
    200: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: paymentRequestProperties,
          },
        },
      },
      required: ['items'],
    },
  },
};

const createPaymentSchema = {
  description: 'Registra una solicitud de pago manual del usuario',
  security: [{ bearerAuth: [] }],
  response: {
    201: {
      type: 'object',
      properties: {
        payment: {
          type: 'object',
          properties: paymentRequestProperties,
        },
      },
      required: ['payment'],
    },
  },
};

const getUsageSchema = {
  description: 'Estado de medición de uso de la cuenta',
  security: [{ bearerAuth: [] }],
  response: {
    200: {
      type: 'object',
      properties: {
        configured: { type: 'boolean' },
      },
      required: ['configured'],
    },
  },
};

const redeemPromoSchema = {
  description: 'Canjea un código promocional para el usuario autenticado',
  security: [{ bearerAuth: [] }],
  response: {
    200: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        periodEnd: { type: 'string', format: 'date-time' },
      },
      required: ['status', 'periodEnd'],
    },
  },
};

const checkoutSchema = {
  description: 'Inicia una sesión de Stripe Checkout para suscripción con tarjeta',
  security: [{ bearerAuth: [] }],
  response: {
    200: {
      type: 'object',
      properties: {
        url: { type: 'string' },
      },
      required: ['url'],
    },
    409: {
      type: 'object',
      properties: {
        error: {
          type: 'object',
          properties: {
            code: { type: 'string' },
            message: { type: 'string' },
          },
          required: ['code', 'message'],
        },
        subscription: {
          type: 'object',
          properties: subscriptionProperties,
        },
      },
      required: ['error', 'subscription'],
    },
  },
};

export function registerBillingRoutes(
  app: FastifyInstance,
  stripeDeps?: Partial<StripeDeps>,
): void {
  // GET /api/billing/subscription
  app.get(
    '/api/billing/subscription',
    { schema: getSubscriptionSchema, preHandler: authUser },
    async (request) => getUserSubscription(request.userId),
  );

  // POST /api/billing/checkout
  app.post(
    '/api/billing/checkout',
    { schema: checkoutSchema, preHandler: authUser },
    async (request, reply) => {
      const result = await createStripeCheckoutSession(request.userId, stripeDeps);
      if (!result.ok) {
        return reply.code(409).send({
          error: {
            code: 'CONFLICT',
            message: `Ya tienes una suscripción vigente (${result.subscription.status})`,
          },
          subscription: result.subscription,
        });
      }
      return { url: result.url };
    },
  );

  // POST /api/billing/subscription/cancel
  app.post(
    '/api/billing/subscription/cancel',
    { schema: mutateSubscriptionSchema, preHandler: authUser },
    async (request) => cancelUserSubscription(request.userId, stripeDeps),
  );

  // POST /api/billing/subscription/resume
  app.post(
    '/api/billing/subscription/resume',
    { schema: mutateSubscriptionSchema, preHandler: authUser },
    async (request) => resumeUserSubscription(request.userId, stripeDeps),
  );

  // GET /api/billing/payments
  app.get(
    '/api/billing/payments',
    { schema: listPaymentsSchema, preHandler: authUser },
    async (request) => listUserPayments(request.userId),
  );

  // POST /api/billing/payments
  app.post(
    '/api/billing/payments',
    { schema: createPaymentSchema, preHandler: authUser },
    async (request, reply) => {
      const input = createPaymentRequestSchema.parse(request.body);
      const result = await createUserPayment(request.userId, input);
      reply.code(201).send(result);
    },
  );

  // GET /api/billing/usage
  app.get(
    '/api/billing/usage',
    { schema: getUsageSchema, preHandler: authUser },
    async () => ({ configured: false }),
  );

  // POST /api/billing/redeem (reutiliza la misma lógica que /billing/redeem en Express)
  app.post(
    '/api/billing/redeem',
    { schema: redeemPromoSchema, preHandler: authUser },
    async (request) => {
      const input = redeemPromoCodeSchema.parse(request.body);
      return redeemPromoCode(request.userId, input);
    },
  );
}
