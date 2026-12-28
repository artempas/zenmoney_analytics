import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { CashbackResponse } from '@zm/shared';
import { findApiTokenUser } from '../auth/tokens.js';
import type { Db } from '../db/index.js';
import { deleteCashbackSnapshot, listCashback, PERIOD_RE } from '../domain/cashback.js';
import { HttpError, parseWith, requireUser } from '../http.js';

const listSchema = z.object({
  period: z.string().regex(PERIOD_RE, 'ожидается месяц YYYY-MM').optional(),
});

/**
 * Read access for the browser (session cookie) and for other clients such as the
 * Android widget (personal API token in `Authorization: Bearer …`).
 */
function readUser(db: Db, request: FastifyRequest): { id: number; email: string } {
  if (request.user) return request.user;
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? '');
  const token = match?.[1];
  if (!token) throw new HttpError(401, 'Требуется вход');
  const user = findApiTokenUser(db, token);
  if (!user) throw new HttpError(401, 'Неверный или отозванный токен');
  return { id: user.id, email: user.email };
}

export async function cashbackRoutes(app: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  app.get('/api/cashback', async (request): Promise<CashbackResponse> => {
    const me = readUser(db, request);
    const { period } = parseWith(listSchema, request.query);
    return listCashback(db, me.id, { period });
  });

  app.delete('/api/cashback/snapshots/:id', async (request) => {
    const me = requireUser(request);
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new HttpError(400, 'Некорректный идентификатор');
    if (!deleteCashbackSnapshot(db, me.id, id)) throw new HttpError(404, 'Снимок не найден');
    return { ok: true };
  });
}
