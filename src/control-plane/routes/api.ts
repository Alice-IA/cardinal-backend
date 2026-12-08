import type { FastifyInstance } from 'fastify';
import { env } from '../../config/env';
import { prisma } from '../../config/prisma';
import { listPrimaryAgents, resolveRoute } from '../../modules/agents/ownership.service';
import { getUserSubscription } from '../../modules/billing/billing.service';
import {
  ACTIVE_SANDBOX_STATUSES,
  requestVpsSandbox,
  type ProvisionDeps,
} from '../../modules/provision/provision.service';
import { readCapabilityToken } from '../../modules/sandbox/credentials.service';
import { issueTicket, type TicketDeps } from '../../modules/tickets/ticket.service';
import {
  AppError,
  notFound,
  subscriptionRequired,
  validationError,
} from '../../utils/errors';
import { authUser } from '../plugins/auth-user';

export interface ApiRoutesOptions {
  ticketDeps: TicketDeps;
  provisionDeps?: ProvisionDeps;
}

const getAgentsSchema = {
  description: 'Lista los agentes primarios del usuario',
  security: [{ bearerAuth: [] }],
  response: {
    200: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          agentId: { type: 'string' },
          name: { type: 'string' },
          createdAt: { type: 'string', format: 'date-time' },
        },
        required: ['agentId', 'name'],
      },
    },
  },
};

const getAgentSchema = {
  description: 'Obtiene un agente por ID',
  security: [{ bearerAuth: [] }],
  params: {
    type: 'object',
    properties: {
      agentId: { type: 'string' },
    },
    required: ['agentId'],
  },
  response: {
    200: {
      type: 'object',
      properties: {
        agentId: { type: 'string' },
        name: { type: 'string' },
      },
      required: ['agentId', 'name'],
    },
  },
};

const getConversationsSchema = {
  description: 'Lista las conversaciones de un agente en el sandbox',
  security: [{ bearerAuth: [] }],
  params: {
    type: 'object',
    properties: {
      agentId: { type: 'string' },
    },
    required: ['agentId'],
  },
  response: {
    200: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
      },
    },
  },
};

const postTicketSchema = {
  description: 'Emite un ticket efímero para conectar por WebSocket',
  security: [{ bearerAuth: [] }],
  params: {
    type: 'object',
    properties: {
      agentId: { type: 'string' },
    },
    required: ['agentId'],
  },
  response: {
    200: {
      type: 'object',
      properties: {
        ticket: { type: 'string' },
        expiresAt: { type: 'string', format: 'date-time' },
      },
      required: ['ticket', 'expiresAt'],
    },
  },
};

const getSandboxSchema = {
  description: 'Obtiene el estado del sandbox del usuario',
  security: [{ bearerAuth: [] }],
  response: {
    200: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        node: {
          type: 'object',
          nullable: true,
          properties: {
            status: { type: 'string' },
          },
        },
        lastSeenAt: {
          type: 'string',
          format: 'date-time',
          nullable: true,
        },
      },
      required: ['status'],
    },
  },
};

const postSandboxSchema = {
  description: 'Solicita el aprovisionamiento del sandbox VPS del usuario (idempotente)',
  security: [{ bearerAuth: [] }],
  response: {
    200: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        jobId: { type: 'string', nullable: true },
        node: {
          type: 'object',
          nullable: true,
          properties: {
            status: { type: 'string' },
          },
        },
        lastSeenAt: {
          type: 'string',
          format: 'date-time',
          nullable: true,
        },
      },
      required: ['status'],
    },
    202: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        jobId: { type: 'string' },
      },
      required: ['status', 'jobId'],
    },
  },
};

const postRestartSchema = {
  description: 'Solicita el reinicio del sandbox',
  security: [{ bearerAuth: [] }],
  response: {
    202: {
      type: 'object',
      properties: {
        status: { type: 'string' },
      },
      required: ['status'],
    },
  },
};

