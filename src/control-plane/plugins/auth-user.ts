import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { jwtVerify, errors as joseErrors } from 'jose';
import { env } from '../../config/env';
import { AppError, tokenExpired, tokenInvalid } from '../../utils/errors';

declare module 'fastify' {
  interface FastifyRequest {
    userId: string;
  }
}

const BEARER_PREFIX = 'Bearer ';

/**
 * Hook preHandler para autenticar usuarios en Fastify.
 * Exige Authorization: Bearer <access_token>.
 * No acepta tokens por query string ni otros headers.
 */
export async function authUser(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const header = request.headers.authorization;

  if (!header || !header.startsWith(BEARER_PREFIX)) {
    throw tokenInvalid('Falta el access token');
  }

  const token = header.slice(BEARER_PREFIX.length).trim();
  if (!token) {
    throw tokenInvalid('Falta el access token');
  }

  const accessKey = new TextEncoder().encode(env.ACCESS_TOKEN_SECRET);
  let payload;
  try {
    ({ payload } = await jwtVerify(token, accessKey, { algorithms: ['HS256'] }));
  } catch (error) {
    if (error instanceof joseErrors.JWTExpired) {
      throw tokenExpired();
    }
    throw tokenInvalid();
  }

  const { sub } = payload;
  if (typeof sub !== 'string' || !sub) {
    throw tokenInvalid();
  }

  request.userId = sub;
}

export const authUserPlugin: FastifyPluginAsync = fp(async (app) => {
  app.addSchema({
    $id: 'bearerAuth',
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
  });
});
