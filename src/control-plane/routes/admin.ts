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
}
