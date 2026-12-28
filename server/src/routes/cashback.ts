import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CashbackResponse } from '@zm/shared';
import type { Db } from '../db/index.js';
import { deleteCashbackSnapshot, listCashback, PERIOD_RE } from '../domain/cashback.js';
import { HttpError, parseWith, requireUser } from '../http.js';

const listSchema = z.object({
  period: z.string().regex(PERIOD_RE, 'ожидается месяц YYYY-MM').optional(),
});

export async function cashbackRoutes(app: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  app.get('/api/cashback', async (request): Promise<CashbackResponse> => {
    const me = requireUser(request);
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
