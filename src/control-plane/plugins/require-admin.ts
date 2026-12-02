import type { FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '../../config/prisma';
import { forbidden, tokenInvalid } from '../../utils/errors';
import { authUser } from './auth-user';

/**
 * Hook preHandler para endpoints de operador (`/api/admin/*`).
 *
 * Extiende `authUser` sin duplicar la verificación del JWT y valida en base de
 * datos que el usuario siga activo y tenga `role = 'admin'`.
 */
export async function requireAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  await authUser(request, reply);

  const user = await prisma.user.findUnique({
    where: { id: request.userId },
    select: { role: true, status: true },
  });

  if (!user) {
    throw tokenInvalid();
  }

  if (user.status !== 'active' || user.role !== 'admin') {
    throw forbidden('Se requieren permisos de administrador');
  }
}