export function registerApiRoutes(
  app: FastifyInstance,
  options: ApiRoutesOptions,
): void {
  // GET /api/agents
  app.get(
    '/api/agents',
    { schema: getAgentsSchema, preHandler: authUser },
    async (request) => {
      const agents = await listPrimaryAgents(request.userId);
      return agents.map((agent) => ({
        agentId: agent.agentId,
        name: agent.name,
        createdAt: agent.createdAt.toISOString(),
      }));
    },
  );

  // GET /api/agents/:agentId
  app.get(
    '/api/agents/:agentId',
    { schema: getAgentSchema, preHandler: authUser },
    async (request) => {
      const { agentId } = request.params as { agentId: string };
      const route = await resolveRoute(request.userId, agentId);
      if (!route) {
        throw notFound('Agente no encontrado');
      }

      const agent = await prisma.agent.findFirst({
        where: { agentId, userId: request.userId },
        select: { agentId: true, agentName: true },
      });
      if (!agent) {
        throw notFound('Agente no encontrado');
      }

      return {
        agentId: agent.agentId,
        name: agent.agentName,
      };
    },
  );

  // GET /api/agents/:agentId/conversations
  app.get(
    '/api/agents/:agentId/conversations',
    { schema: getConversationsSchema, preHandler: authUser },
    async (request) => {
      const { agentId } = request.params as { agentId: string };
      const route = await resolveRoute(request.userId, agentId);
      if (!route) {
        throw notFound('Agente no encontrado');
      }
      if ('error' in route) {
        throw new AppError('SANDBOX_NOT_READY', 503, 'El sandbox no está listo');
      }

      try {
        const agent = await prisma.agent.findFirst({
          where: { agentId, userId: request.userId },
          select: { containerId: true },
        });
        if (!agent) throw notFound('Agente no encontrado');

        let token: string | undefined;
        try {
          token = await readCapabilityToken(
            agent.containerId,
            Buffer.from(env.TOKEN_ENCRYPTION_KEY, 'base64'),
          );
        } catch {
          // Sin token previo
        }

        const protocol = route.port === 443 ? 'https' : 'http';
        const url = `${protocol}://${route.host}:${route.port}/v1/agents/${agentId}/conversations`;
        const res = await fetch(url, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) {
          throw new AppError('SANDBOX_NOT_READY', 503, 'El sandbox no está listo');
        }
        return await res.json();
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError('SANDBOX_NOT_READY', 503, 'El sandbox no está listo');
      }
    },
  );

  // POST /api/agents/:agentId/ws-ticket
  app.post(
    '/api/agents/:agentId/ws-ticket',
    { schema: postTicketSchema, preHandler: authUser },
    async (request) => {
      const { agentId } = request.params as { agentId: string };
      const route = await resolveRoute(request.userId, agentId);
      if (!route) {
        throw notFound('Agente no encontrado');
      }

      const agent = await prisma.agent.findFirst({
        where: { agentId, userId: request.userId },
        select: { containerId: true },
      });
      if (!agent) {
        throw notFound('Agente no encontrado');
      }

      const issued = await issueTicket(
        {
          userId: request.userId,
          agentId,
          containerId: agent.containerId,
        },
        options.ticketDeps,
      );

      return {
        ticket: issued.ticket,
        expiresAt: issued.expiresAt,
      };
    },
  );

  // GET /api/sandbox
  app.get(
    '/api/sandbox',
    { schema: getSandboxSchema, preHandler: authUser },
    async (request) => {
      const container = await prisma.container.findFirst({
        where: { userId: request.userId },
        include: { node: true },
        orderBy: { createdAt: 'desc' },
      });

      if (!container) {
        throw notFound('Sandbox no encontrado');
      }

      return {
        status: container.status,
        node: container.node ? { status: container.node.status } : null,
        lastSeenAt: container.node?.lastSeenAt
          ? container.node.lastSeenAt.toISOString()
          : null,
      };
    },
  );

  // POST /api/sandbox
  app.post(
    '/api/sandbox',
    { schema: postSandboxSchema, preHandler: authUser },
    async (request, reply) => {
      // Acepta body vacío o `{}`. Cualquier valor no-objeto se rechaza con 400.
      if (
        request.body !== undefined &&
        (typeof request.body !== 'object' ||
          request.body === null ||
          Array.isArray(request.body))
      ) {
        throw validationError([{ field: '(body)', issue: 'El cuerpo debe estar vacío o ser {}' }]);
      }

      // Candado de pago: exige suscripción activa y vigente (402, nunca 403).
      const { subscription } = await getUserSubscription(request.userId);
      if (
        !subscription ||
        subscription.status !== 'active' ||
        Date.parse(subscription.periodEnd) <= Date.now()
      ) {
        throw subscriptionRequired();
      }

      if (!options.provisionDeps) {
        const existing = await prisma.container.findFirst({
          where: {
            userId: request.userId,
            status: { in: [...ACTIVE_SANDBOX_STATUSES] },
          },
          select: {
            status: true,
            jobId: true,
            node: {
              select: {
                status: true,
                lastSeenAt: true,
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        });
        if (existing) {
          return reply.code(200).send({
            status: existing.status,
            ...(existing.jobId ? { jobId: existing.jobId } : {}),
            node: existing.node ? { status: existing.node.status } : null,
            lastSeenAt: existing.node?.lastSeenAt
              ? existing.node.lastSeenAt.toISOString()
              : null,
          });
        }
        throw new AppError('INTERNAL_ERROR', 503, 'Aprovisionamiento no configurado');
      }

      const result = await requestVpsSandbox(request.userId, options.provisionDeps);
      if (!result.created) {
        return reply.code(200).send({
          status: result.sandbox.status,
          ...(result.sandbox.jobId ? { jobId: result.sandbox.jobId } : {}),
          node: result.sandbox.node,
          lastSeenAt: result.sandbox.lastSeenAt,
        });
      }

      return reply.code(202).send({
        status: 'creating',
        jobId: result.jobId,
      });
    },
  );

  // POST /api/sandbox/restart
  app.post(
    '/api/sandbox/restart',
    { schema: postRestartSchema, preHandler: authUser },
    async (_request, reply) => {
      // TODO(manager-restart): el manager aún no expone POST /restart.
      reply.code(202).send({ status: 'restarting' });
    },
  );
}
