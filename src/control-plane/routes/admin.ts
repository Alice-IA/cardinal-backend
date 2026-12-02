import type { FastifyInstance } from 'fastify';
import {
  adminApplicationIdParamSchema,
  adminListApplicationsQuerySchema,
} from '../../modules/beta/beta.schema';
import {
  approveApplication,
  listApplications,
  rejectApplication,
} from '../../modules/beta/beta.service';
import {
  adminListPaymentsQuerySchema,
  adminPaymentIdParamSchema,
} from '../../modules/billing/billing.schema';
import {
  approvePaymentRequest,
  listAdminPayments,
  rejectPaymentRequest,
} from '../../modules/billing/billing.service';
import type { EmailSender } from '../../modules/email';
import { requireAdmin } from '../plugins/require-admin';

export interface AdminRoutesOptions {
  emailSender?: EmailSender;
}

const listApplicationsSchema = {
  description: 'Lista paginada de solicitudes a la beta',
  security: [{ bearerAuth: [] }],
  response: {
    200: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              email: { type: 'string' },
              name: { type: 'string', nullable: true },
              reason: { type: 'string', nullable: true },
              status: { type: 'string' },
              decidedBy: { type: 'string', nullable: true },
              decidedAt: { type: 'string', format: 'date-time', nullable: true },
              createdAt: { type: 'string', format: 'date-time' },
              hasInvitation: { type: 'boolean' },
              invitation: {
                type: 'object',
                nullable: true,
                properties: {
                  id: { type: 'string' },
                  expiresAt: { type: 'string', format: 'date-time' },
                  usedAt: { type: 'string', format: 'date-time', nullable: true },
                  createdAt: { type: 'string', format: 'date-time' },
                  promoCodeHint: { type: 'string' },
                },
              },
            },
          },
        },
        pagination: {
          type: 'object',
          properties: {
            page: { type: 'integer' },
            limit: { type: 'integer' },
            total: { type: 'integer' },
            totalPages: { type: 'integer' },
          },
        },
      },
    },
  },
};

const approveApplicationSchema = {
  description: 'Aprueba una solicitud pendiente y emite invitación + código promocional',
  security: [{ bearerAuth: [] }],
  response: {
    200: {
      type: 'object',
      properties: {
        application: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            email: { type: 'string' },
            status: { type: 'string' },
            decidedBy: { type: 'string' },
            decidedAt: { type: 'string', format: 'date-time' },
          },
        },
        invitation: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            expiresAt: { type: 'string', format: 'date-time' },
          },
        },
        promoCode: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            code: { type: 'string' },
            codeHint: { type: 'string' },
            grantDays: { type: 'integer' },
            expiresAt: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
  },
};

const rejectApplicationSchema = {
  description: 'Rechaza una solicitud pendiente sin emitir invitación ni enviar correo',
  security: [{ bearerAuth: [] }],
  response: {
    200: {
      type: 'object',
      properties: {
        application: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            email: { type: 'string' },
            status: { type: 'string' },
            decidedBy: { type: 'string' },
            decidedAt: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
  },
};

const adminPaymentProperties = {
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

const listPaymentsAdminSchema = {
  description: 'Lista paginada de solicitudes de pago manual',
  security: [{ bearerAuth: [] }],
  response: {
    200: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              ...adminPaymentProperties,
              userEmail: { type: 'string' },
              userName: { type: 'string', nullable: true },
            },
          },
        },
        pagination: {
          type: 'object',
          properties: {
            page: { type: 'integer' },
            limit: { type: 'integer' },
            total: { type: 'integer' },
            totalPages: { type: 'integer' },
          },
        },
      },
    },
  },
};

const approvePaymentAdminSchema = {
  description: 'Aprueba un pago manual pendiente y extiende o activa la suscripción por 30 días',
  security: [{ bearerAuth: [] }],
  response: {
    200: {
      type: 'object',
      properties: {
        payment: {
          type: 'object',
          properties: adminPaymentProperties,
        },
        subscription: {
          type: 'object',
          properties: {
            status: { type: 'string' },
            source: { type: 'string' },
            periodStart: { type: 'string', format: 'date-time' },
            periodEnd: { type: 'string', format: 'date-time' },
            daysRemaining: { type: 'integer' },
            cancelAtPeriodEnd: { type: 'boolean' },
          },
        },
      },
    },
  },
};

const rejectPaymentAdminSchema = {
  description: 'Rechaza un pago manual pendiente sin modificar la suscripción',
  security: [{ bearerAuth: [] }],
  response: {
    200: {
      type: 'object',
      properties: {
        payment: {
          type: 'object',
          properties: adminPaymentProperties,
        },
      },
    },
  },
};

export function registerAdminRoutes(
  app: FastifyInstance,
  options: AdminRoutesOptions = {},
): void {
  // GET /api/admin/applications?status=pending&page=1&limit=20
  app.get(
    '/api/admin/applications',
    { schema: listApplicationsSchema, preHandler: requireAdmin },
    async (request) => {
      const query = adminListApplicationsQuerySchema.parse(request.query);
      return listApplications(query);
    },
  );

  // POST /api/admin/applications/:id/approve
  app.post(
    '/api/admin/applications/:id/approve',
    { schema: approveApplicationSchema, preHandler: requireAdmin },
    async (request) => {
      const { id } = adminApplicationIdParamSchema.parse(request.params);
      return approveApplication(id, request.userId, {
        emailSender: options.emailSender,
      });
    },
  );

  // POST /api/admin/applications/:id/reject
  app.post(
    '/api/admin/applications/:id/reject',
    { schema: rejectApplicationSchema, preHandler: requireAdmin },
    async (request) => {
      const { id } = adminApplicationIdParamSchema.parse(request.params);
      return rejectApplication(id, request.userId);
    },
  );

  // GET /api/admin/payments?status=pending&page=1&limit=20
  app.get(
    '/api/admin/payments',
    { schema: listPaymentsAdminSchema, preHandler: requireAdmin },
    async (request) => {
      const query = adminListPaymentsQuerySchema.parse(request.query);
      return listAdminPayments(query);
    },
  );

  // POST /api/admin/payments/:id/approve
  app.post(
    '/api/admin/payments/:id/approve',
    { schema: approvePaymentAdminSchema, preHandler: requireAdmin },
    async (request) => {
      const { id } = adminPaymentIdParamSchema.parse(request.params);
      return approvePaymentRequest(id, request.userId);
    },
  );

  // POST /api/admin/payments/:id/reject
  app.post(
    '/api/admin/payments/:id/reject',
    { schema: rejectPaymentAdminSchema, preHandler: requireAdmin },
    async (request) => {
      const { id } = adminPaymentIdParamSchema.parse(request.params);
      return rejectPaymentRequest(id, request.userId);
    },
  );
}
