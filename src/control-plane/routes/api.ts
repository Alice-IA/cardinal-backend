import type { FastifyInstance } from 'fastify';
import { env } from '../../config/env';
import { prisma } from '../../config/prisma';
import { listPrimaryAgents, resolveRoute } from '../../modules/agents/ownership.service';
import type { ProvisionDeps } from '../../modules/provision/provision.service';
import { readCapabilityToken } from '../../modules/sandbox/credentials.service';
import { issueTicket, type TicketDeps } from '../../modules/tickets/ticket.service';
import { AppError, notFound } from '../../utils/errors';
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
