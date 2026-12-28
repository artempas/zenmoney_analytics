import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiTokenCreated, ApiTokenInfo } from '@zm/shared';
import { createApiToken, deleteApiToken, listApiTokens } from '../auth/tokens.js';
import type { Db } from '../db/index.js';
import { HttpError, parseWith, requireUser } from '../http.js';

const createSchema = z.object({
  name: z.string().trim().min(1, 'укажите название токена').max(100),
});

export async function tokenRoutes(app: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  app.get('/api/tokens', async (request): Promise<ApiTokenInfo[]> => {
    return listApiTokens(db, requireUser(request).id);
  });

  app.post('/api/tokens', async (request): Promise<ApiTokenCreated> => {
    const me = requireUser(request);
    const { name } = parseWith(createSchema, request.body);
    return createApiToken(db, me.id, name);
  });

  app.delete('/api/tokens/:id', async (request) => {
    const me = requireUser(request);
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new HttpError(400, 'Некорректный идентификатор');
    if (!deleteApiToken(db, me.id, id)) throw new HttpError(404, 'Токен не найден');
    return { ok: true };
  });
}
